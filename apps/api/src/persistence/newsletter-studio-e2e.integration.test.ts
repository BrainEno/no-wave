/**
 * End-to-End Persistence, Double Opt-In, RFC 8058, RBAC & Concurrency Integration Tests.
 *
 * Runs against:
 * - SQLite (always, in-memory & file-backed restart verification)
 * - PostgreSQL (automatically when `TEST_DATABASE_URL` is configured, e.g. CI PG17)
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  FakeNewsletterMailTransport,
  createUnconfiguredNewsletterTransport,
  resolveProviderIdempotencySupport,
} from "../application/newsletter-mail-transport.ts";
import {
  NewsletterStudioService,
  decryptOptInConfirmationUrl,
  deriveEncryptionKey,
  deriveFallbackEncryptionKeys,
  encryptOptInConfirmationUrl,
} from "../application/newsletter-studio-service.ts";
import {
  createPostgresNewsletterStore,
  createSqliteNewsletterStore,
} from "./newsletter-store.ts";
import {
  createPostgresNewsletterStudioStore,
  createSqliteNewsletterStudioStore,
} from "./newsletter-studio-store.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";

function extractTokenFromUrl(text: string, paramName = "token"): string {
  const match = text.match(new RegExp(`[?&]${paramName}=([A-Za-z0-9_-]+)`));
  assert.ok(match && match[1], `Expected "${paramName}" query parameter in: ${text}`);
  return decodeURIComponent(match[1]);
}

test("SQLite full 14-step Newsletter lifecycle with real file-backed restart & suppression persistence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-newsletter-e2e-"));
  const dbPath = join(dir, "newsletter.sqlite");
  const encryptionSecret = "test-e2e-aes256-secret-key-for-restart";
  const publicBaseUrl = "https://nowave.example";

  try {
    const db1 = createSqliteClient({ filename: dbPath, enableWal: false });
    await runSqliteMigrations(db1);

    const fakeTransport = new FakeNewsletterMailTransport();
    const service1 = new NewsletterStudioService({
      store: createSqliteNewsletterStore(db1),
      studioStore: createSqliteNewsletterStudioStore(db1),
      transport: fakeTransport,
      mailCapability: { enabled: true, provider: "resend", ready: true, reason: null },
      publicBaseUrl,
      encryptionSecret,
    });

    // Step 1: Creator initializes studio snapshot (empty real DB, zero fake rows)
    const initialSnap = await service1.getStudioSnapshotForUser({
      actorUserId: "author-a",
      actorDisplayName: "Author A",
      nowIso: "2026-12-25T08:00:00.000Z",
    });
    assert.equal(initialSnap.ok, true);
    if (!initialSnap.ok) throw new Error("unreachable");
    const pubId = initialSnap.data.publication.id;
    assert.equal(initialSnap.data.drafts.length, 0);
    assert.equal(initialSnap.data.subscribers.length, 0);
    assert.equal(initialSnap.data.calendarEvents.length, 0);

    // Step 2: Public Double Opt-In subscription (enqueues encrypted outbox, never leaks raw token)
    const subRes = await service1.requestDoubleOptInSubscription({
      email: "Reader@Example.com",
      locale: "zh-CN",
      tier: "patron",
      publicationId: pubId,
      nowIso: "2026-12-25T08:05:00.000Z",
      dispatchImmediately: false,
    });
    assert.equal(subRes.ok, true);
    if (!subRes.ok) throw new Error("unreachable");
    assert.equal(subRes.data.status, "pending_opt_in");
    assert.equal(subRes.data.optInDispatchStatus, "queued");
    assert.equal("optInToken" in subRes.data, false, "HTTP receipt must never expose raw optInToken");

    // Step 3: Worker drains opt-in outbox -> sends real confirmation email
    const optInDrain = await service1.drainOptInOutbox({
      workerId: "worker-1",
      nowIso: "2026-12-25T08:05:10.000Z",
    });
    assert.equal(optInDrain.acceptedCount, 1);
    assert.equal(fakeTransport.sent.length, 1);
    const optInEmail = fakeTransport.sent[0]!;
    assert.equal(optInEmail.message.to, "reader@example.com");
    const htmlHrefMatch = optInEmail.message.html.match(/href="(https:\/\/[^"]+)"/);
    assert.ok(htmlHrefMatch?.[1], "Confirmation HTML must contain an https confirmation link");
    const parsedConfirmUrl = new URL(htmlHrefMatch[1]);
    assert.equal(parsedConfirmUrl.origin, "https://nowave.example");
    assert.equal(parsedConfirmUrl.pathname, "/newsletter/confirm");
    const optInToken = extractTokenFromUrl(optInEmail.message.text);

    // Verify raw opt-in token does NOT appear anywhere in DB rows
    const rawOutboxRow = db1
      .prepare(`SELECT confirmation_url_encrypted FROM newsletter_opt_in_outbox WHERE id = ?`)
      .get(subRes.data.optInOutboxId) as { confirmation_url_encrypted: string };
    assert.equal(rawOutboxRow.confirmation_url_encrypted.includes(optInToken), false);

    // Step 4: Concurrent confirmation race -> exactly one wins, second gets TOKEN_ALREADY_USED
    const [confirmA, confirmB] = await Promise.all([
      service1.confirmDoubleOptIn({
        email: "reader@example.com",
        token: optInToken,
        nowIso: "2026-12-25T08:06:00.000Z",
      }),
      service1.confirmDoubleOptIn({
        email: "reader@example.com",
        token: optInToken,
        nowIso: "2026-12-25T08:06:00.000Z",
      }),
    ]);
    const winners = [confirmA, confirmB].filter((r) => r.ok);
    const losers = [confirmA, confirmB].filter((r) => !r.ok);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0]?.errorCode, "TOKEN_ALREADY_USED");
    assert.equal(winners[0]?.data?.status, "active");

    // Step 5: Creator saves draft & calendar event
    const draftRes = await service1.saveDraftForUser({
      actorUserId: "author-a",
      publicationId: pubId,
      issueNumber: 1,
      subject: "Winter Harbor Dispatch #1",
      previewText: "First persisted issue",
      markdownBody: "## Opening\n\nPersisted literary dispatch body.",
      segment: "all",
      nowIso: "2026-12-25T08:10:00.000Z",
    });
    assert.equal(draftRes.ok, true);
    if (!draftRes.ok) throw new Error("unreachable");

    const calRes = await service1.saveCalendarEventForUser({
      actorUserId: "author-a",
      publicationId: pubId,
      title: "Issue #1 Embargo",
      dateIso: "2026-12-26",
      kind: "newsletter",
      status: "ready",
      nowIso: "2026-12-25T08:11:00.000Z",
    });
    assert.equal(calRes.ok, true);

    // Step 6: RBAC check — Author B cannot read or mutate Author A's publication
    const forbiddenRead = await service1.getStudioSnapshotForUser({
      actorUserId: "author-b",
      publicationId: pubId,
      nowIso: "2026-12-25T08:12:00.000Z",
    });
    assert.equal(forbiddenRead.ok, false);
    if (forbiddenRead.ok) throw new Error("unreachable");
    assert.equal(forbiddenRead.statusCode, 403);
    assert.equal(forbiddenRead.errorCode, "PUBLICATION_FORBIDDEN");

    // Step 7: Enqueue campaign & dispatch via outbox
    const campRes = await service1.enqueueCampaignForUser({
      actorUserId: "author-a",
      publicationId: pubId,
      draftId: draftRes.data.id,
      issueNumber: 1,
      segment: "all",
      subject: draftRes.data.subject,
      markdownBody: draftRes.data.markdownBody,
      nowIso: "2026-12-25T08:15:00.000Z",
    });
    assert.equal(campRes.ok, true);
    if (!campRes.ok) throw new Error("unreachable");
    assert.equal(campRes.data.queuedCount, 1);

    const dispatchRes = await service1.dispatchPendingForUser({
      actorUserId: "author-a",
      publicationId: pubId,
      nowIso: "2026-12-25T08:16:00.000Z",
    });
    assert.equal(dispatchRes.ok, true);
    if (!dispatchRes.ok) throw new Error("unreachable");
    assert.equal(dispatchRes.data.campaignDispatch.acceptedCount, 1);
    assert.equal(fakeTransport.sent.length, 2);

    const campaignEmail = fakeTransport.sent[1]!;
    assert.ok(campaignEmail.message.listUnsubscribeUrl?.startsWith("https://nowave.example/api/v1/newsletter/unsubscribe?token="));
    assert.equal(campaignEmail.message.listUnsubscribePost, "List-Unsubscribe=One-Click");
    const unsubToken = extractTokenFromUrl(campaignEmail.message.listUnsubscribeUrl!);

    // Step 8: Verified webhook marks delivery as `delivered` (and deduplicates replay)
    const wh1 = await service1.ingestVerifiedWebhook({
      providerKind: "resend",
      providerEventId: "evt-deliv-001",
      providerMessageId: campaignEmail.messageId,
      eventType: "delivered",
      recipientEmail: "reader@example.com",
      payload: { type: "email.delivered" },
      nowIso: "2026-12-25T08:17:00.000Z",
    });
    assert.equal(wh1.ok, true);
    assert.equal(wh1.data?.duplicate, false);

    const wh2 = await service1.ingestVerifiedWebhook({
      providerKind: "resend",
      providerEventId: "evt-deliv-001",
      providerMessageId: campaignEmail.messageId,
      eventType: "delivered",
      recipientEmail: "reader@example.com",
      payload: { type: "email.delivered" },
      nowIso: "2026-12-25T08:17:05.000Z",
    });
    assert.equal(wh2.ok, true);
    assert.equal(wh2.data?.duplicate, true);

    // Step 9: RFC 8058 One-Click Unsubscribe suppresses reader immediately
    const unsubRes = await service1.oneClickUnsubscribe({
      token: unsubToken,
      nowIso: "2026-12-25T08:20:00.000Z",
    });
    assert.equal(unsubRes.ok, true);
    assert.equal(unsubRes.data?.email, "reader@example.com");

    // Step 10: Close DB and restart with a fresh NewsletterStudioService instance
    db1.close();
    const db2 = createSqliteClient({ filename: dbPath, enableWal: false });
    const service2 = new NewsletterStudioService({
      store: createSqliteNewsletterStore(db2),
      studioStore: createSqliteNewsletterStudioStore(db2),
      transport: fakeTransport,
      mailCapability: { enabled: true, provider: "resend", ready: true, reason: null },
      publicBaseUrl,
      encryptionSecret,
    });

    const restartedSnap = await service2.getStudioSnapshotForUser({
      actorUserId: "author-a",
      publicationId: pubId,
      nowIso: "2026-12-25T09:00:00.000Z",
    });
    assert.equal(restartedSnap.ok, true);
    if (!restartedSnap.ok) throw new Error("unreachable");
    assert.equal(restartedSnap.data.drafts.length, 1);
    assert.equal(restartedSnap.data.drafts[0]?.status, "dispatched");
    assert.equal(restartedSnap.data.calendarEvents.length, 1);
    assert.equal(restartedSnap.data.suppressions.length, 1);
    assert.equal(restartedSnap.data.stats.deliveredCount, 1);
    assert.equal(restartedSnap.data.stats.suppressedCount, 1);

    // Step 11: Subsequent campaign skips suppressed address after restart (0 eligible -> dispatch gate blocks)
    const camp2 = await service2.enqueueCampaignForUser({
      actorUserId: "author-a",
      publicationId: pubId,
      issueNumber: 2,
      segment: "all",
      subject: "Winter Harbor Dispatch #2",
      markdownBody: "Should skip unsubscribed reader.",
      nowIso: "2026-12-25T09:05:00.000Z",
    });
    assert.equal(camp2.ok, false);
    if (camp2.ok) throw new Error("unreachable");
    assert.equal(camp2.statusCode, 400);
    assert.ok(camp2.errorCode.length > 0);

    db2.close();
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows file-handle release on closed SQLite temp files can lag briefly.
    }
  }
});

test("Fail-closed unconfigured mail provider never fakes opt-in email delivery", async () => {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  try {
    await runSqliteMigrations(db);
    const service = new NewsletterStudioService({
      store: createSqliteNewsletterStore(db),
      studioStore: createSqliteNewsletterStudioStore(db),
      transport: createUnconfiguredNewsletterTransport("MAIL_PROVIDER_NOT_CONFIGURED"),
      mailCapability: { enabled: false, provider: null, ready: false, reason: "disabled" },
      publicBaseUrl: "https://nowave.example",
    });

    const sub = await service.requestDoubleOptInSubscription({
      email: "unconfigured@example.com",
      locale: "en",
      nowIso: "2026-12-25T10:00:00.000Z",
      dispatchImmediately: true,
    });
    assert.equal(sub.ok, true);
    if (!sub.ok) throw new Error("unreachable");
    assert.equal(sub.data.optInDispatchStatus, "mail_unconfigured");
    assert.equal(sub.data.mailProviderReady, false);
    assert.equal(sub.data.errorCode, "MAIL_PROVIDER_NOT_CONFIGURED");

    const drain = await service.drainOptInOutbox({
      workerId: "w-unconfigured",
      nowIso: "2026-12-25T10:00:10.000Z",
    });
    assert.equal(drain.acceptedCount, 0);
    assert.equal(drain.failedCount, 1);
    assert.equal(drain.errors[0]?.code, "MAIL_PROVIDER_NOT_CONFIGURED");
  } finally {
    db.close();
  }
});

test("PostgreSQL Newsletter Studio & Double Opt-In E2E (runs when TEST_DATABASE_URL is set)", async (t) => {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) {
    t.skip("TEST_DATABASE_URL is not set in local environment; runs in CI postgres-integration.");
    return;
  }
  const { createPostgresClient } = await import("./postgres.ts");
  const { runMigrations } = await import("./migrate.ts");
  const client = await createPostgresClient({ connectionString });
  try {
    await runMigrations(client);
    const fakeTransport = new FakeNewsletterMailTransport();
    const service = new NewsletterStudioService({
      store: createPostgresNewsletterStore(client),
      studioStore: createPostgresNewsletterStudioStore(client),
      transport: fakeTransport,
      mailCapability: { enabled: true, provider: "resend", ready: true, reason: null },
      publicBaseUrl: "https://nowave.example",
      encryptionSecret: "pg-test-secret",
    });

    const uniqueOwner = `pg-author-${Date.now()}`;
    const uniqueEmail = `pg-reader-${Date.now()}@example.com`;
    const snap = await service.getStudioSnapshotForUser({ actorUserId: uniqueOwner });
    assert.equal(snap.ok, true);
    if (!snap.ok) throw new Error("unreachable");

    const sub = await service.requestDoubleOptInSubscription({
      email: uniqueEmail,
      locale: "en",
      publicationId: snap.data.publication.id,
      dispatchImmediately: true,
    });
    assert.equal(sub.ok, true);
    if (!sub.ok) throw new Error("unreachable");
    assert.equal(sub.data.optInDispatchStatus, "accepted");

    const token = extractTokenFromUrl(fakeTransport.sent[0]!.message.text);
    const confirmed = await service.confirmDoubleOptIn({ email: uniqueEmail, token });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.data?.status, "active");

    const draft = await service.saveDraftForUser({
      actorUserId: uniqueOwner,
      publicationId: snap.data.publication.id,
      issueNumber: 1,
      subject: "PG Verified Issue #1",
      markdownBody: "PostgreSQL persisted body",
    });
    assert.equal(draft.ok, true);
  } finally {
    await client.end({ timeout: 5 });
  }
});

test("SQLite multi-tenant isolation: Publication A and B never leak subscribers, suppressions, drafts, or outbox jobs (including legacy default)", async () => {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  try {
    await runSqliteMigrations(db);
    const transport = new FakeNewsletterMailTransport();
    const service = new NewsletterStudioService({
      store: createSqliteNewsletterStore(db),
      studioStore: createSqliteNewsletterStudioStore(db),
      transport,
      mailCapability: { enabled: true, provider: "resend", ready: true, reason: null },
      publicBaseUrl: "https://nowave.example",
      encryptionSecret: "multi-tenant-test-key-v1",
      optInCooldownMs: 60_000,
    });

    // Seed legacy 'default' subscriber and opt-in job directly in SQLite to ensure they are NEVER leaked to any author
    db.prepare(
      `INSERT INTO newsletter_subscribers (id, email, publication_id, locale, tier, status, segments_json, created_at, updated_at)
       VALUES ('legacy-sub-1', 'legacy-default@example.com', 'default', 'en', 'free', 'active', '["all"]', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO newsletter_opt_in_outbox (id, subscriber_id, publication_id, recipient_email, locale, idempotency_key, subject, confirmation_url_encrypted, status, attempts, max_attempts, available_at, created_at, updated_at)
       VALUES ('legacy-optin-job', 'legacy-sub-1', 'default', 'legacy-default@example.com', 'en', 'legacy-idemp-1', 'Confirm', 'v1.legacy', 'pending', 0, 5, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
    ).run();

    const snapA0 = await service.getStudioSnapshotForUser({ actorUserId: "tenant-author-a", actorDisplayName: "Author A" });
    const snapB0 = await service.getStudioSnapshotForUser({ actorUserId: "tenant-author-b", actorDisplayName: "Author B" });
    assert.equal(snapA0.ok, true);
    assert.equal(snapB0.ok, true);
    if (!snapA0.ok || !snapB0.ok) throw new Error("unreachable");
    const pubA = snapA0.data.publication.id;
    const pubB = snapB0.data.publication.id;
    assert.notEqual(pubA, pubB);

    // Neither Author A nor Author B sees the legacy 'default' subscriber or opt-in job
    assert.equal(snapA0.data.subscribers.length, 0);
    assert.equal(snapB0.data.subscribers.length, 0);
    assert.equal(snapA0.data.optInOutbox.length, 0);
    assert.equal(snapB0.data.optInOutbox.length, 0);

    // Subscribe readerA to Pub A (queued, NOT dispatched yet)
    const subA = await service.requestDoubleOptInSubscription({
      email: "reader-a@example.com",
      locale: "zh-CN",
      publicationId: pubA,
      nowIso: "2026-12-25T10:00:00.000Z",
      dispatchImmediately: false,
    });
    assert.equal(subA.ok, true);

    // Cooldown deduplication: re-subscribing reader-a within 60s reuses existing job instead of enqueueing a second one
    const subADup = await service.requestDoubleOptInSubscription({
      email: "reader-a@example.com",
      locale: "zh-CN",
      publicationId: pubA,
      nowIso: "2026-12-25T10:00:20.000Z",
      dispatchImmediately: false,
    });
    assert.equal(subADup.ok, true);
    if (!subA.ok || !subADup.ok) throw new Error("unreachable");
    assert.equal(subADup.data.optInOutboxId, subA.data.optInOutboxId);

    // Public subscribe to Pub B with dispatchImmediately=true MUST ONLY send Pub B's single job and NEVER drain Pub A's queued job
    const subB = await service.requestDoubleOptInSubscription({
      email: "reader-b@example.com",
      locale: "en",
      publicationId: pubB,
      nowIso: "2026-12-25T10:01:00.000Z",
      dispatchImmediately: true,
    });
    assert.equal(subB.ok, true);
    if (!subB.ok) throw new Error("unreachable");
    assert.equal(subB.data.optInDispatchStatus, "accepted");
    assert.equal(transport.sent.length, 1);
    assert.equal(transport.sent[0]!.message.to, "reader-b@example.com");

    // Author A dispatches pending -> ONLY drains Pub A's opt-in job (not legacy 'default')
    const dispA = await service.dispatchPendingForUser({
      actorUserId: "tenant-author-a",
      publicationId: pubA,
      nowIso: "2026-12-25T10:02:00.000Z",
    });
    assert.equal(dispA.ok, true);
    if (!dispA.ok) throw new Error("unreachable");
    assert.equal(dispA.data.optInDispatch.acceptedCount, 1);
    assert.equal(transport.sent.length, 2);
    assert.equal(transport.sent[1]!.message.to, "reader-a@example.com");

    // Confirm both readers
    const tokenB = extractTokenFromUrl(transport.sent[0]!.message.text);
    const tokenA = extractTokenFromUrl(transport.sent[1]!.message.text);
    assert.equal((await service.confirmDoubleOptIn({ email: "reader-b@example.com", token: tokenB, nowIso: "2026-12-25T10:03:00.000Z" })).ok, true);
    assert.equal((await service.confirmDoubleOptIn({ email: "reader-a@example.com", token: tokenA, nowIso: "2026-12-25T10:03:00.000Z" })).ok, true);

    // Enqueue campaigns for BOTH Pub A and Pub B
    const campA = await service.enqueueCampaignForUser({
      actorUserId: "tenant-author-a",
      publicationId: pubA,
      issueNumber: 1,
      segment: "all",
      subject: "Pub A Issue #1",
      markdownBody: "Only for Pub A",
      nowIso: "2026-12-25T10:05:00.000Z",
    });
    const campB = await service.enqueueCampaignForUser({
      actorUserId: "tenant-author-b",
      publicationId: pubB,
      issueNumber: 1,
      segment: "all",
      subject: "Pub B Issue #1",
      markdownBody: "Only for Pub B",
      nowIso: "2026-12-25T10:05:00.000Z",
    });
    assert.equal(campA.ok, true);
    assert.equal(campB.ok, true);
    if (!campA.ok || !campB.ok) throw new Error("unreachable");
    assert.equal(campA.data.queuedCount, 1);
    assert.equal(campB.data.queuedCount, 1);

    // Author A dispatches pending -> ONLY Pub A's campaign is sent; Pub B's campaign remains queued!
    const dispCampA = await service.dispatchPendingForUser({
      actorUserId: "tenant-author-a",
      publicationId: pubA,
      nowIso: "2026-12-25T10:06:00.000Z",
    });
    assert.equal(dispCampA.ok, true);
    if (!dispCampA.ok) throw new Error("unreachable");
    assert.equal(dispCampA.data.campaignDispatch.acceptedCount, 1);
    assert.equal(transport.sent.length, 3);
    assert.equal(transport.sent[2]!.message.to, "reader-a@example.com");

    // Unsubscribe reader-a (from Pub A)
    const unsubTokenA = extractTokenFromUrl(transport.sent[2]!.message.listUnsubscribeUrl!);
    const unsubA = await service.oneClickUnsubscribe({ token: unsubTokenA, nowIso: "2026-12-25T10:07:00.000Z" });
    assert.equal(unsubA.ok, true);

    // Verify strict snapshot isolation:
    // Author A sees only reader-a and reader-a's suppression
    const snapA1 = await service.getStudioSnapshotForUser({ actorUserId: "tenant-author-a", publicationId: pubA });
    // Author B sees only reader-b and ZERO suppressions (never sees reader-a's email!)
    const snapB1 = await service.getStudioSnapshotForUser({ actorUserId: "tenant-author-b", publicationId: pubB });
    assert.equal(snapA1.ok, true);
    assert.equal(snapB1.ok, true);
    if (!snapA1.ok || !snapB1.ok) throw new Error("unreachable");

    assert.deepEqual(snapA1.data.subscribers.map((s) => s.email), ["reader-a@example.com"]);
    assert.deepEqual(snapA1.data.suppressions.map((s) => s.email), ["reader-a@example.com"]);
    assert.deepEqual(snapB1.data.subscribers.map((s) => s.email), ["reader-b@example.com"]);
    assert.equal(snapB1.data.suppressions.length, 0);
  } finally {
    db.close();
  }
});

test("Production key security: fail-closed without key, tamper/wrong-key rejection, and key rotation", () => {
  // 1. Production mode MUST throw when no key is configured
  assert.throws(
    () => deriveEncryptionKey(undefined, { NODE_ENV: "production" }),
    /NEWSLETTER_OUTBOX_ENCRYPTION_KEY_REQUIRED/,
  );

  // 2. Non-production mode succeeds with fallback
  const devKey = deriveEncryptionKey(undefined, { NODE_ENV: "test" });
  assert.equal(devKey.length, 32);

  // 3. Encrypt with old key, decrypt with rotated current key + previous fallback key
  const oldKey = deriveEncryptionKey("old-prod-key-2025-1234567890", { NODE_ENV: "production" });
  const newKey = deriveEncryptionKey("new-prod-key-2026-abcdefghij", { NODE_ENV: "production" });
  const url = "https://nowave.example/newsletter/confirm?email=a%40b.com&token=secretToken123";
  const ciphertext = encryptOptInConfirmationUrl(url, oldKey);
  assert.ok(ciphertext.startsWith("v1."));
  assert.equal(ciphertext.includes("secretToken123"), false);

  // Wrong key alone fails
  assert.throws(() => decryptOptInConfirmationUrl(ciphertext, newKey));

  // Rotation with fallback keys succeeds
  const fallbackKeys = deriveFallbackEncryptionKeys(["old-prod-key-2025-1234567890"]);
  assert.equal(decryptOptInConfirmationUrl(ciphertext, newKey, fallbackKeys), url);

  // Tampered ciphertext fails
  const parts = ciphertext.split(".");
  const tamperedCipher = `${parts[0]}.${parts[1]}.${parts[2]}.${parts[3]!.slice(0, -2)}AA`;
  assert.throws(() => decryptOptInConfirmationUrl(tamperedCipher, oldKey));

  // Corrupted GCM auth tag fails
  const corruptedTag = `${parts[0]}.${parts[1]}.${Buffer.alloc(16, 0).toString("base64url")}.${parts[3]}`;
  assert.throws(() => decryptOptInConfirmationUrl(corruptedTag, oldKey));
});

test("Provider idempotency classification and ambiguous timeout (PROVIDER_TIMEOUT_UNCERTAIN) semantics", async () => {
  assert.equal(resolveProviderIdempotencySupport("resend"), "native_provider_dedupe");
  assert.equal(resolveProviderIdempotencySupport("sendgrid"), "tracing_header_only");
  assert.equal(resolveProviderIdempotencySupport("brevo"), "tracing_header_only");
  assert.equal(resolveProviderIdempotencySupport("smtp"), "tracing_header_only");
  assert.equal(resolveProviderIdempotencySupport("unconfigured"), "none");

  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  try {
    await runSqliteMigrations(db);
    const transport = new FakeNewsletterMailTransport();
    const service = new NewsletterStudioService({
      store: createSqliteNewsletterStore(db),
      studioStore: createSqliteNewsletterStudioStore(db),
      transport,
      mailCapability: { enabled: true, provider: "sendgrid", ready: true, reason: null },
      publicBaseUrl: "https://nowave.example",
      encryptionSecret: "timeout-test-key",
    });

    const snap = await service.getStudioSnapshotForUser({ actorUserId: "timeout-author" });
    assert.equal(snap.ok, true);
    if (!snap.ok) throw new Error("unreachable");
    const pubId = snap.data.publication.id;

    const sub = await service.requestDoubleOptInSubscription({
      email: "timeout-reader@example.com",
      locale: "en",
      publicationId: pubId,
      dispatchImmediately: true,
    });
    assert.equal(sub.ok, true);
    const token = extractTokenFromUrl(transport.sent[0]!.message.text);
    assert.equal((await service.confirmDoubleOptIn({ email: "timeout-reader@example.com", token })).ok, true);

    await service.enqueueCampaignForUser({
      actorUserId: "timeout-author",
      publicationId: pubId,
      issueNumber: 1,
      segment: "all",
      subject: "Timeout Test",
      markdownBody: "Hello",
      nowIso: "2026-12-25T11:00:00.000Z",
    });

    transport.enqueueRecipientBehavior("timeout-reader@example.com", {
      mode: "retryable_error",
      code: "PROVIDER_TIMEOUT",
      message: "Socket timed out after request body flushed",
    });

    const disp = await service.dispatchPendingForUser({
      actorUserId: "timeout-author",
      publicationId: pubId,
      nowIso: "2026-12-25T11:01:00.000Z",
    });
    assert.equal(disp.ok, true);
    if (!disp.ok) throw new Error("unreachable");
    assert.equal(disp.data.campaignDispatch.retryingCount, 1);
    assert.equal(disp.data.campaignDispatch.uncertainCount, 1);
    assert.equal(disp.data.campaignDispatch.errors[0]?.code, "PROVIDER_TIMEOUT_UNCERTAIN");
  } finally {
    db.close();
  }
});

test("PostgreSQL multi-tenant isolation: Publication A and B strict isolation (runs when TEST_DATABASE_URL is set)", async (t) => {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) {
    t.skip("TEST_DATABASE_URL is not set in local environment; runs in CI postgres-integration.");
    return;
  }
  const { createPostgresClient } = await import("./postgres.ts");
  const { runMigrations } = await import("./migrate.ts");
  const client = await createPostgresClient({ connectionString });
  const tag = Date.now();
  try {
    await runMigrations(client);
    const fakeTransport = new FakeNewsletterMailTransport();
    const service = new NewsletterStudioService({
      store: createPostgresNewsletterStore(client),
      studioStore: createPostgresNewsletterStudioStore(client),
      transport: fakeTransport,
      mailCapability: { enabled: true, provider: "resend", ready: true, reason: null },
      publicBaseUrl: "https://nowave.example",
      encryptionSecret: "pg-mt-test-secret",
    });

    const snapA = await service.getStudioSnapshotForUser({ actorUserId: `pg-mt-a-${tag}` });
    const snapB = await service.getStudioSnapshotForUser({ actorUserId: `pg-mt-b-${tag}` });
    assert.equal(snapA.ok, true);
    assert.equal(snapB.ok, true);
    if (!snapA.ok || !snapB.ok) throw new Error("unreachable");

    const pubA = snapA.data.publication.id;
    const pubB = snapB.data.publication.id;
    const emailA = `pg-mt-a-${tag}@example.com`;
    const emailB = `pg-mt-b-${tag}@example.com`;

    await service.requestDoubleOptInSubscription({
      email: emailA,
      locale: "en",
      publicationId: pubA,
      dispatchImmediately: false,
    });
    await service.requestDoubleOptInSubscription({
      email: emailB,
      locale: "en",
      publicationId: pubB,
      dispatchImmediately: true,
    });
    assert.equal(fakeTransport.sent.length, 1);
    assert.equal(fakeTransport.sent[0]!.message.to, emailB);

    const dispA = await service.dispatchPendingForUser({ actorUserId: `pg-mt-a-${tag}`, publicationId: pubA });
    assert.equal(dispA.ok, true);
    if (!dispA.ok) throw new Error("unreachable");
    assert.equal(dispA.data.optInDispatch.acceptedCount, 1);
    assert.equal(fakeTransport.sent.length, 2);
    assert.equal(fakeTransport.sent[1]!.message.to, emailA);

    const snapA2 = await service.getStudioSnapshotForUser({ actorUserId: `pg-mt-a-${tag}`, publicationId: pubA });
    const snapB2 = await service.getStudioSnapshotForUser({ actorUserId: `pg-mt-b-${tag}`, publicationId: pubB });
    assert.equal(snapA2.ok, true);
    assert.equal(snapB2.ok, true);
    if (!snapA2.ok || !snapB2.ok) throw new Error("unreachable");
    assert.deepEqual(snapA2.data.subscribers.map((s) => s.email), [emailA]);
    assert.deepEqual(snapB2.data.subscribers.map((s) => s.email), [emailB]);
  } finally {
    await client.end({ timeout: 5 });
  }
});
