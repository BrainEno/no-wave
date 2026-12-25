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
} from "../application/newsletter-mail-transport.ts";
import { NewsletterStudioService } from "../application/newsletter-studio-service.ts";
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
