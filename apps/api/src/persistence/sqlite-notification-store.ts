import { createHash, randomUUID } from "node:crypto";
import { createMigrationTransactionId } from "./provider-migration-journal.ts";
import { createSqliteProviderMigrationCapture, type CapturedChange } from "./sqlite-provider-migration-capture.ts";
import { InvalidMessageCursorError, IdempotencyConflictError } from "../domain/errors.ts";
import { isUuid } from "../domain/validation.ts";
import type { NotificationReceipt, TypedPersistenceAdapterContract } from "../application/persistence-ports.ts";
import type { SqliteRow, SqliteRunner } from "./sqlite.ts";

/**
 * SQLite persistence slice for notifications. This remains an opt-in adapter
 * component until every persistence port has contract parity.
 */
function requiredText(name: string, value: unknown): void {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    throw new TypeError(`${name} must be a non-empty, trimmed string.`);
  }
}
function requestHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function parsePayload(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}
/** The row a capture is about to journal; a missing one is a bug, not a payload. */
function notificationSnapshot(db: SqliteRunner, notificationId: string): SqliteRow {
  const snapshot = db.prepare("SELECT * FROM notifications WHERE id = ?").get(notificationId);
  if (!snapshot) throw new Error("The notification row disappeared during its own transaction.");
  return snapshot;
}
function mapNotification(row: SqliteRow) {
  return {
    id: row.id,
    userId: row.user_id,
    eventKey: row.event_key,
    payload: parsePayload(row.payload),
    createdAt: new Date(row.created_at).toISOString(),
    readAt: row.read_at == null ? null : new Date(row.read_at).toISOString(),
  };
}

export function createSqliteNotificationStore(db: SqliteRunner) {
  if (!db || typeof db.prepare !== "function" || typeof db.exec !== "function") {
    throw new TypeError("A SQLite database connection is required.");
  }
  const migrationCapture = createSqliteProviderMigrationCapture(db);
  const list = db.prepare(
    "SELECT id, user_id, event_key, payload, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
  );
  /**
   * The same read, continued from a place in the `(created_at DESC, id DESC)`
   * order.
   *
   * The comparison is expanded rather than written as a row value so it says the
   * same thing on both providers and still uses `notifications_user_created_idx`:
   * strictly older timestamps, plus the same millisecond broken by descending id.
   * `created_at` is stored at millisecond precision (the schema default is
   * `strftime('%Y-%m-%dT%H:%M:%fZ')`, and the PostgreSQL migration 0030 enforces
   * the same), so the string in the cursor is the string in the row and no row
   * inside the boundary millisecond can be skipped.
   */
  const listAfter = db.prepare(
    "SELECT id, user_id, event_key, payload, created_at, read_at FROM notifications WHERE user_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?",
  );
  const unread = db.prepare("SELECT count(*) AS count FROM notifications WHERE user_id = ? AND read_at IS NULL");
  const markAll = db.prepare(
    "UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ? AND read_at IS NULL",
  );
  const markOne = db.prepare(
    "UPDATE notifications SET read_at = COALESCE(read_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ? AND user_id = ?",
  );
  const getOne = db.prepare(
    "SELECT id, user_id, event_key, payload, created_at, read_at FROM notifications WHERE id = ? AND user_id = ?",
  );
  const insert = db.prepare(
    "INSERT INTO notifications (id, user_id, event_key, payload, payload_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, event_key) DO NOTHING",
  );
  const getByKey = db.prepare(
    "SELECT id, user_id, event_key, payload, created_at, payload_hash FROM notifications WHERE user_id = ? AND event_key = ?",
  );

  return Object.freeze({
    async deliverMessageNotifications({ eventKey, messageId, conversationId, senderId }) {
      for (const [name, value] of Object.entries({ eventKey, conversationId, senderId })) requiredText(name, value);
      if (!isUuid(messageId)) throw new TypeError("messageId must be a valid UUID.");
      const payload = { type: "message.created", messageId, conversationId, senderId };
      const hash = requestHash(payload);
      // BEGIN IMMEDIATE serializes this transaction with membership changes
      // and conversation deletion, including across SQLite connections.
      const transactionId = createMigrationTransactionId();
      const changes: CapturedChange[] = [];
      db.exec("BEGIN IMMEDIATE");
      try {
        const conversation = db.prepare("SELECT id FROM conversations WHERE id = ?").get(conversationId);
        if (!conversation) { db.exec("COMMIT"); return false; }
        const message = db.prepare("SELECT 1 FROM messages WHERE id = ? AND conversation_id = ? AND sender_id = ?")
          .get(messageId, conversationId, senderId);
        if (!message) throw new Error("Message notification event does not match a persisted message.");
        // A recipient whose delivery was suppressed — by a block or by their
        // receiving preference — gets no inbox row (ADR 0070 §2, §3). The
        // decision was made when the message was written; the delivery row is
        // where it is written down.
        const participants = db.prepare(`SELECT user_id FROM conversation_participants
            WHERE conversation_id = ? AND left_at IS NULL AND deleted_at IS NULL AND user_id <> ?
              AND NOT EXISTS (SELECT 1 FROM message_deliveries d WHERE d.message_id = ? AND d.user_id = conversation_participants.user_id AND d.state = 'suppressed')
            ORDER BY user_id`)
          .all(conversationId, senderId, messageId);
        for (const { user_id: userId } of participants) {
          const notificationId = randomUUID();
          const inserted = insert.run(notificationId, userId, eventKey, JSON.stringify(payload), hash);
          const row = getByKey.get(userId, eventKey);
          if (Number(inserted.changes) === 1) {
            const snapshot = db.prepare("SELECT * FROM notifications WHERE id = ?").get(notificationId);
            if (snapshot) changes.push({ entityType: "notifications", entityId: notificationId, operation: "upsert", payload: snapshot });
          }
          if (!row) throw new Error("Notification idempotency row disappeared during transaction.");
          if (row.payload_hash !== hash) throw new IdempotencyConflictError("The notification event key was already used with a different payload.");
        }
        migrationCapture.captureInTransaction(db, transactionId, changes);
        db.exec("COMMIT");
        return true;
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch { /* Preserve the original error. */ }
        throw error;
      }
    },
    async listNotifications({ actorId, limit = 50, cursor = null }) {
      requiredText("actorId", actorId);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError("limit must be an integer between 1 and 100.");
      }
      const hasCursor = cursor !== null && cursor !== undefined;
      if (!hasCursor) return list.all(actorId, limit).map(mapNotification);
      // Malformed input is refused rather than compared: a cursor is half of a
      // sort key, and an unusable half can only fail in SQL.
      if (typeof cursor !== "object" || typeof cursor.at !== "string" || typeof cursor.id !== "string") {
        throw new TypeError("cursor must be {at, id} or null.");
      }
      return listAfter.all(actorId, cursor.at, cursor.at, cursor.id, limit).map(mapNotification);
    },
    async getUnreadNotificationCount({ actorId }) {
      requiredText("actorId", actorId);
      // `count(*)` always answers one row, so the read cannot be empty.
      const counted = unread.get(actorId);
      return Number(counted?.count ?? 0);
    },
    async markAllNotificationsRead({ actorId }) {
      requiredText("actorId", actorId);
      const transactionId = createMigrationTransactionId();
      db.exec("BEGIN IMMEDIATE");
      try {
        const targets = db.prepare("SELECT id FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY id").all(actorId);
        const changed = Number(markAll.run(actorId).changes);
        const changes: CapturedChange[] = [];
        for (const { id } of targets) {
          const snapshot = notificationSnapshot(db, id);
          changes.push({ entityType: "notifications", entityId: String(id), operation: "upsert", payload: snapshot });
        }
        migrationCapture.captureInTransaction(db, transactionId, changes);
        db.exec("COMMIT");
        return changed;
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch {}
        throw error;
      }
    },
    async markNotificationRead({ notificationId, actorId }) {
      requiredText("actorId", actorId);
      if (!isUuid(notificationId)) {
        throw new InvalidMessageCursorError("notificationId must be a valid notification ID.");
      }
      const transactionId = createMigrationTransactionId();
      db.exec("BEGIN IMMEDIATE");
      try {
        const before = getOne.get(notificationId, actorId);
        markOne.run(notificationId, actorId);
        const row = getOne.get(notificationId, actorId);
        if (before && before.read_at == null && row) {
          migrationCapture.captureInTransaction(db, transactionId, [
            { entityType: "notifications", entityId: notificationId, operation: "upsert", payload: notificationSnapshot(db, notificationId) },
          ]);
        }
        db.exec("COMMIT");
        return row ? mapNotification(row) : null;
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch {}
        throw error;
      }
    },
    async createNotification({ userId, eventKey, payload }) {
      requiredText("userId", userId);
      requiredText("eventKey", eventKey);
      if (payload === undefined) throw new TypeError("payload is required.");
      const hash = requestHash(payload);
      const transactionId = createMigrationTransactionId();
      db.exec("BEGIN IMMEDIATE");
      try {
        const notificationId = randomUUID();
        const insertResult = insert.run(notificationId, userId, eventKey, JSON.stringify(payload), hash);
        const row = getByKey.get(userId, eventKey);
        if (!row) throw new Error("Notification idempotency row disappeared during transaction.");
        if (row.payload_hash !== hash) {
          throw new IdempotencyConflictError("The notification event key was already used with a different payload.");
        }
        const duplicate = Number(insertResult.changes) === 0;
        if (!duplicate) migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "notifications", entityId: notificationId, operation: "upsert", payload: notificationSnapshot(db, notificationId) },
        ]);
        db.exec("COMMIT");
        return {
          id: row.id,
          userId: row.user_id,
          eventKey: row.event_key,
          payload: parsePayload(row.payload),
          createdAt: new Date(row.created_at).toISOString(),
          duplicate,
        };
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch { /* Preserve the original error. */ }
        throw error;
      }
    },
    /**
     * Many inbox rows, one transaction (audit F-23).
     *
     * `createNotification` per recipient is what deletion used to do: up to 200
     * `BEGIN IMMEDIATE` … `COMMIT` cycles inside one `DELETE` request, each one
     * taking the SQLite write lock away from every other writer. This is the same
     * work in one transaction and one commit.
     *
     * The loop is deliberate rather than a multi-row `INSERT`: each row needs its
     * own `ON CONFLICT` answer (`duplicate`) and its own payload-hash check, and
     * the batch is bounded by its caller. Receipts come back in input order.
     */
    async createNotifications(inputs: { userId: string; eventKey: string; payload: unknown }[]) {
      if (!Array.isArray(inputs)) throw new TypeError("createNotifications expects an array of notification inputs.");
      if (inputs.length === 0) return [];
      const prepared = inputs.map(({ userId, eventKey, payload }) => {
        requiredText("userId", userId);
        requiredText("eventKey", eventKey);
        if (payload === undefined) throw new TypeError("payload is required.");
        return { userId, eventKey, payload, hash: requestHash(payload) };
      });

      const transactionId = createMigrationTransactionId();
      const changes: CapturedChange[] = [];
      const receipts: NotificationReceipt[] = [];
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const { userId, eventKey, payload, hash } of prepared) {
          const notificationId = randomUUID();
          const insertResult = insert.run(notificationId, userId, eventKey, JSON.stringify(payload), hash);
          const row = getByKey.get(userId, eventKey);
          if (!row) throw new Error("Notification idempotency row disappeared during transaction.");
          if (row.payload_hash !== hash) {
            // One conflict rolls the whole batch back: a caller that asked for
            // fifty notices should not be handed thirty-five and no error.
            throw new IdempotencyConflictError("The notification event key was already used with a different payload.");
          }
          const duplicate = Number(insertResult.changes) === 0;
          if (!duplicate) {
            const snapshot = db.prepare("SELECT * FROM notifications WHERE id = ?").get(notificationId);
            if (snapshot) changes.push({ entityType: "notifications", entityId: notificationId, operation: "upsert", payload: snapshot });
          }
          receipts.push({
            id: row.id,
            userId: row.user_id,
            eventKey: row.event_key,
            payload: parsePayload(row.payload),
            createdAt: new Date(row.created_at).toISOString(),
            duplicate,
          });
        }
        migrationCapture.captureInTransaction(db, transactionId, changes);
        db.exec("COMMIT");
        return receipts;
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch { /* Preserve the original error. */ }
        throw error;
      }
    },
  }) satisfies Pick<TypedPersistenceAdapterContract, "deliverMessageNotifications" | "listNotifications" | "getUnreadNotificationCount" | "markAllNotificationsRead" | "markNotificationRead" | "createNotification" | "createNotifications">;
}
