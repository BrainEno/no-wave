/**
 * The account lifecycle contract of ADR 0071, run against every provider.
 *
 * The behaviours here are the ones an operator is judged by, and each of them
 * is a promise about what the database records rather than about a column:
 *
 * - a deactivation is one fact: one audit row, every session ended, one
 *   receipt event queued in the same transaction (§3);
 * - a second deactivation is not a second fact: no transition, no row, no
 *   letter (§3);
 * - a restore is one fact too: the status change, the new session and the
 *   audit row commit together (§3);
 * - the receipt state is monotonic: a delivered letter stays delivered
 *   (§4);
 * - the audit keeps a year and then goes, on a clock of its own (§1);
 * - the audit row carries no address, so it is a record of what happened and
 *   not a directory of who exists (§1).
 *
 * The suite runs against SQLite and PostgreSQL through the shared fixtures, so
 * a behaviour that only one engine implements fails here rather than in
 * production. The PostgreSQL half is skipped when no `TEST_DATABASE_URL` is
 * set, which is why the *schema* has its own parity gate
 * (`account-lifecycle-schema-parity.test.ts`): a skipped half says nothing
 * about the schema.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE,
  accountLifecycleEventKey,
} from "../application/account-lifecycle.ts";
import { registerForEngines, registerPostgresStore } from "./test-support/persistence-adapter-contract-fixtures.ts";

registerPostgresStore();

const DAY_MS = 24 * 60 * 60 * 1000;

function registerAccountLifecycleContracts(adapterName: string, fixture: () => Promise<unknown>, options = {}) {
  /** An account with one live session, and the ids the test writes under. */
  async function account(runtime: any, suffix: string, label: string) {
    const userId = `lifecycle-${label}-${suffix}`;
    const email = `lifecycle-${label}-${suffix}@example.test`;
    const passwordHash = `hash-${suffix}`;
    await runtime.store.createIdentityAccount({
      userId,
      email,
      passwordHash,
      session: {
        sessionId: randomUUID(), userId, accessTokenId: randomUUID(),
        refreshHash: (suffix.replace(/-/g, "") + "b").padEnd(64, "b"),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        accessExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    });
    return { userId, email, passwordHash };
  }

  test(`${adapterName}: a deactivation writes one audit row, ends the sessions and queues one receipt`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId } = await account(runtime, suffix, "deactivated");
      const auditId = randomUUID();
      const outboxId = randomUUID();
      const occurredAt = new Date().toISOString();
      const switched = await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt: occurredAt,
        audit: { id: auditId, actorId: userId, action: "deactivated", occurredAt },
        receipt: {
          outboxId,
          eventKey: accountLifecycleEventKey(auditId),
          payload: { purpose: "account_deactivated", auditId, subjectId: userId, occurredAt },
        },
      });

      assert.equal(switched.updated, true);
      assert.equal(switched.auditId, auditId);
      assert.equal(switched.revokedSessions, 1, "the account's own session ends with it");

      const rows = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: userId });
      assert.equal(rows.length, 1);
      const row = rows[0];
      assert.equal(row?.id, auditId);
      assert.equal(row?.subjectId, userId);
      assert.equal(row?.actorId, userId);
      assert.equal(row?.action, "deactivated");
      assert.equal(row?.receiptStatus, "pending");
      assert.equal(row?.receiptOutboxId, outboxId);
      assert.equal(row?.receiptSentAt, null);
      assert.equal(row?.receiptAttempts, 0);

      // The receipt is an event of its own, and its payload is closed: four
      // fields, three of them ids or a timestamp. No address, no link, no
      // token — a receipt has no credential to carry (ADR 0071 §2).
      const event = await runtime.outboxEvent(outboxId);
      assert.equal(event?.event_type, ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE);
      assert.equal(event?.event_key, accountLifecycleEventKey(auditId));
      assert.equal(event?.aggregate_id, userId);
      assert.deepEqual(Object.keys(event?.payload as Record<string, unknown>).sort(), [
        "auditId", "occurredAt", "purpose", "subjectId",
      ]);
      assert.deepEqual(event?.payload, { purpose: "account_deactivated", auditId, subjectId: userId, occurredAt });
      assert.equal(JSON.stringify(event?.payload).includes("@example.test"), false, "the payload carries no address");
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: the audit row carries no address, and the sessions are gone`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId } = await account(runtime, suffix, "sessions");
      const auditId = randomUUID();
      const occurredAt = new Date().toISOString();
      await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt: occurredAt,
        audit: { id: auditId, actorId: userId, action: "deactivated", occurredAt },
        receipt: null,
      });

      const rows = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: userId });
      assert.equal(rows.length, 1);
      assert.equal(JSON.stringify(rows[0]).includes("@example.test"), false, "the audit row carries no address");
      // No receipt was due, so the row says so instead of waiting forever.
      assert.equal(rows[0]?.receiptStatus, "skipped");
      assert.equal(rows[0]?.receiptOutboxId, null);

      const sessions = await runtime.store.listIdentitySessions({ userId, limit: 10 });
      assert.equal(sessions.length, 0, "a deactivated account holds no live session");
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a second deactivation is not a transition`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId } = await account(runtime, suffix, "twice");
      const first = randomUUID();
      const occurredAt = new Date().toISOString();
      await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt: occurredAt,
        audit: { id: first, actorId: userId, action: "deactivated", occurredAt },
        receipt: null,
      });

      // The account is already off. Nothing happened, so there is nothing to
      // record: an audit that counts button presses is not an audit.
      const second = await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt: new Date().toISOString(),
        audit: { id: randomUUID(), actorId: userId, action: "deactivated", occurredAt: new Date().toISOString() },
        receipt: null,
      });
      assert.equal(second.updated, false);
      assert.equal(second.auditId, null);

      const rows = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: userId });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.id, first);
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a restore is one transaction: active, signed in and audited`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId, email, passwordHash } = await account(runtime, suffix, "restored");
      const deactivationId = randomUUID();
      // The two moments are a second apart on purpose: the audit is read
      // newest-first, and a clock with millisecond resolution would let two
      // transitions that happen inside the same millisecond tie — and then the
      // order would be decided by the id, which is a coin toss.
      const deactivatedAt = new Date(Date.now() - 1000).toISOString();
      await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt,
        audit: { id: deactivationId, actorId: userId, action: "deactivated", occurredAt: deactivatedAt },
        receipt: null,
      });

      const restoreId = randomUUID();
      const restoredAt = new Date().toISOString();
      const restored = await runtime.store.setIdentityAccountStatus({
        userId, status: "active", deactivatedAt: null,
        proof: { email, passwordHash },
        session: {
          sessionId: randomUUID(), userId, accessTokenId: randomUUID(),
          refreshHash: (suffix.replace(/-/g, "") + "c").padEnd(64, "c"),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          accessExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        },
        audit: { id: restoreId, actorId: userId, action: "reactivated", occurredAt: restoredAt },
        receipt: null,
      });
      assert.equal(restored.updated, true);
      assert.equal(restored.auditId, restoreId);

      // The session exists in the same transaction as the status change: an
      // account that is active but signed out is not a state the database can
      // be left in (ADR 0071 §3).
      const sessions = await runtime.store.listIdentitySessions({ userId, limit: 10 });
      assert.equal(sessions.length, 1);

      const rows = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: userId });
      assert.equal(rows.length, 2);
      // Newest first.
      assert.equal(rows[0]?.id, restoreId);
      assert.equal(rows[0]?.action, "reactivated");
      assert.equal(rows[1]?.id, deactivationId);
      assert.equal(rows[1]?.action, "deactivated");
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a restore without the credential changes nothing`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId, email } = await account(runtime, suffix, "unproved");
      const deactivatedAt = new Date().toISOString();
      await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt,
        audit: { id: randomUUID(), actorId: userId, action: "deactivated", occurredAt: deactivatedAt },
        receipt: null,
      });

      const refused = await runtime.store.setIdentityAccountStatus({
        userId, status: "active", deactivatedAt: null,
        proof: { email, passwordHash: "not-the-password" },
        audit: { id: randomUUID(), actorId: userId, action: "reactivated", occurredAt: new Date().toISOString() },
        receipt: null,
      });
      assert.equal(refused.updated, false);
      const rows = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: userId });
      assert.equal(rows.length, 1, "a refused restore leaves no audit row");
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a delivered receipt is never downgraded`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId } = await account(runtime, suffix, "receipt");
      const auditId = randomUUID();
      const occurredAt = new Date().toISOString();
      await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt: occurredAt,
        audit: { id: auditId, actorId: userId, action: "deactivated", occurredAt },
        receipt: null,
      });

      const sentAt = new Date().toISOString();
      assert.equal(await runtime.store.markAccountLifecycleReceipt({ auditId, status: "sent", sentAt }), true);
      const delivered = await runtime.store.findAccountLifecycleReceipt({ auditId });
      assert.equal(delivered?.status, "sent");
      assert.equal(delivered?.sentAt, sentAt);
      assert.equal(delivered?.attempts, 1);

      // A redelivery that fails afterwards may count another attempt, but it
      // must not report the receipt as failed: the inbox has the letter in it
      // (ADR 0071 §4).
      await runtime.store.markAccountLifecycleReceipt({ auditId, status: "failed" });
      const afterwards = await runtime.store.findAccountLifecycleReceipt({ auditId });
      assert.equal(afterwards?.status, "sent");
      assert.equal(afterwards?.sentAt, sentAt, "the delivery time does not move");
      assert.equal(afterwards?.attempts, 2);
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: the audit keeps a year and then goes`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId } = await account(runtime, suffix, "retention");
      const now = Date.now();
      const oldId = randomUUID();
      const recentId = randomUUID();
      const old = new Date(now - 400 * DAY_MS).toISOString();
      const recent = new Date(now - 10 * DAY_MS).toISOString();

      // Two accounts, so the sweep cannot be satisfied by one row: the old one
      // has to go and the recent one has to stay.
      const oldAccount = `lifecycle-old-${suffix}`;
      await runtime.store.createIdentityAccount({
        userId: oldAccount,
        email: `lifecycle-old-${suffix}@example.test`,
        passwordHash: `hash-old-${suffix}`,
        session: {
          sessionId: randomUUID(), userId: oldAccount, accessTokenId: randomUUID(),
          refreshHash: (suffix.replace(/-/g, "") + "d").padEnd(64, "d"),
          expiresAt: new Date(now + 3_600_000).toISOString(),
          accessExpiresAt: new Date(now + 600_000).toISOString(),
        },
      });
      await runtime.store.setIdentityAccountStatus({
        userId: oldAccount, status: "deactivated", deactivatedAt: old,
        audit: { id: oldId, actorId: oldAccount, action: "deactivated", occurredAt: old },
        receipt: null,
      });
      await runtime.store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt: recent,
        audit: { id: recentId, actorId: userId, action: "deactivated", occurredAt: recent },
        receipt: null,
      });

      const purged = await runtime.store.purgeExpiredAccountLifecycleAudit({ now: new Date(now).toISOString() });
      assert.ok(purged.auditEntries >= 1, "the expired row is swept");

      const kept = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: userId });
      assert.equal(kept.length, 1);
      assert.equal(kept[0]?.id, recentId, "a row inside the year stays");
      const swept = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: oldAccount });
      assert.equal(swept.length, 0, "a row past the year goes");
      assert.equal(await runtime.store.findAccountLifecycleReceipt({ auditId: oldId }), null);
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: the read pages and filters, and answers newest first`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    try {
      const { userId, email, passwordHash } = await account(runtime, suffix, "paging");
      const ids: string[] = [];
      // Three real transitions: off, on, off again. Each one is a fact, so
      // each one leaves a row behind.
      for (let index = 0; index < 3; index += 1) {
        const id = randomUUID();
        ids.push(id);
        const occurredAt = new Date(Date.now() - (2 - index) * 1000).toISOString();
        const deactivating = index !== 1;
        await runtime.store.setIdentityAccountStatus({
          userId, status: deactivating ? "deactivated" : "active",
          deactivatedAt: deactivating ? occurredAt : null,
          proof: deactivating ? null : { email, passwordHash },
          audit: {
            id,
            actorId: userId,
            action: deactivating ? "deactivated" : "reactivated",
            occurredAt,
          },
          receipt: null,
        });
      }

      const firstPage = await runtime.store.listAccountLifecycleAudit({ limit: 2, offset: 0, subjectId: userId });
      assert.equal(firstPage.length, 2);
      assert.deepEqual(firstPage.map((row: any) => row.id), [ids[2], ids[1]]);
      const secondPage = await runtime.store.listAccountLifecycleAudit({ limit: 2, offset: 2, subjectId: userId });
      assert.deepEqual(secondPage.map((row: any) => row.id), [ids[0]]);

      // Another account's history is not in this answer.
      const other = await runtime.store.listAccountLifecycleAudit({ limit: 10, offset: 0, subjectId: "someone-else" });
      assert.equal(other.length, 0);
    } finally { await runtime.cleanup(undefined, suffix); }
  });
}

registerForEngines(registerAccountLifecycleContracts);
