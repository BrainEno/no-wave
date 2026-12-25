import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FakeNewsletterMailTransport } from "../application/newsletter-mail-transport.ts";
import { NewsletterOrchestratorService } from "../application/newsletter-orchestrator-service.ts";
import { NewsletterStudioService } from "../application/newsletter-studio-service.ts";
import {
  createPostgresNewsletterStore,
  createSqliteNewsletterStore,
} from "./newsletter-store.ts";
import {
  createPostgresNewsletterStudioStore,
  createSqliteNewsletterStudioStore,
} from "./newsletter-studio-store.ts";
import { createPostgresClient } from "./postgres.ts";
import { runMigrations } from "./migrate.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";
import {
  migrateDefaultSubscribersPostgres,
  migrateDefaultSubscribersSqlite,
} from "../../../../scripts/migrate-default-newsletter-subscribers.ts";

const TEST_OPT_IN_KEY = "round6-multi-pub-opt-in-encryption-key-32bytes";

function extractUrlParam(text: string, paramName: string): string {
  const match = new RegExp(`[?&]${paramName}=([^&\\s"'<>]+)`).exec(text);
  assert.ok(match?.[1], `Expected query param '${paramName}' in text: ${text}`);
  return decodeURIComponent(match[1]);
}

test("Round 6 SQLite Scenarios 1-4: multi-publication subscriber identity, token isolation, publication-scoped RFC 8058 unsubscribe, global bounce/complaint, and legacy default protection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-r6-multipub-"));
  const dbPath = join(dir, "newsletter.sqlite");
  const db = createSqliteClient({ filename: dbPath });
  try {
    await runSqliteMigrations(db);
    const transport = new FakeNewsletterMailTransport();
    const newsletterStore = createSqliteNewsletterStore(db);
    const studioStore = createSqliteNewsletterStudioStore(db);
    const studio = new NewsletterStudioService({
      store: newsletterStore,
      studioStore,
      transport,
      publicBaseUrl: "https://nowave.press",
      encryptionSecret: TEST_OPT_IN_KEY,
      optInCooldownMs: 0,
    });
    const orchestrator = studio.orchestrator;

    const pubA = await studioStore.ensurePublicationForOwner({
      publicationId: "pub-r6-alpha",
      ownerUserId: "author-r6-a",
      title: "Alpha Literary Journal",
      subtitle: "",
      fromName: "Alpha Editors",
      defaultLocale: "zh-CN",
      nowIso: "2026-12-25T09:00:00.000Z",
    });
    const pubB = await studioStore.ensurePublicationForOwner({
      publicationId: "pub-r6-beta",
      ownerUserId: "author-r6-b",
      title: "Beta Essay Review",
      subtitle: "",
      fromName: "Beta Editors",
      defaultLocale: "en",
      nowIso: "2026-12-25T09:00:00.000Z",
    });
    const pubC = await studioStore.ensurePublicationForOwner({
      publicationId: "pub-r6-gamma",
      ownerUserId: "author-r6-c",
      title: "Gamma Poetry Dispatch",
      subtitle: "",
      fromName: "Gamma Editors",
      defaultLocale: "en",
      nowIso: "2026-12-25T09:00:00.000Z",
    });

    // ------------------------------------------------------------------
    // Scenario 1 & 2: Same email subscribes to Publication A & B independently
    // ------------------------------------------------------------------
    const readerEmail = "shared-reader@example.com";

    const reqA = await studio.requestDoubleOptInSubscription({
      email: readerEmail,
      publicationId: pubA.id,
      locale: "zh-CN",
      tier: "patron",
      segments: ["essays"],
      nowIso: "2026-12-25T10:00:00.000Z",
      dispatchImmediately: true,
    });
    assert.equal(reqA.ok, true);
    assert.equal(reqA.data?.optInDispatchStatus, "accepted");

    const reqB = await studio.requestDoubleOptInSubscription({
      email: readerEmail,
      publicationId: pubB.id,
      locale: "en",
      tier: "free",
      segments: ["poetry"],
      nowIso: "2026-12-25T10:01:00.000Z",
      dispatchImmediately: true,
    });
    assert.equal(reqB.ok, true);
    assert.equal(reqB.data?.optInDispatchStatus, "accepted");
    assert.notEqual(
      reqA.data?.subscriberId,
      reqB.data?.subscriberId,
      "Same email across two publications must have distinct subscriber IDs",
    );

    assert.equal(transport.sent.length, 2);
    const mailA = transport.sent[0]!;
    const mailB = transport.sent[1]!;
    const tokenA = extractUrlParam(mailA.message.text, "token");
    const tokenB = extractUrlParam(mailB.message.text, "token");
    assert.equal(extractUrlParam(mailA.message.text, "publicationId"), pubA.id);
    assert.equal(extractUrlParam(mailB.message.text, "publicationId"), pubB.id);
    assert.notEqual(tokenA, tokenB);

    // Cross-publication token confirmation MUST fail
    const wrongPubConfirm = await studio.confirmDoubleOptIn({
      email: readerEmail,
      token: tokenA,
      publicationId: pubB.id,
      nowIso: "2026-12-25T10:02:00.000Z",
    });
    assert.equal(wrongPubConfirm.ok, false);
    assert.equal(wrongPubConfirm.errorCode, "INVALID_OPT_IN_TOKEN");

    // Confirming A activates ONLY A; B remains pending_opt_in
    const confirmA = await studio.confirmDoubleOptIn({
      email: readerEmail,
      token: tokenA,
      publicationId: pubA.id,
      nowIso: "2026-12-25T10:03:00.000Z",
    });
    assert.equal(confirmA.ok, true);
    assert.equal(confirmA.data?.publicationId, pubA.id);
    assert.equal(confirmA.data?.status, "active");

    const subAState = await orchestrator.getSubscriber(readerEmail, pubA.id);
    const subBState = await orchestrator.getSubscriber(readerEmail, pubB.id);
    assert.equal(subAState?.status, "active");
    assert.equal(subAState?.tier, "patron");
    assert.equal(subBState?.status, "pending_opt_in");
    assert.equal(subBState?.tier, "free");

    // Studio isolation: Author A sees active subscriber; Author B sees pending_opt_in
    const snapA1 = await studio.getStudioSnapshotForUser({
      actorUserId: "author-r6-a",
      publicationId: pubA.id,
    });
    const snapB1 = await studio.getStudioSnapshotForUser({
      actorUserId: "author-r6-b",
      publicationId: pubB.id,
    });
    assert.equal(snapA1.ok, true);
    assert.equal(snapB1.ok, true);
    assert.equal(snapA1.data?.subscribers.length, 1);
    assert.equal(snapA1.data?.subscribers[0]?.status, "active");
    assert.equal(snapB1.data?.subscribers.length, 1);
    assert.equal(snapB1.data?.subscribers[0]?.status, "pending_opt_in");

    // Concurrent confirmation of tokenB succeeds strictly once
    const [cb1, cb2] = await Promise.all([
      studio.confirmDoubleOptIn({
        email: readerEmail,
        token: tokenB,
        publicationId: pubB.id,
        nowIso: "2026-12-25T10:04:00.000Z",
      }),
      studio.confirmDoubleOptIn({
        email: readerEmail,
        token: tokenB,
        publicationId: pubB.id,
        nowIso: "2026-12-25T10:04:00.000Z",
      }),
    ]);
    assert.equal([cb1.ok, cb2.ok].filter(Boolean).length, 1);

    // Also subscribe & confirm Publication C for webhook isolation test
    const reqC = await orchestrator.requestSubscription({
      email: readerEmail,
      publicationId: pubC.id,
      locale: "en",
      nowIso: "2026-12-25T10:05:00.000Z",
    });
    assert.equal(reqC.ok, true);
    const confirmC = await orchestrator.confirmDoubleOptIn({
      email: readerEmail,
      token: reqC.data!.optInToken!,
      publicationId: pubC.id,
      nowIso: "2026-12-25T10:05:30.000Z",
    });
    assert.equal(confirmC.ok, true);

    // ------------------------------------------------------------------
    // Scenario 3: Publication-scoped RFC 8058 Unsubscribe vs Global Suppression
    // ------------------------------------------------------------------
    const enqA1 = await orchestrator.enqueueIssueDispatch({
      publicationId: pubA.id,
      issueNumber: 1,
      segment: "all",
      subject: "Alpha #1",
      htmlBody: "<p>Alpha issue 1</p>",
      unsubscribeBaseUrl: "https://nowave.press/api/v1/newsletter/unsubscribe",
      nowIso: "2026-12-25T11:00:00.000Z",
    });
    const enqB1 = await orchestrator.enqueueIssueDispatch({
      publicationId: pubB.id,
      issueNumber: 1,
      segment: "all",
      subject: "Beta #1",
      htmlBody: "<p>Beta issue 1</p>",
      unsubscribeBaseUrl: "https://nowave.press/api/v1/newsletter/unsubscribe",
      nowIso: "2026-12-25T11:00:00.000Z",
    });
    assert.equal(enqA1.ok, true);
    assert.equal(enqB1.ok, true);

    const drainA1 = await orchestrator.drainOutboxBatch({
      workerId: "w-a1",
      publicationId: pubA.id,
      nowIso: "2026-12-25T11:01:00.000Z",
    });
    const drainB1 = await orchestrator.drainOutboxBatch({
      workerId: "w-b1",
      publicationId: pubB.id,
      nowIso: "2026-12-25T11:01:00.000Z",
    });
    assert.equal(drainA1.acceptedCount, 1);
    assert.equal(drainB1.acceptedCount, 1);

    const issueMailA = transport.sent.find(
      (m) => m.message.subject === "Alpha #1",
    )!;
    const issueMailB = transport.sent.find(
      (m) => m.message.subject === "Beta #1",
    )!;
    const unsubTokenA = extractUrlParam(
      issueMailA.message.listUnsubscribeUrl ?? "",
      "token",
    );
    assert.equal(
      extractUrlParam(
        issueMailA.message.listUnsubscribeUrl ?? "",
        "publicationId",
      ),
      pubA.id,
    );
    assert.equal(
      extractUrlParam(
        issueMailB.message.listUnsubscribeUrl ?? "",
        "publicationId",
      ),
      pubB.id,
    );

    // Token for A MUST NOT unsubscribe B
    const wrongUnsub = await studio.oneClickUnsubscribe({
      token: unsubTokenA,
      publicationId: pubB.id,
      nowIso: "2026-12-25T11:02:00.000Z",
    });
    assert.equal(wrongUnsub.ok, false);
    assert.equal(wrongUnsub.errorCode, "INVALID_UNSUBSCRIBE_TOKEN");

    // RFC 8058 unsubscribe from A affects ONLY A (idempotent on repeat)
    const unsubA1 = await studio.oneClickUnsubscribe({
      token: unsubTokenA,
      publicationId: pubA.id,
      nowIso: "2026-12-25T11:03:00.000Z",
    });
    assert.equal(unsubA1.ok, true);
    assert.equal(unsubA1.data?.publicationId, pubA.id);
    assert.equal(unsubA1.data?.alreadyUnsubscribed, false);

    const unsubA2 = await studio.oneClickUnsubscribe({
      token: unsubTokenA,
      publicationId: pubA.id,
      nowIso: "2026-12-25T11:03:10.000Z",
    });
    assert.equal(unsubA2.ok, true);
    assert.equal(unsubA2.data?.alreadyUnsubscribed, true);

    // Global suppression table MUST NOT contain readerEmail
    assert.equal(await orchestrator.getSuppression(readerEmail), null);
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubA.id))?.status,
      "unsubscribed",
    );
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubB.id))?.status,
      "active",
    );
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubC.id))?.status,
      "active",
    );

    // Studio suppressions view: A sees readerEmail (unsubscribed), B sees 0 suppressions
    const snapA2 = await studio.getStudioSnapshotForUser({
      actorUserId: "author-r6-a",
      publicationId: pubA.id,
    });
    const snapB2 = await studio.getStudioSnapshotForUser({
      actorUserId: "author-r6-b",
      publicationId: pubB.id,
    });
    assert.equal(snapA2.data?.suppressions.length, 1);
    assert.equal(snapA2.data?.suppressions[0]?.email, readerEmail);
    assert.equal(snapA2.data?.suppressions[0]?.reason, "unsubscribed");
    assert.equal(snapB2.data?.suppressions.length, 0);

    // Next issue on A has 0 eligible recipients; next issue on B STILL delivers!
    const enqA2 = await orchestrator.enqueueIssueDispatch({
      publicationId: pubA.id,
      issueNumber: 2,
      segment: "all",
      subject: "Alpha #2",
      htmlBody: "<p>Alpha issue 2</p>",
      unsubscribeBaseUrl: "https://nowave.press/api/v1/newsletter/unsubscribe",
      nowIso: "2026-12-25T11:05:00.000Z",
    });
    assert.equal(enqA2.ok, false);

    const enqB2 = await orchestrator.enqueueIssueDispatch({
      publicationId: pubB.id,
      issueNumber: 2,
      segment: "all",
      subject: "Beta #2",
      htmlBody: "<p>Beta issue 2</p>",
      unsubscribeBaseUrl: "https://nowave.press/api/v1/newsletter/unsubscribe",
      nowIso: "2026-12-25T11:05:00.000Z",
    });
    assert.equal(enqB2.ok, true);
    assert.equal(enqB2.data?.queuedCount, 1);
    const drainB2 = await orchestrator.drainOutboxBatch({
      workerId: "w-b2",
      publicationId: pubB.id,
      nowIso: "2026-12-25T11:06:00.000Z",
    });
    assert.equal(drainB2.acceptedCount, 1);

    // Provider unsubscribe webhook matched to Beta #1 messageId unsubscribes ONLY B, leaving C active
    const whUnsubB = await orchestrator.processProviderWebhook({
      providerKind: "fake",
      providerEventId: "wh-unsub-b-1",
      providerMessageId: issueMailB.messageId,
      eventType: "unsubscribe",
      recipientEmail: readerEmail,
      payload: { event: "unsubscribe" },
      nowIso: "2026-12-25T11:07:00.000Z",
    });
    assert.equal(whUnsubB.ok, true);
    assert.equal(await orchestrator.getSuppression(readerEmail), null);
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubB.id))?.status,
      "unsubscribed",
    );
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubC.id))?.status,
      "active",
    );

    // Global Hard Bounce webhook suppresses ALL publications (A, B, C) and blocks new subscriptions
    const whBounce = await orchestrator.processProviderWebhook({
      providerKind: "fake",
      providerEventId: "wh-bounce-global-1",
      providerMessageId: issueMailB.messageId,
      eventType: "hard_bounce",
      recipientEmail: readerEmail,
      payload: { event: "hard_bounce" },
      nowIso: "2026-12-25T11:08:00.000Z",
    });
    assert.equal(whBounce.ok, true);
    assert.equal(
      (await orchestrator.getSuppression(readerEmail))?.reason,
      "hard_bounce",
    );
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubA.id))?.status,
      "bounced",
    );
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubB.id))?.status,
      "bounced",
    );
    assert.equal(
      (await orchestrator.getSubscriber(readerEmail, pubC.id))?.status,
      "bounced",
    );

    const blockedNewSub = await orchestrator.requestSubscription({
      email: readerEmail,
      publicationId: "pub-r6-delta",
      locale: "en",
      nowIso: "2026-12-25T11:09:00.000Z",
    });
    assert.equal(blockedNewSub.ok, false);
    assert.equal(blockedNewSub.errorCode, "EMAIL_SUPPRESSED");

    // ------------------------------------------------------------------
    // Scenario 4: Historical `default` subscriber cannot be hijacked by public subscribe
    // ------------------------------------------------------------------
    const legacyEmail = "legacy-default@example.com";
    db.prepare(
      `INSERT INTO newsletter_subscribers
       (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
       VALUES ('sub-legacy-default', 'default', ?, 'zh-CN', 'patron', '["all"]', 'active', ?, ?, ?)`,
    ).run(
      legacyEmail,
      "2026-12-01T00:00:00.000Z",
      "2026-12-01T00:01:00.000Z",
      "2026-12-01T00:01:00.000Z",
    );

    // Public subscribe for legacyEmail on pubA MUST create an independent row and leave `default` untouched
    const pubSubLegacy = await studio.requestDoubleOptInSubscription({
      email: legacyEmail,
      publicationId: pubA.id,
      locale: "zh-CN",
      nowIso: "2026-12-25T12:00:00.000Z",
      dispatchImmediately: true,
    });
    assert.equal(pubSubLegacy.ok, true);
    assert.notEqual(pubSubLegacy.data?.subscriberId, "sub-legacy-default");

    const defaultRowStillIntact = await orchestrator.getSubscriber(
      legacyEmail,
      "default",
    );
    assert.equal(defaultRowStillIntact?.subscriberId, "sub-legacy-default");
    assert.equal(defaultRowStillIntact?.publicationId, "default");
    assert.equal(defaultRowStillIntact?.status, "active");

    const pubARow = await orchestrator.getSubscriber(legacyEmail, pubA.id);
    assert.equal(pubARow?.status, "pending_opt_in");

    // Operator migration script detects conflict on pubA and refuses to overwrite
    const migReport = migrateDefaultSubscribersSqlite(db, {
      targetPublicationId: pubA.id,
      dryRun: false,
      nowIso: "2026-12-25T12:05:00.000Z",
    });
    assert.equal(migReport.conflictCount, 1);
    assert.equal(migReport.migratedCount, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Round 6 SQLite Scenario 5: pre-0034 occupied schema upgrade preserves FKs, enforces composite unique index, survives restart, and supports concurrent workers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-r6-upgrade-"));
  const dbPath = join(dir, "upgrade.sqlite");

  // 1. Apply migrations strictly up to 0033 (pre-0034 legacy schema with email UNIQUE)
  {
    const dbPre = createSqliteClient({ filename: dbPath });
    try {
      const migrationsDir = fileURLToPath(
        new URL("./migrations/sqlite", import.meta.url),
      );
      const files = readdirSync(migrationsDir)
        .filter((f) => f.endsWith(".sql") && f < "0034_")
        .sort();
      dbPre.exec(
        "CREATE TABLE IF NOT EXISTS api_schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))",
      );
      for (const file of files) {
        const version = file.slice(0, -".sql".length);
        const sqlText = readFileSync(join(migrationsDir, file), "utf8");
        dbPre.exec("BEGIN IMMEDIATE");
        dbPre.exec(sqlText);
        dbPre
          .prepare("INSERT INTO api_schema_migrations (version) VALUES (?)")
          .run(version);
        dbPre.exec("COMMIT");
      }

      // Seed occupied historical data on pre-0034 schema
      const now = "2026-12-20T00:00:00.000Z";
      dbPre
        .prepare(
          `INSERT INTO newsletter_subscribers
           (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
           VALUES ('sub-hist-1', 'pub-hist-a', 'hist@example.com', 'zh-CN', 'free', '["all"]', 'active', ?, ?, ?)`,
        )
        .run(now, now, now);
      dbPre
        .prepare(
          `INSERT INTO newsletter_subscription_tokens
           (id, subscriber_id, token_hash, purpose, expires_at, consumed_at, created_at)
           VALUES ('tok-hist-1', 'sub-hist-1', ?, 'opt_in', '2027-01-01T00:00:00.000Z', ?, ?)`,
        )
        .run("b".repeat(64), now, now);
      dbPre
        .prepare(
          `INSERT INTO newsletter_campaigns
           (id, publication_id, issue_number, segment, idempotency_key, subject, html_body, text_body, unsubscribe_base_url, status, created_at, updated_at)
           VALUES ('cmp-hist-1', 'pub-hist-a', 1, 'all', 'pub-hist-a:issue-1:all', 'Hist #1', '<p>Hi</p>', 'Hi', 'https://nowave.press/api/v1/newsletter/unsubscribe', 'queued', ?, ?)`,
        )
        .run(now, now);
      dbPre
        .prepare(
          `INSERT INTO newsletter_deliveries
           (id, campaign_id, subscriber_id, recipient_email, idempotency_key, status, attempt_count, created_at, updated_at)
           VALUES ('dlv-hist-1', 'cmp-hist-1', 'sub-hist-1', 'hist@example.com', 'pub-hist-a:issue-1:all:sub-hist-1', 'queued', 0, ?, ?)`,
        )
        .run(now, now);
      dbPre
        .prepare(
          `INSERT INTO newsletter_outbox_events
           (id, delivery_id, campaign_id, status, attempts, max_attempts, available_at, created_at, updated_at)
           VALUES ('obx-hist-1', 'dlv-hist-1', 'cmp-hist-1', 'pending', 0, 5, ?, ?, ?)`,
        )
        .run(now, now, now);
    } finally {
      dbPre.close();
    }
  }

  // 2. Run full migration runner (applies 0034) and re-run to verify idempotency
  {
    const dbUp = createSqliteClient({ filename: dbPath });
    try {
      const firstRun = await runSqliteMigrations(dbUp);
      assert.ok(
        firstRun.includes("0034_newsletter_publication_subscriber_identity"),
      );
      const secondRun = await runSqliteMigrations(dbUp);
      assert.equal(
        secondRun.length,
        0,
        "Repeat migration must be strictly idempotent",
      );

      // Foreign key integrity check
      const fkErrors = dbUp.prepare("PRAGMA foreign_key_check").all();
      assert.equal(fkErrors.length, 0);

      // Historical token got publication_id backfilled
      const tok = dbUp
        .prepare(
          "SELECT publication_id FROM newsletter_subscription_tokens WHERE id = 'tok-hist-1'",
        )
        .get() as { publication_id: string };
      assert.equal(tok.publication_id, "pub-hist-a");

      // Composite unique constraint: same email in pub-hist-b succeeds, duplicate in pub-hist-a fails
      const now = "2026-12-25T10:00:00.000Z";
      dbUp
        .prepare(
          `INSERT INTO newsletter_subscribers
           (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
           VALUES ('sub-hist-2', 'pub-hist-b', 'hist@example.com', 'en', 'free', '["all"]', 'active', ?, ?, ?)`,
        )
        .run(now, now, now);

      assert.throws(() => {
        dbUp
          .prepare(
            `INSERT INTO newsletter_subscribers
             (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
             VALUES ('sub-hist-dup', 'pub-hist-a', 'hist@example.com', 'en', 'free', '["all"]', 'active', ?, ?, ?)`,
          )
          .run(now, now, now);
      }, /UNIQUE/i);
    } finally {
      dbUp.close();
    }
  }

  // 3. Reopen after simulated restart and drain historical outbox with 2 concurrent workers
  {
    const dbRestart = createSqliteClient({ filename: dbPath });
    try {
      const transport = new FakeNewsletterMailTransport();
      const svc = new NewsletterOrchestratorService({
        store: createSqliteNewsletterStore(dbRestart),
        transport,
      });
      const [w1, w2] = await Promise.all([
        svc.drainOutboxBatch({
          workerId: "r6-w1",
          nowIso: "2026-12-25T10:05:00.000Z",
        }),
        svc.drainOutboxBatch({
          workerId: "r6-w2",
          nowIso: "2026-12-25T10:05:00.000Z",
        }),
      ]);
      assert.equal(w1.acceptedCount + w2.acceptedCount, 1);
      assert.equal(transport.sent.length, 1);
      assert.equal(
        extractUrlParam(
          transport.sent[0]!.message.listUnsubscribeUrl ?? "",
          "publicationId",
        ),
        "pub-hist-a",
      );
    } finally {
      dbRestart.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const postgresSkip = process.env.TEST_DATABASE_URL
  ? false
  : "Set TEST_DATABASE_URL to run PostgreSQL Round 6 multi-publication integration tests.";

test(
  "Round 6 PostgreSQL: composite (publication_id, email) identity, publication-scoped RFC 8058 unsubscribe, global bounce suppression, default migration, and concurrent workers",
  { skip: postgresSkip },
  async () => {
    const sql = await createPostgresClient({
      connectionString: process.env.TEST_DATABASE_URL!,
    });
    const runTag = randomUUID().slice(0, 8);
    const pubAId = `pg-r6-a-${runTag}`;
    const pubBId = `pg-r6-b-${runTag}`;
    const ownerA = `pg-r6-owner-a-${runTag}`;
    const ownerB = `pg-r6-owner-b-${runTag}`;
    const email = `pg-r6-shared-${runTag}@example.org`;
    const legacyEmail = `pg-r6-legacy-${runTag}@example.org`;
    const legacySubId = `pg-r6-legacy-sub-${runTag}`;

    try {
      // Idempotent migrations
      await runMigrations(sql);
      await runMigrations(sql);

      const transport = new FakeNewsletterMailTransport();
      const newsletterStore = createPostgresNewsletterStore(sql);
      const studioStore = createPostgresNewsletterStudioStore(sql);
      const studio = new NewsletterStudioService({
        store: newsletterStore,
        studioStore,
        transport,
        publicBaseUrl: "https://nowave.press",
        encryptionSecret: TEST_OPT_IN_KEY,
        optInCooldownMs: 0,
      });
      const orchestrator = studio.orchestrator;

      await studioStore.ensurePublicationForOwner({
        publicationId: pubAId,
        ownerUserId: ownerA,
        title: "PG Alpha",
        subtitle: "",
        fromName: "PG Alpha",
        defaultLocale: "zh-CN",
        nowIso: "2026-12-25T10:00:00.000Z",
      });
      await studioStore.ensurePublicationForOwner({
        publicationId: pubBId,
        ownerUserId: ownerB,
        title: "PG Beta",
        subtitle: "",
        fromName: "PG Beta",
        defaultLocale: "en",
        nowIso: "2026-12-25T10:00:00.000Z",
      });

      // Same email subscribes to both A and B
      const rA = await studio.requestDoubleOptInSubscription({
        email,
        publicationId: pubAId,
        locale: "zh-CN",
        nowIso: "2026-12-25T10:01:00.000Z",
        dispatchImmediately: true,
      });
      const rB = await studio.requestDoubleOptInSubscription({
        email,
        publicationId: pubBId,
        locale: "en",
        nowIso: "2026-12-25T10:01:30.000Z",
        dispatchImmediately: true,
      });
      assert.equal(rA.ok, true);
      assert.equal(rB.ok, true);
      assert.notEqual(rA.data?.subscriberId, rB.data?.subscriberId);

      const tokA = extractUrlParam(transport.sent[0]!.message.text, "token");
      const tokB = extractUrlParam(transport.sent[1]!.message.text, "token");

      // Cross-publication confirmation rejected
      const crossConfirm = await studio.confirmDoubleOptIn({
        email,
        token: tokA,
        publicationId: pubBId,
        nowIso: "2026-12-25T10:02:00.000Z",
      });
      assert.equal(crossConfirm.ok, false);

      // Confirm both A and B
      assert.equal(
        (
          await studio.confirmDoubleOptIn({
            email,
            token: tokA,
            publicationId: pubAId,
            nowIso: "2026-12-25T10:02:10.000Z",
          })
        ).ok,
        true,
      );
      assert.equal(
        (
          await studio.confirmDoubleOptIn({
            email,
            token: tokB,
            publicationId: pubBId,
            nowIso: "2026-12-25T10:02:20.000Z",
          })
        ).ok,
        true,
      );

      // Enqueue & drain A and B with concurrent workers
      const enqA = await orchestrator.enqueueIssueDispatch({
        publicationId: pubAId,
        issueNumber: 1,
        segment: "all",
        subject: `PG Alpha #1 ${runTag}`,
        htmlBody: "<p>PG Alpha</p>",
        unsubscribeBaseUrl:
          "https://nowave.press/api/v1/newsletter/unsubscribe",
        nowIso: "2026-12-25T10:03:00.000Z",
      });
      const enqB = await orchestrator.enqueueIssueDispatch({
        publicationId: pubBId,
        issueNumber: 1,
        segment: "all",
        subject: `PG Beta #1 ${runTag}`,
        htmlBody: "<p>PG Beta</p>",
        unsubscribeBaseUrl:
          "https://nowave.press/api/v1/newsletter/unsubscribe",
        nowIso: "2026-12-25T10:03:00.000Z",
      });
      assert.equal(enqA.ok, true);
      assert.equal(enqB.ok, true);

      const [w1, w2] = await Promise.all([
        orchestrator.drainOutboxBatch({
          workerId: `pg-r6-w1-${runTag}`,
          publicationId: pubAId,
          nowIso: "2026-12-25T10:04:00.000Z",
        }),
        orchestrator.drainOutboxBatch({
          workerId: `pg-r6-w2-${runTag}`,
          publicationId: pubAId,
          nowIso: "2026-12-25T10:04:00.000Z",
        }),
      ]);
      assert.equal(w1.acceptedCount + w2.acceptedCount, 1);

      const drainB = await orchestrator.drainOutboxBatch({
        workerId: `pg-r6-wb-${runTag}`,
        publicationId: pubBId,
        nowIso: "2026-12-25T10:04:00.000Z",
      });
      assert.equal(drainB.acceptedCount, 1);

      const mailA = transport.sent.find(
        (m) => m.message.subject === `PG Alpha #1 ${runTag}`,
      )!;
      const unsubTokA = extractUrlParam(
        mailA.message.listUnsubscribeUrl ?? "",
        "token",
      );

      // Publication-scoped unsubscribe on A leaves B active & global suppression empty
      const uA = await studio.oneClickUnsubscribe({
        token: unsubTokA,
        publicationId: pubAId,
        nowIso: "2026-12-25T10:05:00.000Z",
      });
      assert.equal(uA.ok, true);
      assert.equal(await orchestrator.getSuppression(email), null);
      assert.equal(
        (await orchestrator.getSubscriber(email, pubAId))?.status,
        "unsubscribed",
      );
      assert.equal(
        (await orchestrator.getSubscriber(email, pubBId))?.status,
        "active",
      );

      // Global complaint suppresses both A and B
      const whComp = await orchestrator.processProviderWebhook({
        providerKind: "fake",
        providerEventId: `pg-r6-comp-${runTag}`,
        providerMessageId: mailA.messageId,
        eventType: "complaint",
        recipientEmail: email,
        payload: { event: "complaint" },
        nowIso: "2026-12-25T10:06:00.000Z",
      });
      assert.equal(whComp.ok, true);
      assert.equal(
        (await orchestrator.getSuppression(email))?.reason,
        "complaint",
      );
      assert.equal(
        (await orchestrator.getSubscriber(email, pubBId))?.status,
        "complained",
      );

      // Historical default subscriber migration on PostgreSQL
      await sql.unsafe(
        `INSERT INTO newsletter_subscribers
         (id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at)
         VALUES ($1, 'default', $2, 'zh-CN', 'free', '["all"]', 'active', $3, $3, $3)`,
        [legacySubId, legacyEmail, "2026-12-01T00:00:00.000Z"],
      );
      const pgMig = await migrateDefaultSubscribersPostgres(sql, {
        targetPublicationId: pubAId,
        dryRun: false,
        nowIso: "2026-12-25T10:07:00.000Z",
      });
      assert.ok(
        pgMig.decisions.some(
          (d) => d.subscriberId === legacySubId && d.outcome === "migrated",
        ),
      );
      assert.equal(
        (await orchestrator.getSubscriber(legacyEmail, pubAId))?.subscriberId,
        legacySubId,
      );
    } finally {
      await sql.unsafe(
        "DELETE FROM newsletter_campaigns WHERE publication_id IN ($1, $2)",
        [pubAId, pubBId],
      );
      await sql.unsafe(
        "DELETE FROM newsletter_subscribers WHERE email IN ($1, $2)",
        [email, legacyEmail],
      );
      await sql.unsafe(
        "DELETE FROM newsletter_suppressions WHERE email IN ($1, $2)",
        [email, legacyEmail],
      );
      await sql.unsafe(
        "DELETE FROM newsletter_provider_events WHERE recipient_email IN ($1, $2)",
        [email, legacyEmail],
      );
      await sql.unsafe(
        "DELETE FROM newsletter_publications WHERE id IN ($1, $2)",
        [pubAId, pubBId],
      );
      await sql.unsafe(
        "DELETE FROM newsletter_idempotency_records WHERE idempotency_key LIKE $1 OR idempotency_key LIKE $2",
        [`${pubAId}:%`, `${pubBId}:%`],
      );
      await sql.end({ timeout: 5 });
    }
  },
);
