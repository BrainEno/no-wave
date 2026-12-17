/**
 * PostgreSQL persistence slice: Conversations, membership and message persistence.
 *
 * Composed by postgres.ts. Row mapping and shared SQL helpers live in
 * postgres-shared.ts so every slice reads rows the same way.
 */
import { randomUUID } from "node:crypto";
import { normalizeParticipantIds } from "../domain/conversation.ts";
import {
  AccountDeactivatedError, ConversationAccessError, ConversationInputError, ConversationNotFoundError,
  IdempotencyConflictError, InvalidMessageCursorError, MessageBlockedError,
  MessageReferenceNotFoundError, MessageRevokedError, MessageRevokeWindowClosedError,
} from "../domain/errors.ts";
import { isUuid, requiredText } from "../domain/validation.ts";
import {
  DEFAULT_MESSAGE_RECEIVING_MODE, GLOBAL_PREFERENCE_SCOPE, REVOKED_MESSAGE_BODY,
  normalizeMessageReference, type MessageReceivingMode,
} from "../domain/message-semantics.ts";
import { migrationEntityKey } from "./postgres-provider-migration-capture.ts";
import { assertSameRequest, findConversationForMember, findMessage, isoDate, mapConversation, mapMessage, requestHash, VISIBLE_TO_READER_SQL } from "./postgres-shared.ts";
import { createMigrationTransactionId } from "./provider-migration-journal.ts";
import type { PostgresStoreContext } from "./postgres-shared.ts";
import type { TypedPersistenceAdapterContract } from "../application/persistence-ports.ts";

/** The columns a message row is read with, in both providers (ADR 0070 §5). */
const MESSAGE_COLUMNS = "id, conversation_id, sender_id, body, created_at, conversation_sequence, reply_to_message_id, quoted_message_id, revoked_at";

export function createPostgresConversationStore(ctx: PostgresStoreContext) {
  const { sql, captureChanges } = ctx;

  /**
   * A handle that can run a query: the pool, or the transaction inside one.
   *
   * Every helper that reads a row takes one of these, and a helper called from
   * inside a transaction is handed the **transaction's** handle. That is not
   * tidiness: a pool query issued while a transaction holds a connection
   * borrows a *second* connection, and with a dozen concurrent sends every
   * connection in the pool is already held by a waiting transaction. The inner
   * query then waits for a connection that cannot be freed until it finishes —
   * a deadlock that never times out, because nothing is wrong enough to fail.
   */
  type QueryHandle = Pick<typeof sql, "unsafe">;

  /** Whether a block stands between two users, in either direction (ADR 0070 §2). */
  async function blockedBetween(first: string, second: string, query: QueryHandle = sql): Promise<boolean> {
    if (first === second) return false;
    const rows = await query.unsafe(
      "SELECT 1 FROM message_blocks WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1) LIMIT 1",
      [first, second],
    );
    return rows.length > 0;
  }

  /**
   * The account status of one user, or `null` when the user has no
   * self-hosted account (ADR 0070 §7).
   */
  async function accountStatus(userId: string, query: QueryHandle = sql): Promise<"active" | "deactivated" | null> {
    const rows = await query.unsafe("SELECT status FROM auth_accounts WHERE user_id = $1", [userId]);
    if (!rows[0]) return null;
    return rows[0].status === "deactivated" ? "deactivated" : "active";
  }

  /**
   * The entity key of one receiving preference.
   *
   * The global scope is the empty string in the table, but an entity key part
   * may not be empty — so the global scope is written as `*`, which is not a
   * conversation id either. The key is what the migration journal addresses
   * the row by, so it has to be the same on both sides of a cutover.
   */
  function preferenceEntityKey(userId: string, scope: string): string {
    return migrationEntityKey(userId, scope === GLOBAL_PREFERENCE_SCOPE ? "*" : scope);
  }
  /** The effective receiving preference of one recipient (ADR 0070 §3). */
  async function effectivePreference(userId: string, conversationId: string, query: QueryHandle = sql): Promise<MessageReceivingMode> {
    const rows = await query.unsafe(
      `SELECT mode FROM message_receiving_preferences
       WHERE user_id = $1 AND (conversation_id = $2 OR conversation_id = $3)
       ORDER BY CASE WHEN conversation_id = $2 THEN 0 ELSE 1 END LIMIT 1`,
      [userId, conversationId, GLOBAL_PREFERENCE_SCOPE],
    );
    return (rows[0]?.mode as MessageReceivingMode | undefined) ?? DEFAULT_MESSAGE_RECEIVING_MODE;
  }

  /**
   * Whether this recipient receives a message from this sender.
   *
   * The decision is made once, at write time, and written down: a block wins
   * over everything, then the preference, and `following_only` needs the
   * follow graph.
   */
  async function deliveryState(recipientId: string, senderId: string, conversationId: string, query: QueryHandle = sql): Promise<"delivered" | "suppressed"> {
    if (await blockedBetween(recipientId, senderId, query)) return "suppressed";
    const mode = await effectivePreference(recipientId, conversationId, query);
    if (mode === "none") return "suppressed";
    if (mode === "following_only") {
      const follows = await query.unsafe(
        "SELECT 1 FROM user_follows WHERE follower_id = $1 AND followed_id = $2 LIMIT 1",
        [recipientId, senderId],
      );
      if (follows.length === 0) return "suppressed";
    }
    return "delivered";
  }

  /** The active participants of one conversation, in a stable order. */
  async function activeParticipants(conversationId: string, query: QueryHandle = sql): Promise<string[]> {
    const rows = await query.unsafe(
      "SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND left_at IS NULL ORDER BY user_id",
      [conversationId],
    );
    return rows.map((row) => String(row.user_id));
  }

  /** The membership row of one participant, deleted or not. */
  async function membershipRow(conversationId: string, userId: string, query: QueryHandle = sql): Promise<Record<string, unknown> | null> {
    const rows = await query.unsafe(
      "SELECT user_id, left_at, deleted_at, last_read_sequence FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2",
      [conversationId, userId],
    );
    return rows[0] ?? null;
  }

  /**
   * The delivery counts of the messages the caller wrote.
   *
   * Only the author sees them: a recipient learns nothing about who else read
   * a message (ADR 0070 §4).
   */
  async function deliverySummaries(messageIds: string[], query: QueryHandle = sql): Promise<Map<string, { delivered: number; read: number; suppressed: number }>> {
    const summaries = new Map<string, { delivered: number; read: number; suppressed: number }>();
    if (messageIds.length === 0) return summaries;
    const rows = await query.unsafe(
      `SELECT message_id, state, count(*)::int AS total, count(*) FILTER (WHERE read_at IS NOT NULL)::int AS read_count
       FROM message_deliveries WHERE message_id = ANY($1::text[]) GROUP BY message_id, state`,
      [messageIds],
    );
    for (const row of rows) {
      const messageId = String(row.message_id);
      const summary = summaries.get(messageId) ?? { delivered: 0, read: 0, suppressed: 0 };
      const total = Number(row.total ?? 0);
      if (row.state === "suppressed") summary.suppressed += total;
      else {
        summary.delivered += total;
        summary.read += Number(row.read_count ?? 0);
      }
      summaries.set(messageId, summary);
    }
    return summaries;
  }

  return Object.freeze({
    async createConversation({ actorId, participantIds, idempotencyKey = null }) {
      requiredText("actorId", actorId, 300);
      const suppliedIds = normalizeParticipantIds("participantIds", participantIds, 20);
      const others = suppliedIds.filter((id) => id !== actorId);
      if (others.length === 0) throw new ConversationInputError("A conversation requires at least one other participant.");
      if (idempotencyKey !== null && (typeof idempotencyKey !== "string" || idempotencyKey.length === 0 ||
          idempotencyKey.length > 300 || idempotencyKey.trim() !== idempotencyKey)) {
        throw new ConversationInputError("Idempotency-Key must be a non-empty trimmed string no longer than 300 characters.");
      }
      const allIds = [actorId, ...others];
      const conversationId = randomUUID();
      const keyHash = idempotencyKey === null ? null : requestHash({
        method: "POST", route: "/api/v1/conversations", actorId, key: idempotencyKey,
      });
      const fingerprint = requestHash({ actorId, participantIds: [...allIds].sort() });
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        // A retried create is a replay, not a second conversation. Two writers
        // racing on the same key: one inserts, the other blocks on the unique
        // index and then reads back what the winner committed.
        const created = await tx.unsafe(
          "INSERT INTO conversations (id, created_by, idempotency_key_hash, request_hash) VALUES ($1, $2, $3, $4) " +
          "ON CONFLICT (created_by, idempotency_key_hash) WHERE idempotency_key_hash IS NOT NULL DO NOTHING " +
          "RETURNING id, created_by, created_at",
          [conversationId, actorId, keyHash, keyHash === null ? null : fingerprint],
        );
        if (created.length === 0) {
          const existing = await tx.unsafe(
            "SELECT id, request_hash FROM conversations WHERE created_by = $1 AND idempotency_key_hash = $2",
            [actorId, keyHash],
          );
          const row = existing[0];
          if (!row) throw new ConversationInputError("The conversation could not be created; retry the request.");
          if (row.request_hash !== fingerprint) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different conversation request.");
          }
          return findConversationForMember(tx, { conversationId: row.id, actorId });
        }
        // A block stands between the two people (ADR 0070 §2): opening a
        // conversation is a message that has not been written yet.
        for (const other of others) {
          if (await blockedBetween(actorId, other, tx)) throw new MessageBlockedError();
        }
        for (const userId of allIds) {
          await tx.unsafe(
            "INSERT INTO conversation_participants (conversation_id, user_id, last_read_at) VALUES ($1, $2, now())",
            [conversationId, userId],
          );
        }
        const row = created[0];
        const [conversationSnapshot, participantSnapshots] = await Promise.all([
          tx.unsafe("SELECT * FROM conversations WHERE id = $1", [conversationId]),
          tx.unsafe("SELECT * FROM conversation_participants WHERE conversation_id = $1 ORDER BY user_id", [conversationId]),
        ]);
        await captureChanges(tx, transactionId, [
          { entityType: "conversations", entityId: conversationId, operation: "upsert", payload: conversationSnapshot[0] },
          ...participantSnapshots.map((participant) => ({ entityType: "conversation_participants", entityId: migrationEntityKey(conversationId, participant.user_id), operation: "upsert" as const, payload: participant })),
        ]);
        return {
          id: row.id,
          createdBy: row.created_by,
          participantIds: allIds,
          createdAt: isoDate(row.created_at),
          lastActivityAt: isoDate(row.created_at),
          unreadCount: 0,
          lastMessage: null,
        };
      });
    },

    async getConversation({ conversationId, actorId }) {
      requiredText("conversationId", conversationId, 300);
      requiredText("actorId", actorId, 300);
      return findConversationForMember(sql, { conversationId, actorId });
    },

    async updateConversationParticipants({ conversationId, actorId, addUserIds = [], removeUserIds = [] }) {
      requiredText("conversationId", conversationId, 300);
      requiredText("actorId", actorId, 300);
      const adds = normalizeParticipantIds("addUserIds", addUserIds, 20);
      const removes = normalizeParticipantIds("removeUserIds", removeUserIds, 20);
      if (removes.includes(actorId)) throw new ConversationInputError("The current user cannot remove themself; delete the conversation instead.");
      if (adds.some((id) => removes.includes(id))) throw new ConversationInputError("A user cannot be added and removed in the same operation.");
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const conversations = await tx.unsafe("SELECT created_by FROM conversations WHERE id = $1 FOR UPDATE", [conversationId]);
        if (!conversations[0]) throw new ConversationNotFoundError();
        const membership = await tx.unsafe(
          "SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL AND deleted_at IS NULL",
          [conversationId, actorId],
        );
        if (membership.length === 0) throw new ConversationAccessError();
        if (conversations[0].created_by !== actorId) {
          throw new ConversationAccessError("Only the conversation creator can manage participants.");
        }
        if (removes.includes(conversations[0].created_by)) {
          throw new ConversationInputError("The conversation creator cannot be removed from its own conversation.");
        }
        const members = await activeParticipants(conversationId, tx);
        for (const added of adds) {
          // A deactivated account may not be put into a conversation, and a
          // block between the newcomer and anybody already in it is refused
          // (ADR 0070 §2, §7).
          if (await accountStatus(added, tx) === "deactivated") throw new AccountDeactivatedError();
          for (const member of members) {
            if (member === added) continue;
            if (await blockedBetween(member, added, tx)) throw new MessageBlockedError();
          }
        }
        for (const userId of adds) {
          await tx.unsafe(
            `INSERT INTO conversation_participants (conversation_id, user_id, last_read_at, last_read_sequence)
             SELECT $1, $2, now(), last_message_sequence FROM conversations WHERE id = $1
             ON CONFLICT (conversation_id, user_id) DO UPDATE SET left_at = NULL, deleted_at = NULL,
               joined_at = CASE WHEN conversation_participants.left_at IS NOT NULL THEN now() ELSE conversation_participants.joined_at END,
               last_read_at = CASE WHEN conversation_participants.left_at IS NOT NULL THEN now() ELSE conversation_participants.last_read_at END,
               last_read_sequence = CASE WHEN conversation_participants.left_at IS NOT NULL THEN excluded.last_read_sequence ELSE conversation_participants.last_read_sequence END`,
            [conversationId, userId],
          );
        }
        for (const userId of removes) {
          await tx.unsafe(
            "UPDATE conversation_participants SET left_at = now() WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL",
            [conversationId, userId],
          );
        }
        const changedIds = [...new Set([...adds, ...removes])];
        const snapshots = changedIds.length ? await tx.unsafe("SELECT * FROM conversation_participants WHERE conversation_id = $1 AND user_id = ANY($2::text[])", [conversationId, changedIds]) : [];
        await captureChanges(tx, transactionId, snapshots.map((participant) => ({
          entityType: "conversation_participants", entityId: migrationEntityKey(conversationId, participant.user_id), operation: "upsert" as const, payload: participant,
        })));
        // Same answer as the SQLite slice: the active members after the update,
        // sorted by id. Read inside the write transaction so the caller sees
        // exactly what this transaction committed.
        const participants = await tx.unsafe<{ user_id: string }>(
          "SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND left_at IS NULL ORDER BY user_id",
          [conversationId],
        );
        return participants.map((participant) => participant.user_id);
      });
    },

    /**
     * Hide the conversation from the caller's own view (ADR 0070 §1).
     *
     * Participant-level, not physical: nothing is deleted. The caller's
     * membership row records that they hid it and how far the conversation had
     * got, so the messages that were already there stay hidden until new
     * activity reopens the conversation. Everybody else keeps the conversation
     * exactly as it was.
     */
    async deleteConversation({ conversationId, actorId }) {
      requiredText("conversationId", conversationId, 300);
      requiredText("actorId", actorId, 300);
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const conversations = await tx.unsafe("SELECT id, last_message_sequence FROM conversations WHERE id = $1 FOR UPDATE", [conversationId]);
        if (!conversations[0]) return false;
        const membership = await membershipRow(conversationId, actorId, tx);
        if (!membership || membership.left_at !== null) throw new ConversationAccessError();
        await tx.unsafe(
          "UPDATE conversation_participants SET deleted_at = $1 WHERE conversation_id = $2 AND user_id = $3",
          [new Date().toISOString(), conversationId, actorId],
        );
        const snapshots = await tx.unsafe("SELECT * FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2", [conversationId, actorId]);
        await captureChanges(tx, transactionId, [
          { entityType: "conversation_participants", entityId: migrationEntityKey(conversationId, actorId), operation: "upsert", payload: snapshots[0] },
        ]);
        return true;
      });
    },

    async markConversationAsRead({ conversationId, actorId }) {
      requiredText("conversationId", conversationId, 300);
      requiredText("actorId", actorId, 300);
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const member = await tx.unsafe(
          "SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL AND deleted_at IS NULL",
          [conversationId, actorId],
        );
        if (!member[0]) throw new ConversationAccessError();
        // Use the same per-conversation lock as sends, membership changes and
        // deletion. The mark includes every send committed before this lock,
        // but cannot swallow a send that commits after it.
        const conversation = await tx.unsafe("SELECT id FROM conversations WHERE id = $1 FOR UPDATE", [conversationId]);
        if (!conversation[0]) throw new ConversationAccessError();
        const rows = await tx.unsafe(
          `UPDATE conversation_participants SET last_read_at = now(),
             last_read_sequence = (SELECT last_message_sequence FROM conversations WHERE id = $1)
           WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL AND deleted_at IS NULL RETURNING user_id`,
          [conversationId, actorId],
        );
        if (rows.length === 0) throw new ConversationAccessError();
        // The read sequence and the per-message receipt are written together,
        // so the unread count and the read receipts can never disagree
        // (ADR 0070 §4).
        await tx.unsafe(
          `UPDATE message_deliveries SET read_at = $1 WHERE user_id = $2 AND read_at IS NULL AND message_id IN (
             SELECT id::text FROM messages WHERE conversation_id = $3
               AND conversation_sequence <= (SELECT last_message_sequence FROM conversations WHERE id = $3))`,
          [new Date().toISOString(), actorId, conversationId],
        );
        const snapshots = await tx.unsafe("SELECT * FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2", [conversationId, actorId]);
        await captureChanges(tx, transactionId, [
          { entityType: "conversation_participants", entityId: migrationEntityKey(conversationId, actorId), operation: "upsert", payload: snapshots[0] },
        ]);
        return true;
      });
    },

    async listConversationMessages({ conversationId, actorId, limit = 100, before = null }) {
      for (const [name, value] of Object.entries({ conversationId, actorId })) {
        if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
          throw new TypeError(`${name} must be a non-empty, trimmed string.`);
        }
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("limit must be an integer between 1 and 100.");
      }
      if (before !== null && !isUuid(before)) {
        throw new InvalidMessageCursorError("The message cursor must be a valid message ID.");
      }
      const membership = await sql.unsafe(
        "SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL AND deleted_at IS NULL",
        [conversationId, actorId],
      );
      if (membership.length === 0) throw new ConversationAccessError();
      // A block hides the other party's messages from this reader, in both
      // directions, and a suppressed delivery is invisible to its recipient
      // (ADR 0070 §2, §3).
      let rows;
      if (before === null) {
        rows = await sql.unsafe(
          `SELECT ${MESSAGE_COLUMNS} FROM (SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at, m.conversation_sequence, m.reply_to_message_id, m.quoted_message_id, m.revoked_at
             FROM messages m WHERE m.conversation_id = $1 AND ${VISIBLE_TO_READER_SQL("$2", "m")} ORDER BY m.conversation_sequence DESC LIMIT $3) AS recent_messages ORDER BY conversation_sequence ASC`,
          [conversationId, actorId, limit],
        );
      } else {
        const cursors = await sql.unsafe(
          "SELECT conversation_sequence FROM messages WHERE id = $1 AND conversation_id = $2",
          [before, conversationId],
        );
        if (cursors.length === 0) throw new InvalidMessageCursorError();
        rows = await sql.unsafe(
          `SELECT ${MESSAGE_COLUMNS} FROM (SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at, m.conversation_sequence, m.reply_to_message_id, m.quoted_message_id, m.revoked_at
             FROM messages m WHERE m.conversation_id = $1 AND m.conversation_sequence < $2 AND ${VISIBLE_TO_READER_SQL("$3", "m")} ORDER BY m.conversation_sequence DESC LIMIT $4) AS older_messages ORDER BY conversation_sequence ASC`,
          [conversationId, cursors[0].conversation_sequence, actorId, limit],
        );
      }
      const messages = rows.map((row) => mapMessage(row));
      const summaries = await deliverySummaries(messages.filter((message) => message.senderId === actorId).map((message) => message.id));
      for (const message of messages) {
        if (message.senderId === actorId) message.delivery = summaries.get(message.id) ?? { delivered: 0, read: 0, suppressed: 0 };
      }
      return messages;
    },

    async listConversations({ actorId, limit = 50 }) {
      if (typeof actorId !== "string" || actorId.trim().length === 0 || actorId !== actorId.trim()) {
        throw new TypeError("actorId must be a non-empty, trimmed string.");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("limit must be an integer between 1 and 100.");
      }
      const rows = await sql.unsafe(
        `SELECT c.id, c.created_by, c.created_at,
                COALESCE(latest.created_at, c.created_at) AS last_activity_at,
                participants.user_ids AS participant_ids,
                latest.id AS latest_message_id,
                latest.conversation_id AS latest_message_conversation_id,
                latest.sender_id AS latest_message_sender_id,
                latest.body AS latest_message_body,
                latest.created_at AS latest_message_created_at,
                latest.reply_to_message_id AS latest_message_reply_to_message_id,
                latest.quoted_message_id AS latest_message_quoted_message_id,
                latest.revoked_at AS latest_message_revoked_at,
                (SELECT count(*)::int FROM messages AS unread
                 WHERE unread.conversation_id = c.id
                   AND unread.sender_id <> $1
                   AND unread.conversation_sequence > membership.last_read_sequence
                   AND ${VISIBLE_TO_READER_SQL("$1", "unread")}) AS unread_count
         FROM conversation_participants AS membership
         JOIN conversations AS c ON c.id = membership.conversation_id
         LEFT JOIN LATERAL (
           SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at,
                  m.reply_to_message_id, m.quoted_message_id, m.revoked_at
           FROM messages AS m
           WHERE m.conversation_id = c.id
             AND ${VISIBLE_TO_READER_SQL("$1", "m")}
           ORDER BY m.conversation_sequence DESC
           LIMIT 1
         ) AS latest ON true
         LEFT JOIN LATERAL (
           SELECT array_agg(cp.user_id ORDER BY cp.user_id) AS user_ids
           FROM conversation_participants AS cp
           WHERE cp.conversation_id = c.id AND cp.left_at IS NULL
         ) AS participants ON true
         WHERE membership.user_id = $1 AND membership.left_at IS NULL AND membership.deleted_at IS NULL
         ORDER BY COALESCE(latest.created_at, c.created_at) DESC, c.id DESC
         LIMIT $2`,
        [actorId, limit],
      );
      return rows.map(mapConversation);
    },

    async persistMessage({ conversationId, senderId, body, idempotencyKey, replyToMessageId = null, quotedMessageId = null }) {
      for (const [name, value] of Object.entries({ conversationId, senderId, body, idempotencyKey })) {
        if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
          throw new TypeError(`${name} must be a non-empty, trimmed string.`);
        }
      }
      const replyTo = normalizeMessageReference(replyToMessageId, "replyToMessageId");
      const quoted = normalizeMessageReference(quotedMessageId, "quotedMessageId");
      // The fingerprint keeps its old shape when there is nothing to reference,
      // so a message written before ADR 0070 is still replayable with its key.
      const hash = requestHash(replyTo === null && quoted === null
        ? { conversationId, senderId, body }
        : { conversationId, senderId, body, replyToMessageId: replyTo, quotedMessageId: quoted });
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        // Serialize the membership check and outbox insert with participant
        // changes, deletion and notification delivery, all of which lock this
        // conversation first. Otherwise a removed sender can still write or
        // deletion can sweep the outbox before an in-flight message commits.
        const conversation = await tx.unsafe("SELECT id FROM conversations WHERE id = $1 FOR UPDATE", [conversationId]);
        if (!conversation[0]) throw new ConversationAccessError();
        const participants = await tx.unsafe(
          "SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL AND deleted_at IS NULL",
          [conversationId, senderId],
        );
        if (participants.length === 0) throw new ConversationAccessError();
        const existing = await findMessage(tx, senderId, idempotencyKey);
        if (existing) return assertSameRequest(existing, hash);
        // A deactivated account does not write new messages (ADR 0070 §7).
        if (await accountStatus(senderId, tx) === "deactivated") throw new AccountDeactivatedError();
        const members = await activeParticipants(conversationId, tx);
        for (const member of members) {
          if (member === senderId) continue;
          if (await blockedBetween(senderId, member, tx)) throw new MessageBlockedError();
        }
        for (const reference of [replyTo, quoted]) {
          if (reference === null) continue;
          const targets = await tx.unsafe(
            `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = $1`,
            [reference],
          );
          const target = targets[0];
          if (!target || target.conversation_id !== conversationId) throw new MessageReferenceNotFoundError();
          if (target.revoked_at !== null && target.revoked_at !== undefined) throw new MessageRevokedError();
          if (await blockedBetween(senderId, target.sender_id, tx)) throw new MessageReferenceNotFoundError();
        }

        const inserted = await tx.unsafe(
          `INSERT INTO messages (id, conversation_id, sender_id, body, idempotency_key, request_hash, conversation_sequence, reply_to_message_id, quoted_message_id)
           SELECT $1, $2, $3, $4, $5, $6, last_message_sequence + 1, $7, $8 FROM conversations WHERE id = $2
           ON CONFLICT (sender_id, idempotency_key) DO NOTHING RETURNING *`,
          [randomUUID(), conversationId, senderId, body, idempotencyKey, hash, replyTo, quoted],
        );
        if (inserted.length === 0) {
          const raced = await findMessage(tx, senderId, idempotencyKey);
          if (!raced) throw new Error("Idempotency conflict row disappeared during transaction.");
          return assertSameRequest(raced, hash);
        }
        const message = inserted[0];
        // Only advance the counter after a new insert; a raced idempotency-key
        // replay does not allocate a second message or move the read boundary.
        const conversationSnapshot = await tx.unsafe(
          "UPDATE conversations SET last_message_sequence = last_message_sequence + 1 WHERE id = $1 RETURNING *",
          [conversationId],
        );
        // The delivery decision is made here, once, and written down
        // (ADR 0070 §3, §4).
        const now = new Date().toISOString();
        const deliveries = [];
        let delivered = 0, suppressed = 0;
        for (const member of members) {
          if (member === senderId) continue;
          const state = await deliveryState(member, senderId, conversationId, tx);
          await tx.unsafe(
            "INSERT INTO message_deliveries (message_id, user_id, state, delivered_at) VALUES ($1, $2, $3, $4)",
            [message.id, member, state, state === "delivered" ? now : null],
          );
          const rows = await tx.unsafe(
            "SELECT * FROM message_deliveries WHERE message_id = $1 AND user_id = $2",
            [message.id, member],
          );
          deliveries.push({
            entityType: "message_deliveries",
            entityId: migrationEntityKey(message.id, member),
            operation: "upsert" as const,
            payload: rows[0],
          });
          if (state === "delivered") delivered += 1; else suppressed += 1;
        }
        // New activity reopens a conversation somebody deleted from their own
        // view (ADR 0070 §1).
        const reopened = await tx.unsafe(
          "SELECT * FROM conversation_participants WHERE conversation_id = $1 AND deleted_at IS NOT NULL",
          [conversationId],
        );
        if (reopened.length > 0) {
          await tx.unsafe(
            "UPDATE conversation_participants SET deleted_at = NULL WHERE conversation_id = $1 AND deleted_at IS NOT NULL",
            [conversationId],
          );
          for (const participant of reopened) {
            deliveries.push({
              entityType: "conversation_participants",
              entityId: migrationEntityKey(conversationId, participant.user_id),
              operation: "upsert" as const,
              payload: participant,
            });
          }
        }
        const outboxId = randomUUID();
        await tx.unsafe(
          "INSERT INTO outbox_events (id, event_key, event_type, aggregate_id, payload) VALUES ($1, $2, $3, $4, $5::jsonb)",
          [outboxId, `message:${message.id}`, "message.created", message.id,
            { messageId: message.id, conversationId: message.conversation_id, senderId: message.sender_id }],
        );
        const outboxRows = await tx.unsafe("SELECT * FROM outbox_events WHERE id = $1", [outboxId]);
        await captureChanges(tx, transactionId, [
          { entityType: "conversations", entityId: conversationId, operation: "upsert", payload: conversationSnapshot[0] },
          { entityType: "messages", entityId: message.id, operation: "upsert", payload: message },
          { entityType: "outbox_events", entityId: outboxId, operation: "upsert", payload: outboxRows[0] },
          ...deliveries,
        ]);
        const stored = mapMessage(message, false);
        stored.delivery = { delivered, read: 0, suppressed };
        return stored;
      });
    },

    async listConversationParticipantIds({ conversationId }) {
      if (typeof conversationId !== "string" || conversationId.trim().length === 0 || conversationId !== conversationId.trim()) {
        throw new TypeError("conversationId must be a non-empty, trimmed string.");
      }
      const rows = await sql.unsafe(
        "SELECT user_id FROM conversation_participants WHERE conversation_id = $1 AND left_at IS NULL ORDER BY user_id",
        [conversationId],
      );
      return rows.map((row) => row.user_id);
    },

    /** The people the caller has blocked (ADR 0070 §2). */
    async listMessageBlocks({ actorId }) {
      requiredText("actorId", actorId, 300);
      const rows = await sql.unsafe(
        "SELECT blocker_id, blocked_id, created_at FROM message_blocks WHERE blocker_id = $1 ORDER BY created_at DESC, blocked_id ASC",
        [actorId],
      );
      return rows.map((row) => ({
        blockerId: String(row.blocker_id),
        blockedId: String(row.blocked_id),
        createdAt: isoDate(row.created_at),
      }));
    },

    /**
     * Block one person.
     *
     * Blocking the same person twice is one block, not two: the second call
     * answers with the block that is already there.
     */
    async createMessageBlock({ actorId, blockedUserId }) {
      requiredText("actorId", actorId, 300);
      requiredText("blockedUserId", blockedUserId, 300);
      if (actorId === blockedUserId) throw new ConversationInputError("A user cannot block themself.");
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        await tx.unsafe(
          "INSERT INTO message_blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, $3) ON CONFLICT (blocker_id, blocked_id) DO NOTHING",
          [actorId, blockedUserId, new Date().toISOString()],
        );
        const rows = await tx.unsafe(
          "SELECT blocker_id, blocked_id, created_at FROM message_blocks WHERE blocker_id = $1 AND blocked_id = $2",
          [actorId, blockedUserId],
        );
        const row = rows[0];
        await captureChanges(tx, transactionId, [
          { entityType: "message_blocks", entityId: migrationEntityKey(actorId, blockedUserId), operation: "upsert", payload: row },
        ]);
        return {
          blockerId: String(row.blocker_id),
          blockedId: String(row.blocked_id),
          createdAt: isoDate(row.created_at),
        };
      });
    },

    /** Lift a block. `false` when there was no such block. */
    async deleteMessageBlock({ actorId, blockedUserId }) {
      requiredText("actorId", actorId, 300);
      requiredText("blockedUserId", blockedUserId, 300);
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          "SELECT blocker_id, blocked_id FROM message_blocks WHERE blocker_id = $1 AND blocked_id = $2",
          [actorId, blockedUserId],
        );
        if (!rows[0]) return false;
        await tx.unsafe("DELETE FROM message_blocks WHERE blocker_id = $1 AND blocked_id = $2", [actorId, blockedUserId]);
        await captureChanges(tx, transactionId, [
          { entityType: "message_blocks", entityId: migrationEntityKey(actorId, blockedUserId), operation: "delete", payload: null },
        ]);
        return true;
      });
    },

    /** The effective receiving preference of the caller (ADR 0070 §3). */
    async getMessageReceivingPreference({ actorId, conversationId = null }) {
      requiredText("actorId", actorId, 300);
      const scope = conversationId ?? GLOBAL_PREFERENCE_SCOPE;
      const mode = await effectivePreference(actorId, scope);
      let rows = await sql.unsafe(
        "SELECT conversation_id, mode, updated_at FROM message_receiving_preferences WHERE user_id = $1 AND conversation_id = $2",
        [actorId, scope],
      );
      if (!rows[0] && scope !== GLOBAL_PREFERENCE_SCOPE) {
        rows = await sql.unsafe(
          "SELECT conversation_id, mode, updated_at FROM message_receiving_preferences WHERE user_id = $1 AND conversation_id = $2",
          [actorId, GLOBAL_PREFERENCE_SCOPE],
        );
      }
      const row = rows[0];
      return {
        userId: actorId,
        conversationId: conversationId === null ? null : scope,
        mode,
        updatedAt: row ? isoDate(row.updated_at) : isoDate(0),
      };
    },

    /** Write a receiving preference, globally or for one conversation. */
    async setMessageReceivingPreference({ actorId, conversationId = null, mode }) {
      requiredText("actorId", actorId, 300);
      if (conversationId !== null) requiredText("conversationId", conversationId, 300);
      const scope = conversationId ?? GLOBAL_PREFERENCE_SCOPE;
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        await tx.unsafe(
          `INSERT INTO message_receiving_preferences (user_id, conversation_id, mode, updated_at) VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, conversation_id) DO UPDATE SET mode = EXCLUDED.mode, updated_at = EXCLUDED.updated_at`,
          [actorId, scope, mode, new Date().toISOString()],
        );
        const rows = await tx.unsafe(
          "SELECT user_id, conversation_id, mode, updated_at FROM message_receiving_preferences WHERE user_id = $1 AND conversation_id = $2",
          [actorId, scope],
        );
        const row = rows[0];
        await captureChanges(tx, transactionId, [
          { entityType: "message_receiving_preferences", entityId: preferenceEntityKey(actorId, scope), operation: "upsert", payload: row },
        ]);
        return {
          userId: actorId,
          conversationId: conversationId === null ? null : scope,
          mode: String(row.mode) as MessageReceivingMode,
          updatedAt: isoDate(row.updated_at),
        };
      });
    },

    /**
     * Withdraw one of the caller's own messages (ADR 0070 §6).
     *
     * The row survives and the body becomes a tombstone; the original text is
     * gone from the database, which is the whole point of withdrawing a
     * message. Withdrawing an already withdrawn message answers with the
     * same message — the operation is idempotent.
     */
    async revokeMessage({ messageId, conversationId, actorId, now, windowSeconds }) {
      requiredText("messageId", messageId, 300);
      requiredText("conversationId", conversationId, 300);
      requiredText("actorId", actorId, 300);
      if (!isUuid(messageId)) throw new ConversationInputError("messageId must be a message id.");
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = $1 AND conversation_id = $2 FOR UPDATE`,
          [messageId, conversationId],
        );
        const row = rows[0];
        // A message that is not there and a message that belongs to somebody
        // else are the same answer: the caller may not know that it exists.
        if (!row || row.sender_id !== actorId) return null;
        if (row.revoked_at === null || row.revoked_at === undefined) {
          const createdAt = new Date(row.created_at).getTime();
          const elapsed = new Date(now).getTime() - createdAt;
          if (!Number.isFinite(elapsed) || elapsed > windowSeconds * 1000) throw new MessageRevokeWindowClosedError();
          await tx.unsafe(
            "UPDATE messages SET body = $1, revoked_at = $2 WHERE id = $3",
            [REVOKED_MESSAGE_BODY, new Date().toISOString(), messageId],
          );
          const outboxId = randomUUID();
          await tx.unsafe(
            "INSERT INTO outbox_events (id, event_key, event_type, aggregate_id, payload) VALUES ($1, $2, $3, $4, $5::jsonb)",
            [outboxId, `message:${messageId}:revoked`, "message.revoked", messageId,
              { messageId, conversationId: row.conversation_id, senderId: actorId }],
          );
          const outboxRows = await tx.unsafe("SELECT * FROM outbox_events WHERE id = $1", [outboxId]);
          const updated = await tx.unsafe("SELECT * FROM messages WHERE id = $1", [messageId]);
          await captureChanges(tx, transactionId, [
            { entityType: "messages", entityId: messageId, operation: "upsert", payload: updated[0] },
            { entityType: "outbox_events", entityId: outboxId, operation: "upsert", payload: outboxRows[0] },
          ]);
        }
        const stored = await tx.unsafe(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = $1`, [messageId]);
        return mapMessage(stored[0]);
      });
    },

  }) satisfies Pick<TypedPersistenceAdapterContract, "createConversation" | "getConversation" | "updateConversationParticipants" | "deleteConversation" | "markConversationAsRead" | "listConversationMessages" | "listConversations" | "persistMessage" | "listConversationParticipantIds" | "listMessageBlocks" | "createMessageBlock" | "deleteMessageBlock" | "getMessageReceivingPreference" | "setMessageReceivingPreference" | "revokeMessage">;
}
