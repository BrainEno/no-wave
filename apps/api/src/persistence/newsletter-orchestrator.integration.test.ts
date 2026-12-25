import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runMigrations } from './migrate.ts';
import { createPostgresClient } from './postgres.ts';
import { createSqliteClient, runSqliteMigrations } from './sqlite.ts';
import {
  createPostgresNewsletterStore,
  createSqliteNewsletterStore,
} from './newsletter-store.ts';
import { FakeNewsletterMailTransport } from '../application/newsletter-mail-transport.ts';
import { NewsletterOrchestratorService } from '../application/newsletter-orchestrator-service.ts';

async function withTempSqliteDb(
  fn: (dbPath: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'nw-newsletter-int-'));
  const dbPath = join(dir, 'newsletter.sqlite');
  try {
    const bootDb = createSqliteClient({ filename: dbPath });
    try {
      await runSqliteMigrations(bootDb);
    } finally {
      bootDb.close();
    }
    await fn(dbPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('1-2. subscribers, campaigns, and deliveries survive full process restart on real SQLite database', async () => {
  await withTempSqliteDb(async (dbPath) => {
    let campaignId = '';
    const transport1 = new FakeNewsletterMailTransport();

    // Process 1: subscribe, confirm, enqueue, drain
    {
      const db1 = createSqliteClient({ filename: dbPath });
      try {
        const svc1 = new NewsletterOrchestratorService({
          store: createSqliteNewsletterStore(db1),
          transport: transport1,
        });
        const sub = await svc1.requestSubscription({
          email: 'lin@nowave.press',
          locale: 'zh-CN',
          publicationId: 'no-wave-monthly',
          segments: ['poetry'],
          nowIso: '2026-12-25T10:00:00.000Z',
        });
        assert.equal(sub.ok, true);
        const confirmed = await svc1.confirmDoubleOptIn({
          email: 'lin@nowave.press',
          token: sub.data!.optInToken!,
          nowIso: '2026-12-25T10:01:00.000Z',
        });
        assert.equal(confirmed.ok, true);

        const enq = await svc1.enqueueIssueDispatch({
          publicationId: 'no-wave-monthly',
          issueNumber: 12,
          segment: 'poetry',
          subject: '冬日诗刊第12期',
          htmlBody: '<p>港口夜雨</p>',
          unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
          nowIso: '2026-12-25T10:02:00.000Z',
        });
        assert.equal(enq.ok, true);
        campaignId = enq.data!.campaignId;

        const drain = await svc1.drainOutboxBatch({
          workerId: 'worker-proc-1',
          nowIso: '2026-12-25T10:03:00.000Z',
        });
        assert.equal(drain.acceptedCount, 1);
      } finally {
        db1.close();
      }
    }

    // Process 2 (fresh SQLite connection simulating restart): verify state persisted
    {
      const db2 = createSqliteClient({ filename: dbPath });
      try {
        const svc2 = new NewsletterOrchestratorService({
          store: createSqliteNewsletterStore(db2),
          transport: new FakeNewsletterMailTransport(),
        });
        const subAfter = await svc2.getSubscriber('lin@nowave.press', 'no-wave-monthly');
        assert.equal(subAfter?.status, 'active');
        assert.deepEqual(subAfter?.segments, ['all', 'poetry']);

        const deliveries = await svc2.listDeliveriesForCampaign(campaignId);
        assert.equal(deliveries.length, 1);
        assert.equal(deliveries[0]?.status, 'accepted');
        assert.ok(deliveries[0]?.providerMessageId?.startsWith('fake_msg_'));
        assert.equal(await svc2.countPendingOutboxEvents(), 0);

        // Re-triggering same campaign after restart is strictly idempotent
        const replay = await svc2.enqueueIssueDispatch({
          publicationId: 'no-wave-monthly',
          issueNumber: 12,
          segment: 'poetry',
          subject: '冬日诗刊第12期',
          htmlBody: '<p>港口夜雨</p>',
          unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
          nowIso: '2026-12-25T10:05:00.000Z',
        });
        assert.equal(replay.ok, true);
        assert.equal(replay.data?.replayed, true);
        assert.equal(await svc2.countPendingOutboxEvents(), 0);
      } finally {
        db2.close();
      }
    }
  });
});

test('3. two concurrent workers against the same database never double-process an outbox task', async () => {
  await withTempSqliteDb(async (dbPath) => {
    const dbA = createSqliteClient({ filename: dbPath });
    const dbB = createSqliteClient({ filename: dbPath });
    try {
      const transportA = new FakeNewsletterMailTransport();
      const transportB = new FakeNewsletterMailTransport();
      const svcA = new NewsletterOrchestratorService({
        store: createSqliteNewsletterStore(dbA),
        transport: transportA,
      });
      const svcB = new NewsletterOrchestratorService({
        store: createSqliteNewsletterStore(dbB),
        transport: transportB,
      });

      for (const email of ['u1@example.org', 'u2@example.org', 'u3@example.org']) {
        const req = await svcA.requestSubscription({
          email,
          locale: 'en',
          publicationId: 'concurrent-pub',
          nowIso: '2026-12-25T10:00:00.000Z',
        });
        await svcA.confirmDoubleOptIn({
          email,
          token: req.data!.optInToken!,
          nowIso: '2026-12-25T10:01:00.000Z',
        });
      }

      const enq = await svcA.enqueueIssueDispatch({
        publicationId: 'concurrent-pub',
        issueNumber: 1,
        segment: 'all',
        subject: 'Concurrent Issue',
        htmlBody: '<p>Body</p>',
        unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
        nowIso: '2026-12-25T10:02:00.000Z',
      });
      assert.equal(enq.data?.queuedCount, 3);

      const [resA, resB] = await Promise.all([
        svcA.drainOutboxBatch({ workerId: 'worker-A', limit: 2, nowIso: '2026-12-25T10:03:00.000Z' }),
        svcB.drainOutboxBatch({ workerId: 'worker-B', limit: 2, nowIso: '2026-12-25T10:03:00.000Z' }),
      ]);

      assert.equal(resA.acceptedCount + resB.acceptedCount, 3);
      const sentRecipients = [
        ...transportA.sent.map((s) => s.message.to),
        ...transportB.sent.map((s) => s.message.to),
      ];
      assert.equal(sentRecipients.length, 3);
      assert.equal(new Set(sentRecipients).size, 3, 'every recipient must be sent at most once');
    } finally {
      dbA.close();
      dbB.close();
    }
  });
});

test('4-5. expired token is rejected, and two concurrent opt-in confirmations succeed exactly once', async () => {
  await withTempSqliteDb(async (dbPath) => {
    const dbA = createSqliteClient({ filename: dbPath });
    const dbB = createSqliteClient({ filename: dbPath });
    try {
      const svcA = new NewsletterOrchestratorService({
        store: createSqliteNewsletterStore(dbA),
        optInTtlMs: 60_000, // 1 minute TTL
      });
      const svcB = new NewsletterOrchestratorService({
        store: createSqliteNewsletterStore(dbB),
        optInTtlMs: 60_000,
      });

      // Expired token test
      const expReq = await svcA.requestSubscription({
        email: 'expired@example.org',
        locale: 'en',
        nowIso: '2026-12-25T10:00:00.000Z',
      });
      const expConfirm = await svcA.confirmDoubleOptIn({
        email: 'expired@example.org',
        token: expReq.data!.optInToken!,
        nowIso: '2026-12-25T10:02:00.000Z', // past 60s TTL
      });
      assert.equal(expConfirm.ok, false);
      assert.equal(expConfirm.errorCode, 'TOKEN_EXPIRED');

      // Concurrent confirmation race test
      const raceReq = await svcA.requestSubscription({
        email: 'race@example.org',
        locale: 'en',
        nowIso: '2026-12-25T10:00:00.000Z',
      });
      const token = raceReq.data!.optInToken!;
      const [c1, c2] = await Promise.all([
        svcA.confirmDoubleOptIn({ email: 'race@example.org', token, nowIso: '2026-12-25T10:00:10.000Z' }),
        svcB.confirmDoubleOptIn({ email: 'race@example.org', token, nowIso: '2026-12-25T10:00:10.000Z' }),
      ]);
      const okCount = [c1, c2].filter((r) => r.ok).length;
      const failCount = [c1, c2].filter((r) => !r.ok).length;
      assert.equal(okCount, 1, 'exactly one concurrent confirmation must succeed');
      assert.equal(failCount, 1, 'the competing confirmation must be rejected');
    } finally {
      dbA.close();
      dbB.close();
    }
  });
});

test('6-7. provider timeout retries safely with backoff and permanent rejection records failed state', async () => {
  await withTempSqliteDb(async (dbPath) => {
    const db = createSqliteClient({ filename: dbPath });
    try {
      const transport = new FakeNewsletterMailTransport();
      const svc = new NewsletterOrchestratorService({
        store: createSqliteNewsletterStore(db),
        transport,
      });

      const sub1 = await svc.requestSubscription({ email: 'retry@example.org', locale: 'en', publicationId: 'retry-pub', nowIso: '2026-12-25T10:00:00.000Z' });
      await svc.confirmDoubleOptIn({ email: 'retry@example.org', token: sub1.data!.optInToken!, nowIso: '2026-12-25T10:00:10.000Z' });
      const sub2 = await svc.requestSubscription({ email: 'reject@example.org', locale: 'en', publicationId: 'retry-pub', nowIso: '2026-12-25T10:00:00.000Z' });
      await svc.confirmDoubleOptIn({ email: 'reject@example.org', token: sub2.data!.optInToken!, nowIso: '2026-12-25T10:00:10.000Z' });

      transport.enqueueRecipientBehavior('retry@example.org', {
        mode: 'retryable_error',
        code: 'PROVIDER_TIMEOUT',
        message: 'Upstream mail provider timed out',
      });
      transport.enqueueRecipientBehavior('retry@example.org', { mode: 'accept' });
      transport.enqueueRecipientBehavior('reject@example.org', {
        mode: 'permanent_error',
        code: 'INVALID_RECIPIENT',
        message: 'Recipient domain rejected permanently',
      });

      const enq = await svc.enqueueIssueDispatch({
        publicationId: 'retry-pub',
        issueNumber: 2,
        segment: 'all',
        subject: 'Retry Test',
        htmlBody: '<p>Test</p>',
        unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
        nowIso: '2026-12-25T10:01:00.000Z',
      });

      // Attempt 1: retry@ times out (retrying), reject@ fails permanently (failed)
      const firstDrain = await svc.drainOutboxBatch({
        workerId: 'w1',
        baseBackoffMs: 30_000,
        nowIso: '2026-12-25T10:02:00.000Z',
      });
      assert.equal(firstDrain.retryingCount, 1);
      assert.equal(firstDrain.failedCount, 1);

      const midDeliveries = await svc.listDeliveriesForCampaign(enq.data!.campaignId);
      assert.equal(midDeliveries.find((d) => d.recipientEmail === 'retry@example.org')?.status, 'retrying');
      assert.equal(midDeliveries.find((d) => d.recipientEmail === 'reject@example.org')?.status, 'failed');

      // Before backoff expires, nothing is claimed
      const earlyDrain = await svc.drainOutboxBatch({
        workerId: 'w1',
        nowIso: '2026-12-25T10:02:10.000Z',
      });
      assert.equal(earlyDrain.claimedCount, 0);

      // After backoff expires, retry@ is claimed and accepted
      const secondDrain = await svc.drainOutboxBatch({
        workerId: 'w2',
        nowIso: '2026-12-25T10:03:00.000Z',
      });
      assert.equal(secondDrain.acceptedCount, 1);

      const finalDeliveries = await svc.listDeliveriesForCampaign(enq.data!.campaignId);
      assert.equal(finalDeliveries.find((d) => d.recipientEmail === 'retry@example.org')?.status, 'accepted');
      assert.equal(finalDeliveries.find((d) => d.recipientEmail === 'retry@example.org')?.attemptCount, 2);
    } finally {
      db.close();
    }
  });
});

test('8-10. RFC 8058 one-click unsubscribe and suppression survive restart, and duplicate webhooks are idempotent', async () => {
  await withTempSqliteDb(async (dbPath) => {
    let unsubToken = '';
    let providerMessageId = '';
    let campaignId = '';

    // Process 1: send issue, extract RFC 8058 unsubscribe token, process delivered & duplicate webhook, unsubscribe
    {
      const db1 = createSqliteClient({ filename: dbPath });
      try {
        const transport = new FakeNewsletterMailTransport();
        const svc = new NewsletterOrchestratorService({
          store: createSqliteNewsletterStore(db1),
          transport,
        });

        const req = await svc.requestSubscription({ email: 'reader@example.org', locale: 'zh-CN', publicationId: 'unsub-pub', nowIso: '2026-12-25T10:00:00.000Z' });
        await svc.confirmDoubleOptIn({ email: 'reader@example.org', token: req.data!.optInToken!, nowIso: '2026-12-25T10:00:10.000Z' });

        const enq = await svc.enqueueIssueDispatch({
          publicationId: 'unsub-pub',
          issueNumber: 1,
          segment: 'all',
          subject: 'Issue 1',
          htmlBody: '<p>Hello</p>',
          unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
          nowIso: '2026-12-25T10:01:00.000Z',
        });
        campaignId = enq.data!.campaignId;
        await svc.drainOutboxBatch({ workerId: 'w1', nowIso: '2026-12-25T10:01:10.000Z' });

        assert.equal(transport.sent.length, 1);
        const sentMsg = transport.sent[0]!;
        assert.equal(sentMsg.message.listUnsubscribePost, 'List-Unsubscribe=One-Click');
        const unsubUrl = new URL(sentMsg.message.listUnsubscribeUrl);
        unsubToken = unsubUrl.searchParams.get('token') ?? '';
        assert.ok(unsubToken.length >= 43);
        providerMessageId = sentMsg.messageId;

        // Delivered webhook transitions accepted -> delivered
        const wh1 = await svc.processProviderWebhook({
          providerKind: 'fake',
          providerEventId: 'wh-evt-100',
          providerMessageId,
          eventType: 'delivered',
          recipientEmail: 'reader@example.org',
          payload: { status: 'delivered' },
          nowIso: '2026-12-25T10:02:00.000Z',
        });
        assert.equal(wh1.data?.duplicate, false);
        assert.equal(wh1.data?.deliveryUpdated, true);

        // Duplicate webhook is ignored idempotently
        const whDup = await svc.processProviderWebhook({
          providerKind: 'fake',
          providerEventId: 'wh-evt-100',
          providerMessageId,
          eventType: 'delivered',
          recipientEmail: 'reader@example.org',
          payload: { status: 'delivered' },
          nowIso: '2026-12-25T10:02:05.000Z',
        });
        assert.equal(whDup.data?.duplicate, true);
        assert.equal(whDup.data?.deliveryUpdated, false);

        // One-click unsubscribe without login (idempotent on repeat)
        const u1 = await svc.unsubscribeByToken({ token: unsubToken, nowIso: '2026-12-25T10:03:00.000Z' });
        assert.equal(u1.ok, true);
        assert.equal(u1.data?.alreadySuppressed, false);

        const u2 = await svc.unsubscribeByToken({ token: unsubToken, nowIso: '2026-12-25T10:03:10.000Z' });
        assert.equal(u2.ok, true);
        assert.equal(u2.data?.alreadySuppressed, true);
      } finally {
        db1.close();
      }
    }

    // Process 2 (after restart): suppression persists, silent resubscription blocked, new issue skips unsubscribed address
    {
      const db2 = createSqliteClient({ filename: dbPath });
      try {
        const transport2 = new FakeNewsletterMailTransport();
        const svc2 = new NewsletterOrchestratorService({
          store: createSqliteNewsletterStore(db2),
          transport: transport2,
        });

        // RFC 8058 unsubscribe is strictly publication-scoped: does NOT write global suppression
        const supp = await svc2.getSuppression('reader@example.org');
        assert.equal(supp, null);

        const subAfterUnsub = await svc2.getSubscriber('reader@example.org', 'unsub-pub');
        assert.equal(subAfterUnsub?.status, 'unsubscribed');

        const deliveries = await svc2.listDeliveriesForCampaign(campaignId);
        assert.equal(deliveries[0]?.status, 'delivered');

        // Normal subscription flow MUST NOT silently reactivate unsubscribed address in the same publication
        const resub = await svc2.requestSubscription({
          email: 'reader@example.org',
          publicationId: 'unsub-pub',
          locale: 'zh-CN',
          nowIso: '2026-12-25T11:00:00.000Z',
        });
        assert.equal(resub.ok, false);
        assert.equal(resub.errorCode, 'EMAIL_SUPPRESSED');

        // Subscribing the same email to an independent publication STILL succeeds
        const otherPubSub = await svc2.requestSubscription({
          email: 'reader@example.org',
          publicationId: 'other-pub',
          locale: 'zh-CN',
          nowIso: '2026-12-25T11:01:00.000Z',
        });
        assert.equal(otherPubSub.ok, true);
        assert.equal(otherPubSub.data?.subscriber.status, 'pending_opt_in');

        // Future issue must NOT send to unsubscribed address
        const nextIssue = await svc2.enqueueIssueDispatch({
          publicationId: 'unsub-pub',
          issueNumber: 2,
          segment: 'all',
          subject: 'Issue 2',
          htmlBody: '<p>Next</p>',
          unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
          nowIso: '2026-12-25T11:05:00.000Z',
        });
        assert.equal(nextIssue.ok, false); // 0 eligible recipients -> EMPTY_RECIPIENT_SET
        assert.equal(transport2.sent.length, 0);
      } finally {
        db2.close();
      }
    }
  });
});

const postgresSkip = process.env.TEST_DATABASE_URL
  ? false
  : 'Set TEST_DATABASE_URL to run PostgreSQL newsletter integration tests.';

test(
  'PostgreSQL: full durable newsletter lifecycle, FOR UPDATE SKIP LOCKED leasing, and webhook idempotency',
  { skip: postgresSkip },
  async () => {
    const sql = await createPostgresClient({ connectionString: process.env.TEST_DATABASE_URL! });
    const runTag = randomUUID().slice(0, 8);
    const email = `pg-${runTag}@example.org`;
    const pubId = `pg-pub-${runTag}`;
    try {
      await runMigrations(sql);
      const transport = new FakeNewsletterMailTransport();
      const svc = new NewsletterOrchestratorService({
        store: createPostgresNewsletterStore(sql),
        transport,
      });

      const sub = await svc.requestSubscription({
        email,
        locale: 'en',
        publicationId: pubId,
        segments: [`seg-${runTag}`],
        nowIso: '2026-12-25T12:00:00.000Z',
      });
      assert.equal(sub.ok, true);

      const confirmed = await svc.confirmDoubleOptIn({
        email,
        token: sub.data!.optInToken!,
        nowIso: '2026-12-25T12:01:00.000Z',
      });
      assert.equal(confirmed.ok, true);

      const enq = await svc.enqueueIssueDispatch({
        publicationId: pubId,
        issueNumber: 1,
        segment: `seg-${runTag}`,
        subject: 'PG Integration Issue',
        htmlBody: '<p>PostgreSQL durable outbox</p>',
        unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
        nowIso: '2026-12-25T12:02:00.000Z',
      });
      assert.equal(enq.ok, true);
      assert.equal(enq.data?.queuedCount, 1);

      const [w1, w2] = await Promise.all([
        svc.drainOutboxBatch({ workerId: `pg-w1-${runTag}`, nowIso: '2026-12-25T12:03:00.000Z' }),
        svc.drainOutboxBatch({ workerId: `pg-w2-${runTag}`, nowIso: '2026-12-25T12:03:00.000Z' }),
      ]);
      assert.equal(w1.acceptedCount + w2.acceptedCount, 1);

      const msgId = transport.sent[0]!.messageId;
      const wh1 = await svc.processProviderWebhook({
        providerKind: 'fake',
        providerEventId: `pg-wh-${runTag}`,
        providerMessageId: msgId,
        eventType: 'delivered',
        recipientEmail: email,
        payload: { ok: true },
        nowIso: '2026-12-25T12:04:00.000Z',
      });
      assert.equal(wh1.data?.duplicate, false);
      assert.equal(wh1.data?.deliveryUpdated, true);

      const deliveries = await svc.listDeliveriesForCampaign(enq.data!.campaignId);
      assert.equal(deliveries[0]?.status, 'delivered');
    } finally {
      await sql.unsafe('DELETE FROM newsletter_campaigns WHERE publication_id = $1', [pubId]);
      await sql.unsafe('DELETE FROM newsletter_subscribers WHERE email = $1', [email]);
      await sql.unsafe('DELETE FROM newsletter_suppressions WHERE email = $1', [email]);
      await sql.unsafe('DELETE FROM newsletter_provider_events WHERE recipient_email = $1', [email]);
      await sql.unsafe("DELETE FROM newsletter_idempotency_records WHERE idempotency_key LIKE $1", [`${pubId}:%`]);
      await sql.end({ timeout: 5 });
    }
  },
);
