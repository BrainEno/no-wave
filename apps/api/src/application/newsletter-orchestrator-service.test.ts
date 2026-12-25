import assert from 'node:assert/strict';
import test from 'node:test';
import { createSqliteClient, runSqliteMigrations } from '../persistence/sqlite.ts';
import { createSqliteNewsletterStore } from '../persistence/newsletter-store.ts';
import { FakeNewsletterMailTransport } from './newsletter-mail-transport.ts';
import {
  NewsletterOrchestratorService,
  generateCryptographicToken,
  hashNewsletterToken,
} from './newsletter-orchestrator-service.ts';

async function createHarness(withFakeTransport = true) {
  const db = createSqliteClient({ filename: ':memory:' });
  await runSqliteMigrations(db);
  const store = createSqliteNewsletterStore(db);
  const transport = withFakeTransport ? new FakeNewsletterMailTransport() : undefined;
  const service = new NewsletterOrchestratorService({ store, transport });
  return { db, store, transport, service };
}

test('cryptographic double opt-in generates high-entropy unpredictable tokens and stores only SHA-256 hashes', async () => {
  const { db, service } = await createHarness();
  try {
    const t1 = generateCryptographicToken();
    const t2 = generateCryptographicToken();
    assert.notEqual(t1, t2);
    assert.ok(t1.length >= 43, '256-bit base64url token must be at least 43 chars');

    const req = await service.requestSubscription({
      email: 'Reader@NoWave.Press',
      locale: 'zh-CN',
      segments: ['essays'],
      nowIso: '2026-12-25T08:00:00.000Z',
    });
    assert.equal(req.ok, true);
    assert.equal(req.data?.subscriber.status, 'pending_opt_in');
    const rawToken = req.data!.optInToken!;
    assert.ok(rawToken.length >= 43);

    // Verify raw token is NOT stored in DB, only its SHA-256 hash
    const tokenRows = db.prepare('SELECT token_hash FROM newsletter_subscription_tokens').all();
    assert.equal(tokenRows.length, 1);
    assert.notEqual(String(tokenRows[0]?.token_hash), rawToken);
    assert.equal(String(tokenRows[0]?.token_hash), hashNewsletterToken(rawToken));

    // Wrong token rejected
    const bad = await service.confirmDoubleOptIn({
      email: 'reader@nowave.press',
      token: 'wrong-token-value-1234567890',
      nowIso: '2026-12-25T08:05:00.000Z',
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.errorCode, 'INVALID_OPT_IN_TOKEN');

    // Correct token confirms once
    const good = await service.confirmDoubleOptIn({
      email: 'reader@nowave.press',
      token: rawToken,
      nowIso: '2026-12-25T08:06:00.000Z',
    });
    assert.equal(good.ok, true);
    assert.equal(good.data?.status, 'active');

    // Replaying same token is rejected
    const replay = await service.confirmDoubleOptIn({
      email: 'reader@nowave.press',
      token: rawToken,
      nowIso: '2026-12-25T08:07:00.000Z',
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.errorCode, 'TOKEN_ALREADY_USED');
  } finally {
    db.close();
  }
});

test('enqueueing separates queued from accepted/delivered and unconfigured transport fails closed without faking sends', async () => {
  const { db, service } = await createHarness(false);
  try {
    const req = await service.requestSubscription({
      email: 'alice@example.org',
      locale: 'en',
      publicationId: 'nowave-weekly',
      nowIso: '2026-12-25T08:00:00.000Z',
    });
    await service.confirmDoubleOptIn({
      email: 'alice@example.org',
      token: req.data!.optInToken!,
      nowIso: '2026-12-25T08:01:00.000Z',
    });

    const queued = await service.enqueueIssueDispatch({
      publicationId: 'nowave-weekly',
      issueNumber: 1,
      segment: 'all',
      subject: 'Issue #1',
      htmlBody: '<p>Hello literary world</p>',
      unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
      nowIso: '2026-12-25T09:00:00.000Z',
    });
    assert.equal(queued.ok, true);
    assert.equal(queued.data?.queuedCount, 1);

    // Enqueueing must NOT mark delivery as accepted or delivered
    const beforeDrain = await service.listDeliveriesForCampaign(queued.data!.campaignId);
    assert.equal(beforeDrain.length, 1);
    assert.equal(beforeDrain[0]?.status, 'queued');

    // Without a configured mail provider, drain MUST fail closed with MAIL_PROVIDER_NOT_CONFIGURED
    const drain = await service.drainOutboxBatch({
      workerId: 'worker-unconfigured',
      nowIso: '2026-12-25T09:01:00.000Z',
    });
    assert.equal(drain.acceptedCount, 0);
    assert.equal(drain.failedCount, 1);
    assert.equal(drain.errors[0]?.code, 'MAIL_PROVIDER_NOT_CONFIGURED');

    const afterDrain = await service.listDeliveriesForCampaign(queued.data!.campaignId);
    assert.equal(afterDrain[0]?.status, 'failed');
    assert.equal(afterDrain[0]?.lastErrorCode, 'MAIL_PROVIDER_NOT_CONFIGURED');
  } finally {
    db.close();
  }
});

test('deliverability circuit breaker blocks dispatch when complaint threshold is exceeded', async () => {
  const { db, service } = await createHarness(true);
  try {
    for (let i = 0; i < 10; i += 1) {
      await service.processProviderWebhook({
        providerKind: 'fake',
        providerEventId: `evt-del-${i}`,
        providerMessageId: null,
        eventType: 'delivered',
        recipientEmail: `ok${i}@example.org`,
        payload: {},
        nowIso: '2026-12-25T08:00:00.000Z',
      });
    }
    await service.processProviderWebhook({
      providerKind: 'fake',
      providerEventId: 'evt-comp-1',
      providerMessageId: null,
      eventType: 'complaint',
      recipientEmail: 'complainer@example.org',
      payload: {},
      nowIso: '2026-12-25T08:01:00.000Z',
    });

    const req = await service.requestSubscription({
      email: 'healthy@example.org',
      locale: 'zh-CN',
      publicationId: 'nowave-weekly',
      nowIso: '2026-12-25T08:02:00.000Z',
    });
    await service.confirmDoubleOptIn({
      email: 'healthy@example.org',
      token: req.data!.optInToken!,
      nowIso: '2026-12-25T08:03:00.000Z',
    });

    const blocked = await service.enqueueIssueDispatch({
      publicationId: 'nowave-weekly',
      issueNumber: 9,
      segment: 'all',
      subject: 'Issue #9',
      htmlBody: '<p>Draft</p>',
      unsubscribeBaseUrl: 'https://nowave.press/api/v1/newsletter/unsubscribe',
      nowIso: '2026-12-25T09:00:00.000Z',
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'COMPLAINT_CIRCUIT_OPEN');
    assert.equal(service.getMetricsSnapshot().circuitBreakerTrips, 1);
  } finally {
    db.close();
  }
});
