import { createHash, randomUUID } from "node:crypto";
import { createMigrationTransactionId } from "./provider-migration-journal.ts";
import { createSqliteProviderMigrationCapture, migrationEntityKey, type CapturedChange } from "./sqlite-provider-migration-capture.ts";
import {
  IdempotencyConflictError, ConversationAccessError, ConversationInputError,
  ConversationNotFoundError, InvalidMessageCursorError,
  AccountDeactivatedError, MessageBlockedError, MessageReferenceNotFoundError,
  MessageRevokedError, MessageRevokeWindowClosedError,
} from "../domain/errors.ts";
import { isUuid, requiredText } from "../domain/validation.ts";
import { normalizeParticipantIds } from "../domain/conversation.ts";
import {
  DEFAULT_MESSAGE_RECEIVING_MODE, GLOBAL_PREFERENCE_SCOPE, REVOKED_MESSAGE_BODY,
  normalizeMessageReference, type MessageReceivingMode,
} from "../domain/message-semantics.ts";
import type { TypedPersistenceAdapterContract } from "../application/persistence-ports.ts";
import { isoDate, isoDateOrNull } from "./sqlite.ts";
import type { SqliteRow, SqliteRunner } from "./sqlite.ts";

const hash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type MappedMessage = {
  id: string; conversationId: string; senderId: string; body: string; createdAt: string; duplicate: boolean;
  replyToMessageId: string | null; quotedMessageId: string | null; revokedAt: string | null;
  delivery: { delivered: number; read: number; suppressed: number } | null;
};
type MappedConversation = {
  id: string;
  createdBy: string | null;
  participantIds: string[];
  createdAt: string;
  lastActivityAt: string;
  unreadCount: number;
  lastMessage: MappedMessage | null;
};
/**
 * The columns a message row is read with.
 *
 * The same list everywhere, so a message never comes back half-populated:
 * the reply and quote references and the withdrawal marker travel with it.
 */
const MESSAGE_COLUMNS = "id, conversation_id, sender_id, body, created_at, conversation_sequence, reply_to_message_id, quoted_message_id, revoked_at";

function mapMessage(row: SqliteRow, duplicate = false): MappedMessage {
  return {
    id: row.id, conversationId: row.conversation_id, senderId: row.sender_id,
    body: row.body, createdAt: isoDate(row.created_at), duplicate,
    replyToMessageId: row.reply_to_message_id ?? null,
    quotedMessageId: row.quoted_message_id ?? null,
    revokedAt: isoDateOrNull(row.revoked_at ?? null),
    delivery: null,
  };
}
function mapConversation(row: SqliteRow): MappedConversation {
  return {
    id: row.id, createdBy: row.created_by ?? null,
    participantIds: JSON.parse(row.participant_ids ?? "[]") as string[],
    createdAt: isoDate(row.created_at), lastActivityAt: isoDate(row.last_activity_at ?? row.created_at),
    unreadCount: Number(row.unread_count ?? 0),
    lastMessage: row.latest_message_id ? mapMessage({
      id: row.latest_message_id, conversation_id: row.latest_message_conversation_id,
      sender_id: row.latest_message_sender_id, body: row.latest_message_body,
      created_at: row.latest_message_created_at,
      reply_to_message_id: row.latest_message_reply_to_message_id,
      quoted_message_id: row.latest_message_quoted_message_id,
      revoked_at: row.latest_message_revoked_at,
    }) : null,
  };
}

/**
 * Whether a block stands between two readers, in either direction (ADR 0070 §2).
 *
 * A block is enforced symmetrically, so there is one predicate and every read
 * path uses it: the message list, the last-message projection, the unread
 * count, the notification delivery and the send path. `a` and `b` are the two
 * user ids; the caller supplies their parameter positions.
 */
function blockPredicate(a: string, b: string): string {
  return `EXISTS (SELECT 1 FROM message_blocks b WHERE (b.blocker_id = ${a} AND b.blocked_id = ${b}) OR (b.blocker_id = ${b} AND b.blocked_id = ${a}))`;
}

/**
 * Whether one message is visible to one reader.
 *
 * Two reasons a message is not: a block stands between the reader and its
 * author (ADR 0070 §2), or the reader's own delivery of this message was
 * suppressed by their receiving preference (ADR 0070 §3). Both are decided by
 * the database, not by the client, and both are expressed here once so every
 * read path agrees.
 */
function visibleToReader(reader: string, alias: string): string {
  return `NOT ${blockPredicate(reader, `${alias}.sender_id`)}
    AND NOT EXISTS (SELECT 1 FROM message_deliveries d WHERE d.message_id = ${alias}.id AND d.user_id = ${reader} AND d.state = 'suppressed')`;
}

/** SQLite conversation/message persistence slice, composed by sqlite-store.ts. */
export function createSqliteConversationStore(db: SqliteRunner) {
  if (!db || typeof db.prepare !== "function" || typeof db.exec !== "function") {
    throw new TypeError("A node:sqlite DatabaseSync connection is required.");
  }
  const migrationCapture = createSqliteProviderMigrationCapture(db);
  const get = (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args);
  const all = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args);

  /** The row a capture just wrote; a missing one is a bug, not a valid payload. */
  function one(sql: string, ...args: unknown[]): SqliteRow {
    const row = get(sql, ...args);
    if (!row) throw new Error("Expected a row for the migration capture: " + sql);
    return row;
  }

  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
  function transaction<T>(work: (transactionId: string) => T): T {
    const transactionId = createMigrationTransactionId();
    db.exec("BEGIN IMMEDIATE");
    try { const value = work(transactionId); db.exec("COMMIT"); return value; }
    catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  /** The membership row of one participant, deleted or not. */
  function membershipRow(conversationId: string, userId: string): SqliteRow | undefined {
    return get("SELECT user_id, left_at, deleted_at, last_read_sequence FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", conversationId, userId);
  }
  /**
   * Whether the user is in the conversation *right now*.
   *
   * A participant who deleted the conversation from their own view (ADR 0070 §1)
   * is not an active member: the conversation is not available to them, which
   * is the same answer as not being in it at all.
   */
  function activeMember(conversationId: string, userId: string): boolean {
    const row = membershipRow(conversationId, userId);
    return Boolean(row) && row!.left_at === null && row!.deleted_at === null;
  }
  function requireMember(conversationId: string, actorId: string): void {
    if (!activeMember(conversationId, actorId)) throw new ConversationAccessError();
  }
  /** Whether a block stands between two users, in either direction. */
  function blockedBetween(first: string, second: string): boolean {
    if (first === second) return false;
    return Boolean(get(
      "SELECT 1 FROM message_blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)",
      first, second, second, first,
    ));
  }
  /**
   * The account status of one user, or `null` when the user has no
   * self-hosted account (ADR 0070 §7).
   *
   * A user without an account is not deactivated: deactivation is a state of
   * an account, and there is no account to deactivate.
   */
  function accountStatus(userId: string): "active" | "deactivated" | null {
    const row = get("SELECT status FROM auth_accounts WHERE user_id = ?", userId);
    if (!row) return null;
    return row.status === "deactivated" ? "deactivated" : "active";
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
  function effectivePreference(userId: string, conversationId: string): MessageReceivingMode {
    const row = get(
      `SELECT mode FROM message_receiving_preferences
       WHERE user_id = ? AND (conversation_id = ? OR conversation_id = ?)
       ORDER BY CASE WHEN conversation_id = ? THEN 0 ELSE 1 END LIMIT 1`,
      userId, conversationId, GLOBAL_PREFERENCE_SCOPE, conversationId,
    );
    return (row?.mode as MessageReceivingMode | undefined) ?? DEFAULT_MESSAGE_RECEIVING_MODE;
  }
  /**
   * Whether this recipient receives a message from this sender.
   *
   * The decision is made once, at write time, and written down: a block wins
   * over everything, then the preference, and `following_only` needs the
   * follow graph.
   */
  function deliveryState(recipientId: string, senderId: string, conversationId: string): "delivered" | "suppressed" {
    if (blockedBetween(recipientId, senderId)) return "suppressed";
    const mode = effectivePreference(recipientId, conversationId);
    if (mode === "none") return "suppressed";
    if (mode === "following_only") {
      const follows = get("SELECT 1 FROM user_follows WHERE follower_id = ? AND followed_id = ?", recipientId, senderId);
      if (!follows) return "suppressed";
    }
    return "delivered";
  }
  /** The active participants of one conversation, in a stable order. */
  function activeParticipants(conversationId: string): string[] {
    return all(
      "SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND left_at IS NULL ORDER BY user_id",
      conversationId,
    ).map((row) => row.user_id);
  }
  function findMessage(senderId: string, key: string) {
    return get(`SELECT ${MESSAGE_COLUMNS}, request_hash FROM messages WHERE sender_id = ? AND idempotency_key = ?`, senderId, key);
  }
  function sameRequest(row: SqliteRow, requestHash: string): MappedMessage {
    if (row.request_hash !== requestHash) throw new IdempotencyConflictError("The idempotency key was already used for a different message request.");
    return mapMessage(row, true);
  }
  /**
   * The delivery counts of the messages the caller wrote.
   *
   * Only the author sees them: a recipient learns nothing about who else read
   * a message (ADR 0070 §4).
   */
  function deliverySummaries(messageIds: string[]): Map<string, { delivered: number; read: number; suppressed: number }> {
    const summaries = new Map<string, { delivered: number; read: number; suppressed: number }>();
    if (messageIds.length === 0) return summaries;
    const placeholders = messageIds.map(() => "?").join(",");
    const rows = all(
      `SELECT message_id, state, count(*) AS total, count(CASE WHEN read_at IS NOT NULL THEN 1 END) AS read_count
       FROM message_deliveries WHERE message_id IN (${placeholders}) GROUP BY message_id, state`,
      ...messageIds,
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
  /**
   * The conversation as one of its active members sees it.
   *
   * Shared by the read endpoint and by the replay path of `createConversation`:
   * a replayed create returns what the conversation *is now* (participants may
   * have been added since), not a frozen copy of the 201 it would have returned.
   */
  function conversationForMember(conversationId: string, memberId: string): MappedConversation | null {
    const row = get(`SELECT c.id,c.created_by,c.created_at,
        COALESCE(latest.created_at,c.created_at) AS last_activity_at,
        (SELECT json_group_array(user_id) FROM (SELECT user_id FROM conversation_participants cp WHERE cp.conversation_id=c.id AND cp.left_at IS NULL ORDER BY user_id)) AS participant_ids,
        latest.id AS latest_message_id,latest.conversation_id AS latest_message_conversation_id,
        latest.sender_id AS latest_message_sender_id,latest.body AS latest_message_body,latest.created_at AS latest_message_created_at,
        latest.reply_to_message_id AS latest_message_reply_to_message_id,
        latest.quoted_message_id AS latest_message_quoted_message_id,
        latest.revoked_at AS latest_message_revoked_at,
        (SELECT count(*) FROM messages m WHERE m.conversation_id=c.id AND m.sender_id <> ? AND m.conversation_sequence > membership.last_read_sequence AND ${visibleToReader("?", "m")}) AS unread_count
        FROM conversation_participants membership JOIN conversations c ON c.id=membership.conversation_id
        LEFT JOIN messages latest ON latest.id=(SELECT id FROM messages m2 WHERE m2.conversation_id=c.id AND ${visibleToReader("?", "m2")} ORDER BY conversation_sequence DESC LIMIT 1)
        WHERE membership.user_id=? AND membership.conversation_id=? AND membership.left_at IS NULL AND membership.deleted_at IS NULL
        LIMIT 1`, memberId, memberId, memberId, memberId, memberId, memberId, memberId, memberId, conversationId);
    return row ? mapConversation(row) : null;
  }
  return Object.freeze({
    async createConversation({ actorId, participantIds, idempotencyKey = null }) {
      requiredText("actorId", actorId, 300);
      const supplied = normalizeParticipantIds("participantIds", participantIds, 20);
      const others = supplied.filter((id) => id !== actorId);
      if (!others.length) throw new ConversationInputError("A conversation requires at least one other participant.");
      if (idempotencyKey !== null && (typeof idempotencyKey !== "string" || idempotencyKey.length === 0 ||
          idempotencyKey.length > 300 || idempotencyKey.trim() !== idempotencyKey)) {
        throw new ConversationInputError("Idempotency-Key must be a non-empty trimmed string no longer than 300 characters.");
      }
      const ids = [actorId, ...others], id = randomUUID();
      const keyHash = idempotencyKey === null ? null : hash({ method: "POST", route: "/api/v1/conversations", actorId, key: idempotencyKey });
      const fingerprint = hash({ actorId, participantIds: [...ids].sort() });
      return transaction((transactionId) => {
        if (keyHash !== null) {
          const existing = get("SELECT id, request_hash FROM conversations WHERE created_by = ? AND idempotency_key_hash = ?", actorId, keyHash);
          if (existing) {
            if (existing.request_hash !== fingerprint) {
              throw new IdempotencyConflictError("The idempotency key was already used for a different conversation request.");
            }
            return conversationForMember(existing.id, actorId);
          }
        }
        // A block stands between the two people (ADR 0070 §2): opening a
        // conversation is a message that has not been written yet.
        for (const other of others) {
          if (blockedBetween(actorId, other)) throw new MessageBlockedError();
        }
        run("INSERT INTO conversations (id, created_by, idempotency_key_hash, request_hash) VALUES (?, ?, ?, ?)", id, actorId, keyHash, keyHash === null ? null : fingerprint);
        const insert = db.prepare("INSERT INTO conversation_participants (conversation_id, user_id, last_read_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
        for (const userId of ids) insert.run(id, userId);
        const row = one("SELECT * FROM conversations WHERE id = ?", id);
        migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "conversations", entityId: id, operation: "upsert", payload: row },
          ...ids.map((userId) => ({ entityType: "conversation_participants", entityId: migrationEntityKey(id, userId), operation: "upsert" as const, payload: one("SELECT * FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", id, userId) })),
        ]);
        return { id: String(row.id), createdBy: row.created_by ?? null, participantIds: ids, createdAt: isoDate(row.created_at), lastActivityAt: isoDate(row.created_at), unreadCount: 0, lastMessage: null };
      });
    },
    async updateConversationParticipants({ conversationId, actorId, addUserIds = [], removeUserIds = [] }) {
      requiredText("conversationId", conversationId, 300); requiredText("actorId", actorId, 300);
      const adds = normalizeParticipantIds("addUserIds", addUserIds, 20);
      const removes = normalizeParticipantIds("removeUserIds", removeUserIds, 20);
      if (removes.includes(actorId)) throw new ConversationInputError("The current user cannot remove themself; delete the conversation instead.");
      if (adds.some((id) => removes.includes(id))) throw new ConversationInputError("A user cannot be added and removed in the same operation.");
      return transaction((transactionId) => {
        const conversation = get("SELECT created_by FROM conversations WHERE id = ?", conversationId);
        if (!conversation) throw new ConversationNotFoundError();
        requireMember(conversationId, actorId);
        if (conversation.created_by !== actorId) throw new ConversationAccessError("Only the conversation creator can manage participants.");
        if (removes.includes(conversation.created_by)) throw new ConversationInputError("The conversation creator cannot be removed from its own conversation.");
        const members = activeParticipants(conversationId);
        for (const added of adds) {
          // A deactivated account may not be put into a conversation, and a
          // block between the newcomer and anybody already in it is refused
          // (ADR 0070 §2, §7).
          if (accountStatus(added) === "deactivated") throw new AccountDeactivatedError();
          for (const member of members) {
            if (member === added) continue;
            if (blockedBetween(member, added)) throw new MessageBlockedError();
          }
        }
        for (const userId of adds) {
          run(`INSERT INTO conversation_participants (conversation_id,user_id,last_read_at,last_read_sequence)
            VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), (SELECT last_message_sequence FROM conversations WHERE id = ?))
            ON CONFLICT(conversation_id,user_id) DO UPDATE SET left_at = NULL, deleted_at = NULL,
              joined_at = CASE WHEN conversation_participants.left_at IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE conversation_participants.joined_at END,
              last_read_at = CASE WHEN conversation_participants.left_at IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE conversation_participants.last_read_at END,
              last_read_sequence = CASE WHEN conversation_participants.left_at IS NOT NULL THEN excluded.last_read_sequence ELSE conversation_participants.last_read_sequence END`, conversationId, userId, conversationId);
        }
        for (const userId of removes) run("UPDATE conversation_participants SET left_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", conversationId, userId);
        const changedUserIds = [...new Set([...adds, ...removes])];
        migrationCapture.captureInTransaction(db, transactionId, changedUserIds.map((userId) => ({
          entityType: "conversation_participants", entityId: migrationEntityKey(conversationId, userId), operation: "upsert" as const,
          payload: one("SELECT * FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", conversationId, userId),
        })).filter((change) => change.payload != null));
        return all("SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND left_at IS NULL ORDER BY user_id", conversationId).map((row) => row.user_id);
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
      requiredText("conversationId", conversationId, 300); requiredText("actorId", actorId, 300);
      return transaction((transactionId) => {
        const conversation = get("SELECT id, last_message_sequence FROM conversations WHERE id = ?", conversationId);
        if (!conversation) return false;
        const membership = membershipRow(conversationId, actorId);
        if (!membership || membership.left_at !== null) throw new ConversationAccessError();
        run("UPDATE conversation_participants SET deleted_at = ? WHERE conversation_id = ? AND user_id = ?",
          new Date().toISOString(), conversationId, actorId);
        migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "conversation_participants", entityId: migrationEntityKey(conversationId, actorId), operation: "upsert", payload: one("SELECT * FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", conversationId, actorId) },
        ]);
        return true;
      });
    },
    async markConversationAsRead({ conversationId, actorId }) {
      requiredText("conversationId", conversationId, 300); requiredText("actorId", actorId, 300);
      return transaction((transactionId) => {
        const result = run(`UPDATE conversation_participants SET last_read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
          last_read_sequence = (SELECT last_message_sequence FROM conversations WHERE id = ?)
          WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL AND deleted_at IS NULL`, conversationId, conversationId, actorId);
        if (!result.changes) throw new ConversationAccessError();
        // The read sequence and the per-message receipt are written together,
        // so the unread count and the read receipts can never disagree
        // (ADR 0070 §4).
        run(`UPDATE message_deliveries SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND message_id IN (
            SELECT id FROM messages WHERE conversation_id = ? AND conversation_sequence <= (SELECT last_message_sequence FROM conversations WHERE id = ?))`,
          new Date().toISOString(), actorId, conversationId, conversationId);
        migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "conversation_participants", entityId: migrationEntityKey(conversationId, actorId), operation: "upsert", payload: one("SELECT * FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", conversationId, actorId) },
        ]);
        return true;
      });
    },
    async listConversationMessages({ conversationId, actorId, limit = 100, before = null }) {
      requiredText("conversationId", conversationId, 300); requiredText("actorId", actorId, 300);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError("limit must be an integer between 1 and 100.");
      if (before !== null && !isUuid(before)) throw new InvalidMessageCursorError("The message cursor must be a valid message ID.");
      requireMember(conversationId, actorId);
      const visible = visibleToReader("?", "m");
      let rows: SqliteRow[];
      if (before === null) {
        rows = all(`SELECT ${MESSAGE_COLUMNS} FROM (SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at, m.conversation_sequence, m.reply_to_message_id, m.quoted_message_id, m.revoked_at
            FROM messages m WHERE m.conversation_id = ? AND ${visible} ORDER BY m.conversation_sequence DESC LIMIT ?) recent ORDER BY conversation_sequence`,
          conversationId, actorId, actorId, actorId, limit);
      } else {
        const cursor = get("SELECT conversation_sequence FROM messages WHERE id = ? AND conversation_id = ?", before, conversationId);
        if (!cursor) throw new InvalidMessageCursorError();
        rows = all(`SELECT ${MESSAGE_COLUMNS} FROM (SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at, m.conversation_sequence, m.reply_to_message_id, m.quoted_message_id, m.revoked_at
            FROM messages m WHERE m.conversation_id = ? AND m.conversation_sequence < ? AND ${visible} ORDER BY m.conversation_sequence DESC LIMIT ?) older ORDER BY conversation_sequence`,
          conversationId, cursor.conversation_sequence, actorId, actorId, actorId, limit);
      }
      const messages = rows.map((row) => mapMessage(row));
      const summaries = deliverySummaries(messages.filter((message) => message.senderId === actorId).map((message) => message.id));
      for (const message of messages) {
        if (message.senderId === actorId) message.delivery = summaries.get(message.id) ?? { delivered: 0, read: 0, suppressed: 0 };
      }
      return messages;
    },
    async getConversation({ conversationId, actorId }) {
      requiredText("conversationId", conversationId, 300);
      requiredText("actorId", actorId, 300);
      return conversationForMember(conversationId, actorId);
    },
    async listConversations({ actorId, limit = 50 }) {
      requiredText("actorId", actorId, 300);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError("limit must be an integer between 1 and 100.");
      const visible = visibleToReader("?", "m");
      const latestVisible = visibleToReader("?", "m2");
      return all(`SELECT c.id,c.created_by,c.created_at,
        COALESCE(latest.created_at,c.created_at) AS last_activity_at,
        (SELECT json_group_array(user_id) FROM (SELECT user_id FROM conversation_participants cp WHERE cp.conversation_id=c.id AND cp.left_at IS NULL ORDER BY user_id)) AS participant_ids,
        latest.id AS latest_message_id,latest.conversation_id AS latest_message_conversation_id,
        latest.sender_id AS latest_message_sender_id,latest.body AS latest_message_body,latest.created_at AS latest_message_created_at,
        latest.reply_to_message_id AS latest_message_reply_to_message_id,
        latest.quoted_message_id AS latest_message_quoted_message_id,
        latest.revoked_at AS latest_message_revoked_at,
        (SELECT count(*) FROM messages m WHERE m.conversation_id=c.id AND m.sender_id <> ? AND m.conversation_sequence > membership.last_read_sequence AND ${visible}) AS unread_count
        FROM conversation_participants membership JOIN conversations c ON c.id=membership.conversation_id
        LEFT JOIN messages latest ON latest.id=(SELECT id FROM messages m2 WHERE m2.conversation_id=c.id AND ${latestVisible} ORDER BY conversation_sequence DESC LIMIT 1)
        WHERE membership.user_id=? AND membership.left_at IS NULL AND membership.deleted_at IS NULL
        ORDER BY COALESCE(latest.created_at,c.created_at) DESC,c.id DESC LIMIT ?`,
        actorId, actorId, actorId, actorId, actorId, actorId, actorId, actorId, limit).map(mapConversation);
    },
    async persistMessage({ conversationId, senderId, body, idempotencyKey, replyToMessageId = null, quotedMessageId = null }) {
      for (const [name, value] of Object.entries({ conversationId, senderId, body, idempotencyKey })) requiredText(name, value, name === "body" ? 20000 : 300);
      const replyTo = normalizeMessageReference(replyToMessageId, "replyToMessageId");
      const quoted = normalizeMessageReference(quotedMessageId, "quotedMessageId");
      // The fingerprint keeps its old shape when there is nothing to reference,
      // so a message written before ADR 0070 is still replayable with its key.
      const requestHash = hash(replyTo === null && quoted === null
        ? { conversationId, senderId, body }
        : { conversationId, senderId, body, replyToMessageId: replyTo, quotedMessageId: quoted });
      return transaction((transactionId) => {
        requireMember(conversationId, senderId);
        const existing = findMessage(senderId, idempotencyKey);
        if (existing) return sameRequest(existing, requestHash);
        // A deactivated account does not write new messages (ADR 0070 §7).
        if (accountStatus(senderId) === "deactivated") throw new AccountDeactivatedError();
        const members = activeParticipants(conversationId);
        for (const member of members) {
          if (member === senderId) continue;
          if (blockedBetween(senderId, member)) throw new MessageBlockedError();
        }
        for (const reference of [replyTo, quoted]) {
          if (reference === null) continue;
          const target = get(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`, reference);
          if (!target || target.conversation_id !== conversationId) throw new MessageReferenceNotFoundError();
          if (target.revoked_at !== null && target.revoked_at !== undefined) throw new MessageRevokedError();
          if (blockedBetween(senderId, target.sender_id)) throw new MessageReferenceNotFoundError();
        }
        const id = randomUUID();
        const createdAt = new Date().toISOString();
        // BEGIN IMMEDIATE serializes this counter, message and outbox write with
        // marks and membership changes on every SQLite connection.
        run("UPDATE conversations SET last_message_sequence = last_message_sequence + 1 WHERE id = ?", conversationId);
        run(`INSERT INTO messages (id,conversation_id,sender_id,body,idempotency_key,request_hash,created_at,conversation_sequence,reply_to_message_id,quoted_message_id)
          VALUES (?,?,?,?,?,?,?,(SELECT last_message_sequence FROM conversations WHERE id = ?),?,?)`,
          id, conversationId, senderId, body, idempotencyKey, requestHash, createdAt, conversationId, replyTo, quoted);
        // The delivery decision is made here, once, and written down
        // (ADR 0070 §3, §4).
        const now = new Date().toISOString();
        const deliveries: CapturedChange[] = [];
        let delivered = 0, suppressed = 0;
        for (const member of members) {
          if (member === senderId) continue;
          const state = deliveryState(member, senderId, conversationId);
          run("INSERT INTO message_deliveries (message_id,user_id,state,delivered_at) VALUES (?,?,?,?)",
            id, member, state, state === "delivered" ? now : null);
          deliveries.push({
            entityType: "message_deliveries",
            entityId: migrationEntityKey(id, member),
            operation: "upsert" as const,
            payload: one("SELECT * FROM message_deliveries WHERE message_id = ? AND user_id = ?", id, member),
          });
          if (state === "delivered") delivered += 1; else suppressed += 1;
        }
        // New activity reopens a conversation somebody deleted from their own
        // view (ADR 0070 §1).
        const reopened = all("SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND deleted_at IS NOT NULL", conversationId);
        if (reopened.length) {
          run("UPDATE conversation_participants SET deleted_at = NULL WHERE conversation_id = ? AND deleted_at IS NOT NULL", conversationId);
          for (const row of reopened) {
            deliveries.push({
              entityType: "conversation_participants",
              entityId: migrationEntityKey(conversationId, row.user_id),
              operation: "upsert" as const,
              payload: one("SELECT * FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", conversationId, row.user_id),
            });
          }
        }
        const outboxId = randomUUID();
        const outboxPayload = { messageId:id, conversationId, senderId };
        run("INSERT INTO outbox_events (id,event_key,event_type,aggregate_id,payload) VALUES (?,?,?,?,?)", outboxId, `message:${id}`, "message.created", id, JSON.stringify(outboxPayload));
        migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "conversations", entityId: conversationId, operation: "upsert", payload: one("SELECT * FROM conversations WHERE id = ?", conversationId) },
          { entityType: "messages", entityId: id, operation: "upsert", payload: one("SELECT * FROM messages WHERE id = ?", id) },
          { entityType: "outbox_events", entityId: outboxId, operation: "upsert", payload: one("SELECT * FROM outbox_events WHERE id = ?", outboxId) },
          ...deliveries,
        ]);
        const message = mapMessage(one(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`, id));
        message.delivery = { delivered, read: 0, suppressed };
        return message;
      });
    },
    async listConversationParticipantIds({ conversationId }) {
      requiredText("conversationId", conversationId, 300);
      return all("SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND left_at IS NULL ORDER BY user_id", conversationId).map((row) => row.user_id);
    },
    /** The people the caller has blocked (ADR 0070 §2). */
    async listMessageBlocks({ actorId }) {
      requiredText("actorId", actorId, 300);
      return all("SELECT blocker_id, blocked_id, created_at FROM message_blocks WHERE blocker_id = ? ORDER BY created_at DESC, blocked_id ASC", actorId)
        .map((row) => ({ blockerId: String(row.blocker_id), blockedId: String(row.blocked_id), createdAt: isoDate(row.created_at) }));
    },
    /**
     * Block one person.
     *
     * Blocking the same person twice is one block, not two: the second call
     * answers with the block that is already there.
     */
    async createMessageBlock({ actorId, blockedUserId }) {
      requiredText("actorId", actorId, 300); requiredText("blockedUserId", blockedUserId, 300);
      if (actorId === blockedUserId) throw new ConversationInputError("A user cannot block themself.");
      return transaction((transactionId) => {
        const createdAt = new Date().toISOString();
        run("INSERT INTO message_blocks (blocker_id,blocked_id,created_at) VALUES (?,?,?) ON CONFLICT(blocker_id,blocked_id) DO NOTHING", actorId, blockedUserId, createdAt);
        const row = one("SELECT blocker_id, blocked_id, created_at FROM message_blocks WHERE blocker_id = ? AND blocked_id = ?", actorId, blockedUserId);
        migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "message_blocks", entityId: migrationEntityKey(actorId, blockedUserId), operation: "upsert", payload: row },
        ]);
        return { blockerId: String(row.blocker_id), blockedId: String(row.blocked_id), createdAt: isoDate(row.created_at) };
      });
    },
    /** Lift a block. `false` when there was no such block. */
    async deleteMessageBlock({ actorId, blockedUserId }) {
      requiredText("actorId", actorId, 300); requiredText("blockedUserId", blockedUserId, 300);
      return transaction((transactionId) => {
        const row = get("SELECT blocker_id, blocked_id FROM message_blocks WHERE blocker_id = ? AND blocked_id = ?", actorId, blockedUserId);
        if (!row) return false;
        run("DELETE FROM message_blocks WHERE blocker_id = ? AND blocked_id = ?", actorId, blockedUserId);
        migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "message_blocks", entityId: migrationEntityKey(actorId, blockedUserId), operation: "delete", payload: null },
        ]);
        return true;
      });
    },
    /** The effective receiving preference of the caller (ADR 0070 §3). */
    async getMessageReceivingPreference({ actorId, conversationId = null }) {
      requiredText("actorId", actorId, 300);
      const scope = conversationId ?? GLOBAL_PREFERENCE_SCOPE;
      const mode = effectivePreference(actorId, scope);
      const row = get(
        "SELECT conversation_id, mode, updated_at FROM message_receiving_preferences WHERE user_id = ? AND conversation_id = ?",
        actorId, scope,
      ) ?? get(
        "SELECT conversation_id, mode, updated_at FROM message_receiving_preferences WHERE user_id = ? AND conversation_id = ?",
        actorId, GLOBAL_PREFERENCE_SCOPE,
      );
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
      return transaction((transactionId) => {
        const updatedAt = new Date().toISOString();
        run("INSERT INTO message_receiving_preferences (user_id,conversation_id,mode,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,conversation_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at",
          actorId, scope, mode, updatedAt);
        const row = one("SELECT user_id, conversation_id, mode, updated_at FROM message_receiving_preferences WHERE user_id = ? AND conversation_id = ?", actorId, scope);
        migrationCapture.captureInTransaction(db, transactionId, [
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
      requiredText("messageId", messageId, 300); requiredText("conversationId", conversationId, 300); requiredText("actorId", actorId, 300);
      return transaction((transactionId) => {
        const row = get(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ? AND conversation_id = ?`, messageId, conversationId);
        // A message that is not there and a message that belongs to somebody
        // else are the same answer: the caller may not know that it exists.
        if (!row || row.sender_id !== actorId) return null;
        if (row.revoked_at === null || row.revoked_at === undefined) {
          const createdAt = new Date(row.created_at).getTime();
          const elapsed = new Date(now).getTime() - createdAt;
          if (!Number.isFinite(elapsed) || elapsed > windowSeconds * 1000) throw new MessageRevokeWindowClosedError();
          run("UPDATE messages SET body = ?, revoked_at = ? WHERE id = ?", REVOKED_MESSAGE_BODY, new Date().toISOString(), messageId);
          const outboxId = randomUUID();
          run("INSERT INTO outbox_events (id,event_key,event_type,aggregate_id,payload) VALUES (?,?,?,?,?)",
            outboxId, `message:${messageId}:revoked`, "message.revoked", messageId, JSON.stringify({ messageId, conversationId: row.conversation_id, senderId: actorId }));
          migrationCapture.captureInTransaction(db, transactionId, [
            { entityType: "messages", entityId: messageId, operation: "upsert", payload: one("SELECT * FROM messages WHERE id = ?", messageId) },
            { entityType: "outbox_events", entityId: outboxId, operation: "upsert", payload: one("SELECT * FROM outbox_events WHERE id = ?", outboxId) },
          ]);
        }
        return mapMessage(one(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`, messageId));
      });
    },
  }) satisfies Pick<TypedPersistenceAdapterContract, "createConversation" | "updateConversationParticipants" | "deleteConversation" | "markConversationAsRead" | "listConversationMessages" | "getConversation" | "listConversations" | "persistMessage" | "listConversationParticipantIds" | "listMessageBlocks" | "createMessageBlock" | "deleteMessageBlock" | "getMessageReceivingPreference" | "setMessageReceivingPreference" | "revokeMessage">;
}
