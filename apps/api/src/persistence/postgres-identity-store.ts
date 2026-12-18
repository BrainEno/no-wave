import { createMigrationTransactionId } from "./provider-migration-journal.ts";
import { createPostgresProviderMigrationCapture, migrationEntityKey, type CapturedChange } from "./postgres-provider-migration-capture.ts";
import { DEFAULT_AUTHOR_DISPLAY_NAME } from "../domain/profile.ts";
import { isUuid } from "../domain/validation.ts";
import { IDENTITY_MAIL_EVENT_TYPE, identityMailEventKey } from "../application/identity-mail-contract.ts";
import {
  ACCOUNT_LIFECYCLE_AUDIT_RETENTION_DAYS,
  ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE,
  type StoredAccountLifecycleAuditEntry,
} from "../application/account-lifecycle.ts";
import type { IdentityAccountStatus } from "../application/identity.ts";
import type { TypedPersistenceAdapterContract } from "../application/persistence-ports.ts";
import type { PgDatabase, PgExecutor, PgRow } from "./postgres-driver.ts";
import { isoDate, isoDateOrNull } from "./postgres-shared.ts";

/** One lifecycle audit row, as both providers answer it. */
const mapLifecycleAudit = (row: PgRow): StoredAccountLifecycleAuditEntry => ({
  id: String(row.id),
  subjectId: String(row.subject_id),
  actorId: String(row.actor_id),
  action: row.action === "reactivated" ? "reactivated" : "deactivated",
  occurredAt: isoDate(row.occurred_at),
  receiptStatus: row.receipt_status === "sent" ? "sent" :
    row.receipt_status === "failed" ? "failed" :
      row.receipt_status === "skipped" ? "skipped" : "pending",
  receiptOutboxId: row.receipt_outbox_id === null || row.receipt_outbox_id === undefined ? null : String(row.receipt_outbox_id),
  receiptSentAt: isoDateOrNull(row.receipt_sent_at),
  receiptAttempts: Number(row.receipt_attempts ?? 0),
});

/**
 * PostgreSQL identity persistence. Refresh rotation, replay detection, logout
 * and access-token revocation all serialize on the same session row.
 */
export function createPostgresIdentityStore(sql: PgDatabase) {
  const migrationCapture = createPostgresProviderMigrationCapture(sql);
  async function captureChanges(tx: PgExecutor, transactionId: string, changes: readonly CapturedChange[]): Promise<void> {
    await migrationCapture.captureInTransaction(tx, transactionId, changes);
  }

  // Serialize the final credential/verification write with address changes
  // and token replacements. A consumed row is still proof only while it is
  // present, has the right purpose/owner, and names the current address.
  async function hasConsumedTokenProof(tx: PgExecutor, userId: string, tokenHash: string, purpose: string): Promise<boolean> {
    const accounts = await tx.unsafe("SELECT email FROM auth_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
    if (!accounts[0]) return false;
    const rows = await tx.unsafe(`SELECT 1 FROM auth_identity_tokens
      WHERE token_hash = $1 AND user_id = $2 AND purpose = $3 AND consumed_at IS NOT NULL AND email = $4`,
    [tokenHash, userId, purpose, accounts[0].email]);
    return Boolean(rows[0]);
  }

  async function captureSessionSnapshot(tx: PgExecutor, transactionId: string, sessionId: string): Promise<void> {
    const [sessions, accessTokens, refreshTokens] = await Promise.all([
      tx.unsafe("SELECT * FROM auth_sessions WHERE id = $1", [sessionId]),
      tx.unsafe("SELECT * FROM auth_access_tokens WHERE session_id = $1", [sessionId]),
      tx.unsafe("SELECT * FROM auth_refresh_tokens WHERE session_id = $1", [sessionId]),
    ]);
    const accessIds = accessTokens.map((row) => row.token_id);
    const revoked = accessIds.length
      ? await tx.unsafe("SELECT * FROM revoked_sessions WHERE session_id = $1 OR session_id = ANY($2::text[])", [sessionId, accessIds])
      : await tx.unsafe("SELECT * FROM revoked_sessions WHERE session_id = $1", [sessionId]);
    const changes: CapturedChange[] = [];
    if (sessions[0]) changes.push({ entityType: "auth_sessions", entityId: sessions[0].id, operation: "upsert", payload: sessions[0] });
    changes.push(...accessTokens.map((row) => ({ entityType: "auth_access_tokens", entityId: row.token_id, operation: "upsert" as const, payload: row })));
    changes.push(...refreshTokens.map((row) => ({ entityType: "auth_refresh_tokens", entityId: row.token_hash, operation: "upsert" as const, payload: row })));
    changes.push(...revoked.map((row) => ({ entityType: "revoked_sessions", entityId: row.session_id, operation: "upsert" as const, payload: row })));
    await captureChanges(tx, transactionId, changes);
  }

  async function insertSession(
    tx: PgExecutor,
    session: {
      sessionId: string;
      userId: string;
      expiresAt: string | Date;
      accessTokenId: string;
      accessExpiresAt: string | Date;
      refreshHash: string;
    },
  ): Promise<void> {
    await tx.unsafe(
      "INSERT INTO auth_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)",
      [session.sessionId, session.userId, session.expiresAt],
    );
    await tx.unsafe(
      "INSERT INTO auth_access_tokens (token_id, session_id, expires_at) VALUES ($1, $2, $3)",
      [session.accessTokenId, session.sessionId, session.accessExpiresAt],
    );
    await tx.unsafe(
      "INSERT INTO auth_refresh_tokens (token_hash, session_id) VALUES ($1, $2)",
      [session.refreshHash, session.sessionId],
    );
  }

  async function revokeLockedSession(tx: PgExecutor, sessionId: string): Promise<void> {
    await tx.unsafe("UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, clock_timestamp()) WHERE id = $1", [sessionId]);
    await tx.unsafe(
      `INSERT INTO revoked_sessions (session_id, expires_at)
       SELECT token_id, expires_at FROM auth_access_tokens WHERE session_id = $1
       ON CONFLICT (session_id) DO UPDATE SET
         expires_at = GREATEST(revoked_sessions.expires_at, EXCLUDED.expires_at), revoked_at = clock_timestamp()`,
      [sessionId],
    );
  }

  return Object.freeze({
    async createIdentityAccount({ userId, email, passwordHash, session, displayName = DEFAULT_AUTHOR_DISPLAY_NAME }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const inserted = await tx.unsafe(
          "INSERT INTO auth_accounts (user_id, email, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING user_id",
          [userId, email, passwordHash],
        );
        if (!inserted[0]) return false;
        await insertSession(tx, { ...session, userId });
        // See the SQLite adapter: the author row is part of the account, and
        // ON CONFLICT protects a profile an older deployment already created.
        await tx.unsafe("INSERT INTO user_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [userId]);
        await tx.unsafe(
          "INSERT INTO user_profile_translations (user_id, locale, display_name, bio) VALUES ($1, 'zh-CN', $2, '') ON CONFLICT (user_id, locale) DO NOTHING",
          [userId, displayName],
        );
        const [accounts, profiles, translations] = await Promise.all([
          tx.unsafe("SELECT * FROM auth_accounts WHERE user_id = $1", [userId]),
          tx.unsafe("SELECT * FROM user_profiles WHERE user_id = $1", [userId]),
          tx.unsafe("SELECT * FROM user_profile_translations WHERE user_id = $1 AND locale = $2", [userId, "zh-CN"]),
        ]);
        await captureChanges(tx, transactionId, [
          { entityType: "auth_accounts", entityId: userId, operation: "upsert", payload: accounts[0] },
          { entityType: "user_profiles", entityId: userId, operation: "upsert", payload: profiles[0] },
          { entityType: "user_profile_translations", entityId: migrationEntityKey(userId, "zh-CN"), operation: "upsert", payload: translations[0] },
        ]);
        await captureSessionSnapshot(tx, transactionId, session.sessionId);
        return true;
      });
    },
    async findIdentityAccount({ email }) {
      const rows = await sql.unsafe("SELECT user_id, password_hash, status FROM auth_accounts WHERE email = $1", [email]);
      return rows[0]
        ? { userId: rows[0].user_id, passwordHash: rows[0].password_hash, status: (rows[0].status === "deactivated" ? "deactivated" : "active") as IdentityAccountStatus }
        : null;
    },
    /**
     * Switch an account between active and deactivated, and end every session
     * of a deactivated account in the same transaction (ADR 0070 §7).
     *
     * The account row is locked first and the sessions second — the same order
     * the password replacement uses — so this cannot interleave with a session
     * that is being created right now, and a session created afterwards is
     * refused by `createIdentitySession`, which re-reads the account under its
     * own lock.
     */
    async setIdentityAccountStatus({ userId, status, deactivatedAt, proof, session, audit, receipt }) {
      if (!audit || typeof audit.id !== "string" || !isUuid(audit.id)) {
        throw new TypeError("A lifecycle transition needs an audit row id.");
      }
      if (receipt && (!isUuid(receipt.outboxId) || typeof receipt.eventKey !== "string" || !receipt.eventKey.length)) {
        throw new TypeError("A lifecycle receipt needs an outbox id and an event key.");
      }
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const accounts = await tx.unsafe(
          "SELECT user_id, email, password_hash, status FROM auth_accounts WHERE user_id = $1 FOR UPDATE",
          [userId],
        );
        const account = accounts[0];
        if (!account) return { updated: false, revokedSessions: 0, auditId: null };
        const deactivated = status === "deactivated";
        // A move that does not change the status is **not** a move: it writes
        // no audit row, queues no receipt and leaves the account alone.
        // Without that rule a second deactivation would produce a second
        // letter about one event, and the audit would count button presses
        // instead of recording what happened.
        if (account.status === (deactivated ? "deactivated" : "active")) {
          return { updated: false, revokedSessions: 0, auditId: null };
        }
        // A restore proves the credential outside the transaction; the proof
        // is compared again here, under the account lock, so a restore that
        // began before somebody else moved the account cannot land after it.
        // The verified hash is compared in memory and never becomes a
        // parameter.
        if (proof && (account.email !== proof.email || account.password_hash !== proof.passwordHash)) {
          return { updated: false, revokedSessions: 0, auditId: null };
        }
        const rows = await tx.unsafe(
          "UPDATE auth_accounts SET status = $1, deactivated_at = $2 WHERE user_id = $3 RETURNING *",
          [deactivated ? "deactivated" : "active",
            deactivated ? (deactivatedAt ?? new Date().toISOString()) : null,
            userId],
        );
        let revokedSessions = 0;
        if (deactivated) {
          const sessions = await tx.unsafe(
            "SELECT id FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at FOR UPDATE",
            [userId],
          );
          for (const session of sessions) {
            await revokeLockedSession(tx, session.id);
            await captureSessionSnapshot(tx, transactionId, session.id);
          }
          revokedSessions = sessions.length;
        }
        if (session) {
          // A restore creates its session in the same transaction as the
          // status change, so "active but signed out" is not a state the
          // database can be left in (ADR 0071 §3).
          await insertSession(tx, session);
          await captureSessionSnapshot(tx, transactionId, session.sessionId);
        }
        // The audit row and the receipt event commit with the move. There is
        // no window in which the account is switched off and nothing says so.
        await tx.unsafe(
          "INSERT INTO account_lifecycle_audit (id, subject_id, actor_id, action, occurred_at, receipt_status, receipt_outbox_id) " +
          "VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [audit.id, userId, audit.actorId, audit.action, audit.occurredAt,
            receipt ? "pending" : "skipped", receipt ? receipt.outboxId : null],
        );
        const auditRows = await tx.unsafe("SELECT * FROM account_lifecycle_audit WHERE id = $1", [audit.id]);
        const changes: CapturedChange[] = [
          { entityType: "auth_accounts", entityId: userId, operation: "upsert", payload: rows[0] },
          // ADR 0071: the audit row travels with the cutover. It is the record
          // of what happened to the account, and a cutover that dropped it
          // would leave an operator with no answer about a deactivation.
          { entityType: "account_lifecycle_audit", entityId: audit.id, operation: "upsert", payload: auditRows[0] },
        ];
        if (receipt) {
          await tx.unsafe(
            "INSERT INTO outbox_events (id, event_key, event_type, aggregate_id, payload) VALUES ($1, $2, $3, $4, $5::jsonb)",
            [receipt.outboxId, receipt.eventKey, ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE, userId, receipt.payload],
          );
          const outbox = await tx.unsafe("SELECT * FROM outbox_events WHERE id = $1", [receipt.outboxId]);
          changes.push({ entityType: "outbox_events", entityId: receipt.outboxId, operation: "upsert", payload: outbox[0] });
        }
        await captureChanges(tx, transactionId, changes);
        return { updated: true, revokedSessions, auditId: audit.id };
      });
    },
    /**
     * The lifecycle audit, newest first.
     *
     * `subjectId` narrows the answer to one account; without it the answer is
     * the whole timeline.
     */
    async listAccountLifecycleAudit({ limit, offset, subjectId }) {
      const rows = subjectId
        ? await sql.unsafe(
          "SELECT * FROM account_lifecycle_audit WHERE subject_id = $1 ORDER BY occurred_at DESC, id DESC LIMIT $2 OFFSET $3",
          [subjectId, limit, offset],
        )
        : await sql.unsafe(
          "SELECT * FROM account_lifecycle_audit ORDER BY occurred_at DESC, id DESC LIMIT $1 OFFSET $2",
          [limit, offset],
        );
      return rows.map(mapLifecycleAudit);
    },
    /**
     * The receipt state of one audit row.
     *
     * The worker reads this before SMTP, so a redelivery of a letter that
     * already arrived does not put a second one in the mailbox.
     */
    async findAccountLifecycleReceipt({ auditId }) {
      if (typeof auditId !== "string" || !auditId.length) return null;
      const rows = await sql.unsafe(
        "SELECT id, receipt_status, receipt_sent_at, receipt_attempts FROM account_lifecycle_audit WHERE id = $1",
        [auditId],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        auditId: String(row.id),
        status: row.receipt_status === "sent" ? "sent" :
          row.receipt_status === "failed" ? "failed" :
            row.receipt_status === "skipped" ? "skipped" : "pending",
        sentAt: isoDateOrNull(row.receipt_sent_at),
        attempts: Number(row.receipt_attempts ?? 0),
      };
    },
    /**
     * Record what happened to a receipt.
     *
     * `sent` is terminal: a redelivery that arrives after the letter was
     * already delivered may count another attempt, but it must not report the
     * receipt as failed — the inbox has the letter in it.
     */
    async markAccountLifecycleReceipt({ auditId, status, sentAt }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          "UPDATE account_lifecycle_audit SET " +
          "receipt_status = CASE WHEN receipt_status = 'sent' THEN 'sent' ELSE $2 END, " +
          "receipt_sent_at = CASE WHEN receipt_status = 'sent' THEN receipt_sent_at ELSE COALESCE($3, receipt_sent_at) END, " +
          "receipt_attempts = receipt_attempts + 1 " +
          "WHERE id = $1 RETURNING *",
          [auditId, status, sentAt ?? null],
        );
        if (rows.length === 0) return false;
        // The receipt state is part of the audit row, so it travels with it.
        await captureChanges(tx, transactionId, [
          { entityType: "account_lifecycle_audit", entityId: auditId, operation: "upsert", payload: rows[0] },
        ]);
        return true;
      });
    },
    /** The retention sweep. A year of history, then the rows go. */
    async purgeExpiredAccountLifecycleAudit({ now }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const at = Date.parse(now);
        const day = 24 * 60 * 60 * 1000;
        // The cutoff is the same ISO text the rows hold, so both providers
        // compare the same way: a fixed-width UTC timestamp sorts the same
        // lexicographically as it does chronologically.
        const cutoff = new Date(at - ACCOUNT_LIFECYCLE_AUDIT_RETENTION_DAYS * day).toISOString();
        const rows = await tx.unsafe(
          "DELETE FROM account_lifecycle_audit WHERE occurred_at < $1 RETURNING id",
          [cutoff],
        );
        // A row that left this database also leaves the target's: the sweep
        // is the retention clock, and the clock has to run on both sides.
        if (rows.length > 0) {
          await captureChanges(tx, transactionId, rows.map((row) => ({
            entityType: "account_lifecycle_audit", entityId: String(row.id), operation: "delete" as const, payload: null,
          })));
        }
        return { auditEntries: rows.length };
      });
    },
    async createIdentitySession(session, proof) {
      if (!proof || typeof proof.email !== "string" || typeof proof.passwordHash !== "string") return false;
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        // Match password replacement's account → session lock order. The row
        // lock protects the check until both the session and its capture commit.
        // Compare in memory so the verified hash is never a SQL parameter.
        const accounts = await tx.unsafe("SELECT email, password_hash, status FROM auth_accounts WHERE user_id = $1 FOR UPDATE", [session.userId]);
        const account = accounts[0];
        if (!account || account.email !== proof.email || account.password_hash !== proof.passwordHash) return false;
        // A deactivated account does not get new sessions (ADR 0070 §7). The
        // check is here, under the same lock as the insert, so a session cannot
        // be created for an account that is being deactivated right now.
        if (account.status === "deactivated") return false;
        await insertSession(tx, session);
        await captureSessionSnapshot(tx, transactionId, session.sessionId);
        return true;
      });
    },
    async findIdentityRefreshSession({ refreshHash }) {
      if (typeof refreshHash !== "string" || !/^[0-9a-f]{64}$/.test(refreshHash)) return null;
      const rows = await sql.unsafe(`SELECT s.id FROM auth_refresh_tokens t JOIN auth_sessions s ON s.id = t.session_id
        WHERE t.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()`, [refreshHash]);
      return rows[0] ? { sessionId: rows[0].id } : null;
    },
    async rotateIdentityRefresh({ refreshHash, nextRefreshHash, accessTokenId, issuedAt, accessExpiresAt }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const token = await tx.unsafe("SELECT session_id FROM auth_refresh_tokens WHERE token_hash = $1", [refreshHash]);
        if (!token[0]) return { status: "invalid" };
        const rows = await tx.unsafe(
          "SELECT id, user_id, expires_at, revoked_at FROM auth_sessions WHERE id = $1 FOR UPDATE",
          [token[0].session_id],
        );
        const session = rows[0];
        if (!session || session.revoked_at) return { status: "invalid" };
        // Evaluate the clock *after* acquiring the lock. A projection in the
        // locking SELECT can be evaluated before a long wait on another tx.
        const [clock] = await tx.unsafe("SELECT clock_timestamp() AS current_time");
        const expires = new Date(session.expires_at).getTime();
        if (expires <= new Date(clock.current_time).getTime() || expires <= new Date(issuedAt).getTime()) {
          return { status: "invalid" };
        }
        // Re-read after locking: another request may have consumed this token
        // while this transaction was waiting for the session row.
        const current = await tx.unsafe("SELECT used_at FROM auth_refresh_tokens WHERE token_hash = $1 AND session_id = $2", [refreshHash, session.id]);
        if (!current[0]) return { status: "invalid" };
        if (current[0].used_at) {
          await revokeLockedSession(tx, session.id);
          await captureSessionSnapshot(tx, transactionId, session.id);
          return { status: "reused" };
        }
        const cappedExpiry = new Date(Math.min(expires, new Date(accessExpiresAt).getTime()));
        // NumericDate is whole seconds: do not consume a refresh token if the
        // resulting JWT would already be expired or have exp equal to iat.
        const expirySeconds = Math.floor(cappedExpiry.getTime() / 1000);
        if (expirySeconds <= Math.max(Math.floor(new Date(issuedAt).getTime() / 1000), Math.floor(new Date(clock.current_time).getTime() / 1000))) {
          return { status: "invalid" };
        }
        await tx.unsafe("UPDATE auth_refresh_tokens SET used_at = clock_timestamp() WHERE token_hash = $1", [refreshHash]);
        await tx.unsafe("INSERT INTO auth_refresh_tokens (token_hash, session_id) VALUES ($1, $2)", [nextRefreshHash, session.id]);
        await tx.unsafe("INSERT INTO auth_access_tokens (token_id, session_id, expires_at) VALUES ($1, $2, $3)", [accessTokenId, session.id, cappedExpiry]);
        const [usedToken, nextToken, accessRows] = await Promise.all([
          tx.unsafe("SELECT * FROM auth_refresh_tokens WHERE token_hash = $1", [refreshHash]),
          tx.unsafe("SELECT * FROM auth_refresh_tokens WHERE token_hash = $1", [nextRefreshHash]),
          tx.unsafe("SELECT * FROM auth_access_tokens WHERE token_id = $1", [accessTokenId]),
        ]);
        await captureChanges(tx, transactionId, [
          { entityType: "auth_refresh_tokens", entityId: refreshHash, operation: "upsert", payload: usedToken[0] },
          { entityType: "auth_refresh_tokens", entityId: nextRefreshHash, operation: "upsert", payload: nextToken[0] },
          { entityType: "auth_access_tokens", entityId: accessTokenId, operation: "upsert", payload: accessRows[0] },
        ]);
        return { status: "rotated", userId: session.user_id, sessionId: session.id, accessExpiresAt: cappedExpiry.toISOString(), refreshExpiresAt: new Date(session.expires_at).toISOString() };
      });
    },
    async revokeIdentityRefresh({ refreshHash }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const token = await tx.unsafe("SELECT session_id FROM auth_refresh_tokens WHERE token_hash = $1", [refreshHash]);
        if (!token[0]) return true;
        const session = await tx.unsafe("SELECT id FROM auth_sessions WHERE id = $1 FOR UPDATE", [token[0].session_id]);
        if (session[0]) {
          await revokeLockedSession(tx, session[0].id);
          await captureSessionSnapshot(tx, transactionId, session[0].id);
        }
        return true;
      });
    },
    async revokeSession({ sessionId, expiresAt }) {
      if (typeof sessionId !== "string" || sessionId.trim().length === 0 || sessionId !== sessionId.trim()) {
        throw new TypeError("sessionId must be a non-empty, trimmed string.");
      }
      const expiration = new Date(expiresAt);
      if (!Number.isFinite(expiration.getTime())) throw new TypeError("expiresAt must be a valid date.");
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const access = await tx.unsafe("SELECT session_id FROM auth_access_tokens WHERE token_id = $1", [sessionId]);
        if (access[0]) {
          const session = await tx.unsafe("SELECT id FROM auth_sessions WHERE id = $1 FOR UPDATE", [access[0].session_id]);
          if (session[0]) await revokeLockedSession(tx, session[0].id);
        }
        // Also preserve existing behavior for independently issued JWTs.
        await tx.unsafe(
          "INSERT INTO revoked_sessions (session_id, expires_at) VALUES ($1, $2) ON CONFLICT (session_id) DO UPDATE SET expires_at = GREATEST(revoked_sessions.expires_at, EXCLUDED.expires_at), revoked_at = clock_timestamp()",
          [sessionId, expiration],
        );
        if (access[0]) await captureSessionSnapshot(tx, transactionId, access[0].session_id);
        const revoked = await tx.unsafe("SELECT * FROM revoked_sessions WHERE session_id = $1", [sessionId]);
        await captureChanges(tx, transactionId, [
          { entityType: "revoked_sessions", entityId: sessionId, operation: "upsert", payload: revoked[0] },
        ]);
        return true;
      });
    },
    async issueIdentityToken({ userId, purpose, email, tokenHash, expiresAt, mailDelivery }) {
      if (typeof tokenHash !== "string" || !/^[a-f0-9]{64}$/.test(tokenHash)) throw new TypeError("tokenHash must be a 64-character hex digest.");
      if (purpose !== "password_reset" && purpose !== "email_verification") throw new TypeError("purpose must be a supported identity token purpose.");
      if (mailDelivery !== undefined && mailDelivery !== null &&
          (!isUuid(mailDelivery.outboxId) || typeof mailDelivery.encryptedLink !== "string" || mailDelivery.encryptedLink.length < 1 || mailDelivery.encryptedLink.length > 8192)) {
        throw new TypeError("mailDelivery must contain a UUID and bounded encrypted link.");
      }
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        // Serialize issuance even when the purpose currently has no rows: two
        // concurrent DELETEs of an empty set otherwise both insert live tokens.
        const accounts = await tx.unsafe("SELECT email FROM auth_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
        if (!accounts[0] || accounts[0].email !== email) return false;
        const replaced = await tx.unsafe("DELETE FROM auth_identity_tokens WHERE user_id = $1 AND purpose = $2 RETURNING token_hash", [userId, purpose]);
        await tx.unsafe(
          "INSERT INTO auth_identity_tokens (token_hash, user_id, purpose, email, expires_at) VALUES ($1, $2, $3, $4, $5)",
          [tokenHash, userId, purpose, email, new Date(expiresAt).toISOString()],
        );
        const rows = await tx.unsafe("SELECT * FROM auth_identity_tokens WHERE token_hash = $1", [tokenHash]);
        const changes: CapturedChange[] = [
          ...replaced.sort((a, b) => String(a.token_hash).localeCompare(String(b.token_hash))).map((row) => ({ entityType: "auth_identity_tokens", entityId: row.token_hash, operation: "delete" as const, payload: null })),
          { entityType: "auth_identity_tokens", entityId: tokenHash, operation: "upsert", payload: rows[0] },
        ];
        if (mailDelivery) {
          const payload = { purpose, tokenHash, encryptedLink: mailDelivery.encryptedLink };
          await tx.unsafe(
            "INSERT INTO outbox_events (id,event_key,event_type,aggregate_id,payload) VALUES ($1,$2,$3,$4,$5::jsonb)",
            [mailDelivery.outboxId, identityMailEventKey(purpose, tokenHash), IDENTITY_MAIL_EVENT_TYPE, userId, payload],
          );
          const outbox = await tx.unsafe("SELECT * FROM outbox_events WHERE id = $1", [mailDelivery.outboxId]);
          changes.push({ entityType: "outbox_events", entityId: mailDelivery.outboxId, operation: "upsert", payload: outbox[0] });
        }
        await captureChanges(tx, transactionId, changes);
        return true;
      });
    },
    async findIdentityMailDelivery({ tokenHash, purpose }) {
      if (typeof tokenHash !== "string" || !/^[a-f0-9]{64}$/.test(tokenHash) ||
          (purpose !== "password_reset" && purpose !== "email_verification")) return null;
      const rows = await sql.unsafe(`SELECT t.user_id, t.email FROM auth_identity_tokens t
        JOIN auth_accounts a ON a.user_id = t.user_id
        WHERE t.token_hash = $1 AND t.purpose = $2 AND t.email = a.email
          AND t.consumed_at IS NULL AND t.expires_at > clock_timestamp()
          AND (t.purpose <> 'email_verification' OR a.email_verified_at IS NULL)`, [tokenHash, purpose]);
      return rows[0] ? { userId: rows[0].user_id, email: rows[0].email } : null;
    },
    async consumeIdentityToken({ tokenHash, purpose }) {
      // Single use, decided by the UPDATE: two redemptions racing on one link
      // must not both win, and the row lock is what makes that true here.
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          "UPDATE auth_identity_tokens SET consumed_at = clock_timestamp() " +
          "WHERE token_hash = $1 AND purpose = $2 AND consumed_at IS NULL AND expires_at > clock_timestamp() " +
          "RETURNING user_id, email",
          [tokenHash, purpose],
        );
        if (!rows[0]) return null;
        const updated = await tx.unsafe("SELECT * FROM auth_identity_tokens WHERE token_hash = $1", [tokenHash]);
        await captureChanges(tx, transactionId, [
          { entityType: "auth_identity_tokens", entityId: tokenHash, operation: "upsert", payload: updated[0] },
        ]);
        return { userId: rows[0].user_id, email: rows[0].email };
      });
    },
    /**
     * Replace a password and end the sessions that did not ask for it, in one
     * transaction.
     *
     * A password reset has to answer "what about the device that stole it" —
     * without this, the thief stays signed in for the rest of the refresh
     * lifetime. A password *change* made from inside a session spares that one
     * (`exceptSessionId`): it is the device that proved it knew the old
     * password, and it must not be signed out by the very request it made.
     *
     * The sessions go first, so a failure leaves the old credential in place
     * with the other devices already out — an inconvenience. The reverse order
     * would leave a new credential behind with the old sessions still live,
     * which is the one state a password change exists to prevent.
     */
    async replaceIdentityPassword({ userId, passwordHash, exceptSessionId = null, consumedTokenHash, proof }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        if (proof) {
          // The signed-in change verified these facts before the KDF ran. Hold
          // the account row and compare them here, so a reset that committed
          // meanwhile cannot be overwritten by the older request.
          const accounts = await tx.unsafe("SELECT email, password_hash FROM auth_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
          const account = accounts[0];
          if (!account || account.email !== proof.email || account.password_hash !== proof.passwordHash) {
            return { updated: false, revokedSessions: 0 };
          }
        } else if (consumedTokenHash !== undefined) {
          if (!(await hasConsumedTokenProof(tx, userId, consumedTokenHash, "password_reset"))) return { updated: false, revokedSessions: 0 };
        } else {
          // Keep account → session lock order consistent with recovery, and
          // prevent a new session being inserted halfway through revocation.
          const accounts = await tx.unsafe("SELECT user_id FROM auth_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
          if (!accounts[0]) return { updated: false, revokedSessions: 0 };
        }
        const rows = await tx.unsafe(
          "SELECT id FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at FOR UPDATE",
          [userId],
        );
        const sessionRows = rows.filter((row) => row.id !== exceptSessionId);
        for (const row of sessionRows) {
          await revokeLockedSession(tx, row.id);
          await captureSessionSnapshot(tx, transactionId, row.id);
        }
        const updated = await tx.unsafe("UPDATE auth_accounts SET password_hash = $1 WHERE user_id = $2 RETURNING *", [passwordHash, userId]);
        if (updated[0]) {
          await captureChanges(tx, transactionId, [
            { entityType: "auth_accounts", entityId: userId, operation: "upsert", payload: updated[0] },
          ]);
        }
        return { updated: Boolean(updated[0]), revokedSessions: sessionRows.length };
      });
    },
    /**
     * The devices this account is signed in on, newest first.
     *
     * Only sessions that are still live: a revoked one cannot be used and an
     * expired one is not a device, so neither belongs in a list somebody is
     * asked to choose from. `lastUsedAt` is the last time the session refreshed
     * — the closest thing to "in use" that a store holding no device
     * fingerprints can honestly claim — and is null until the first refresh.
     */
    async listIdentitySessions({ userId, limit }) {
      const rows = await sql.unsafe(
        `SELECT s.id AS session_id, s.created_at, s.expires_at,
                (SELECT MAX(t.used_at) FROM auth_refresh_tokens t WHERE t.session_id = s.id) AS last_used_at
           FROM auth_sessions s
          WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          -- The subquery is repeated rather than aliased: PostgreSQL resolves a
          -- bare alias in ORDER BY but not one wrapped in an expression, and
          -- both providers have to answer the same question.
          ORDER BY COALESCE((SELECT MAX(t.used_at) FROM auth_refresh_tokens t WHERE t.session_id = s.id), s.created_at) DESC
          LIMIT $2`,
        [userId, Math.max(1, Math.min(limit, 200))],
      );
      return rows.map((row) => ({
        sessionId: row.session_id,
        createdAt: new Date(row.created_at).toISOString(),
        lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
        expiresAt: new Date(row.expires_at).toISOString(),
      }));
    },
    /**
     * End one device.
     *
     * Scoped to the account that asks: a session id belonging to somebody else
     * answers `false` rather than being ended, so guessing ids reveals nothing
     * and harms nobody. `false` also covers "already ended" and "expired" —
     * from the owner's point of view the device is gone either way.
     */
    async revokeIdentitySession({ userId, sessionId }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          "SELECT id FROM auth_sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now() FOR UPDATE",
          [sessionId, userId],
        );
        if (!rows[0]) return false;
        await revokeLockedSession(tx, rows[0].id);
        await captureSessionSnapshot(tx, transactionId, rows[0].id);
        return true;
      });
    },
    /** End every other device of this account, and say how many that was. */
    async revokeIdentitySessions({ userId, exceptSessionId = null }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          "SELECT id FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at FOR UPDATE",
          [userId],
        );
        const sessionRows = rows.filter((row) => row.id !== exceptSessionId);
        for (const row of sessionRows) {
          await revokeLockedSession(tx, row.id);
          await captureSessionSnapshot(tx, transactionId, row.id);
        }
        return sessionRows.length;
      });
    },
    async markIdentityEmailVerified({ userId, verifiedAt, consumedTokenHash }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        if (consumedTokenHash !== undefined && !(await hasConsumedTokenProof(tx, userId, consumedTokenHash, "email_verification"))) return false;
        const rows = await tx.unsafe(
          "UPDATE auth_accounts SET email_verified_at = COALESCE(email_verified_at, $1) WHERE user_id = $2 RETURNING *",
          [new Date(verifiedAt).toISOString(), userId],
        );
        if (!rows[0]) return false;
        await captureChanges(tx, transactionId, [
          { entityType: "auth_accounts", entityId: userId, operation: "upsert", payload: rows[0] },
        ]);
        return true;
      });
    },
    async findIdentityAccountByUserId({ userId }) {
      const rows = await sql.unsafe("SELECT user_id, email, email_verified_at, status FROM auth_accounts WHERE user_id = $1", [userId]);
      return rows[0]
        ? {
          userId: rows[0].user_id,
          email: rows[0].email,
          emailVerifiedAt: rows[0].email_verified_at ? new Date(rows[0].email_verified_at).toISOString() : null,
          status: (rows[0].status === "deactivated" ? "deactivated" : "active") as IdentityAccountStatus,
        }
        : null;
    },
    /**
     * Move an account to another address, and drop the proof of the old one.
     *
     * The `NOT EXISTS` guard and the unique index are the two halves of the
     * same guarantee: the guard rejects the ordinary case in one statement,
     * and the index settles the race the guard cannot see — two callers asking
     * for one address get one winner and one `false`, decided by the database
     * rather than by a check-then-write that a concurrent insert can slip
     * through. `false` means "that address belongs to somebody else": the
     * caller has already established that this account exists.
     */
    async setIdentityEmail({ userId, email, proof }) {
      try {
        return await sql.begin(async (tx) => {
          const transactionId = createMigrationTransactionId();
          if (proof) {
            // Lock the account before comparing: the check and the write have
            // to be one decision, or a reset landing between them is missed.
            const accounts = await tx.unsafe("SELECT email, password_hash FROM auth_accounts WHERE user_id = $1 FOR UPDATE", [userId]);
            const account = accounts[0];
            if (!account || account.email !== proof.email || account.password_hash !== proof.passwordHash) return false;
          }
          const rows = await tx.unsafe(
            `UPDATE auth_accounts SET email = $1, email_verified_at = NULL
             WHERE user_id = $2
               AND NOT EXISTS (SELECT 1 FROM auth_accounts a WHERE a.email = $1 AND a.user_id <> $2)
             RETURNING *`,
            [email, userId],
          );
          if (!rows[0]) return false;
          const invalidated = await tx.unsafe("DELETE FROM auth_identity_tokens WHERE user_id = $1 RETURNING token_hash", [userId]);
          await captureChanges(tx, transactionId, [
            ...invalidated.sort((a, b) => String(a.token_hash).localeCompare(String(b.token_hash))).map((row) => ({ entityType: "auth_identity_tokens", entityId: row.token_hash, operation: "delete" as const, payload: null })),
            { entityType: "auth_accounts", entityId: userId, operation: "upsert", payload: rows[0] },
          ]);
          return true;
        });
      } catch (error: unknown) {
        // Unique violation: the concurrent case the guard cannot see. The
        // transaction is already aborted, so this only decides what the caller
        // is told — the same answer the non-racing path gives.
        if ((error as { code?: unknown })?.code === "23505") return false;
        throw error;
      }
    },
    /**
     * The password hash of one account, on its own.
     *
     * A separate accessor from `findIdentityAccountByUserId` on purpose: the
     * account record is what the application shows the owner, and the
     * credential is what it verifies against. Keeping them apart means a
     * future caller that forwards "the account" to a response cannot forward
     * the hash with it.
     */
    async findIdentityCredentials({ userId }) {
      const rows = await sql.unsafe("SELECT user_id, password_hash FROM auth_accounts WHERE user_id = $1", [userId]);
      return rows[0] ? { userId: rows[0].user_id, passwordHash: rows[0].password_hash } : null;
    },
    async pruneExpiredIdentityState() {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const sessionRows = await tx.unsafe(`SELECT s.id FROM auth_sessions s
          WHERE s.expires_at < clock_timestamp() - interval '24 hours'
            AND NOT EXISTS (SELECT 1 FROM auth_access_tokens a WHERE a.session_id = s.id AND a.expires_at > clock_timestamp())
          ORDER BY s.expires_at LIMIT 100 FOR UPDATE OF s SKIP LOCKED`);
        const sessionIds = sessionRows.map((row) => row.id);
        const [accessTokens, refreshTokens] = sessionIds.length ? await Promise.all([
          tx.unsafe("SELECT * FROM auth_access_tokens WHERE session_id = ANY($1::text[])", [sessionIds]),
          tx.unsafe("SELECT * FROM auth_refresh_tokens WHERE session_id = ANY($1::text[])", [sessionIds]),
        ]) : [[], []];
        const sessions = sessionIds.length ? await tx.unsafe("DELETE FROM auth_sessions WHERE id = ANY($1::text[]) RETURNING id", [sessionIds]) : [];
        const limits = await tx.unsafe(`WITH expired AS (
          SELECT key FROM auth_rate_limits WHERE reset_at < clock_timestamp()
          ORDER BY reset_at LIMIT 512 FOR UPDATE SKIP LOCKED
        ) DELETE FROM auth_rate_limits WHERE key IN (SELECT key FROM expired)
          AND reset_at < clock_timestamp() RETURNING key`);
        // Expired revocations are no longer consulted by isSessionRevoked.
        // Keep cleanup bounded and skip rows another maintenance transaction holds.
        const revokedSessions = await tx.unsafe(`WITH expired AS (
          SELECT session_id FROM revoked_sessions WHERE expires_at <= clock_timestamp()
          ORDER BY expires_at LIMIT 512 FOR UPDATE SKIP LOCKED
        ) DELETE FROM revoked_sessions WHERE session_id IN (SELECT session_id FROM expired)
          AND expires_at <= clock_timestamp() RETURNING session_id`);
        const tokens = await tx.unsafe(`WITH expired AS (
          SELECT token_hash FROM auth_identity_tokens WHERE expires_at <= clock_timestamp()
          ORDER BY expires_at LIMIT 512 FOR UPDATE SKIP LOCKED
        ) DELETE FROM auth_identity_tokens WHERE token_hash IN (SELECT token_hash FROM expired)
          AND expires_at <= clock_timestamp() RETURNING token_hash`);
        const changes: CapturedChange[] = [
          ...sessions.map((row) => ({ entityType: "auth_sessions", entityId: row.id, operation: "delete" as const, payload: null })),
          ...accessTokens.map((row) => ({ entityType: "auth_access_tokens", entityId: row.token_id, operation: "delete" as const, payload: null })),
          ...refreshTokens.map((row) => ({ entityType: "auth_refresh_tokens", entityId: row.token_hash, operation: "delete" as const, payload: null })),
          ...limits.map((row) => ({ entityType: "auth_rate_limits", entityId: row.key, operation: "delete" as const, payload: null })),
          ...revokedSessions.map((row) => ({ entityType: "revoked_sessions", entityId: row.session_id, operation: "delete" as const, payload: null })),
          ...tokens.map((row) => ({ entityType: "auth_identity_tokens", entityId: row.token_hash, operation: "delete" as const, payload: null })),
        ];
        await captureChanges(tx, transactionId, changes);
        return { sessions: sessions.length, rateLimits: limits.length, revokedSessions: revokedSessions.length, identityTokens: tokens.length };
      });
    },
    async consumeRateLimit({ key, limit, windowSeconds }) {
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          `INSERT INTO auth_rate_limits (key, attempts, reset_at)
           VALUES ($1, 1, statement_timestamp() + ($2 * interval '1 second'))
           ON CONFLICT (key) DO UPDATE SET
             attempts = CASE WHEN auth_rate_limits.reset_at <= statement_timestamp() THEN 1
                             WHEN auth_rate_limits.attempts >= $3 THEN $3 ELSE auth_rate_limits.attempts + 1 END,
             reset_at = CASE WHEN auth_rate_limits.reset_at <= statement_timestamp() THEN statement_timestamp() + ($2 * interval '1 second') ELSE auth_rate_limits.reset_at END
           RETURNING *`,
          [key, windowSeconds, limit + 1],
        );
        await captureChanges(tx, transactionId, [
          { entityType: "auth_rate_limits", entityId: key, operation: "upsert", payload: rows[0] },
        ]);
        return { allowed: Number(rows[0].attempts) <= limit, resetAt: new Date(rows[0].reset_at).toISOString() };
      });
    },
  }) satisfies Pick<TypedPersistenceAdapterContract, "createIdentityAccount" | "findIdentityAccount" | "setIdentityAccountStatus" | "listAccountLifecycleAudit" | "findAccountLifecycleReceipt" | "markAccountLifecycleReceipt" | "purgeExpiredAccountLifecycleAudit" | "createIdentitySession" | "findIdentityRefreshSession" | "rotateIdentityRefresh" | "revokeIdentityRefresh" | "revokeSession" | "issueIdentityToken" | "findIdentityMailDelivery" | "consumeIdentityToken" | "replaceIdentityPassword" | "listIdentitySessions" | "revokeIdentitySession" | "revokeIdentitySessions" | "markIdentityEmailVerified" | "findIdentityAccountByUserId" | "setIdentityEmail" | "findIdentityCredentials" | "pruneExpiredIdentityState" | "consumeRateLimit">;
}
