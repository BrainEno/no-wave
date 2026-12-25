import assert from 'node:assert/strict';
import test from 'node:test';
import { NewsletterOrchestratorService } from './newsletter-orchestrator-service.ts';

test('enforces double opt-in, suppression list, and per-recipient idempotency across retries', () => {
  const service = new NewsletterOrchestratorService();

  const req1 = service.requestSubscription({
    email: 'reader1@example.com',
    locale: 'zh-CN',
    segments: ['all', 'winter-issue'],
    nowIso: '2026-12-01T00:00:00Z',
  });
  assert.equal(req1.ok, true);
  assert.equal(req1.data?.status, 'pending_opt_in');

  // Wrong token rejected
  const badConfirm = service.confirmDoubleOptIn({
    email: 'reader1@example.com',
    token: 'wrong-token',
    nowIso: '2026-12-01T00:05:00Z',
  });
  assert.equal(badConfirm.ok, false);
  assert.equal(badConfirm.errorCode, 'INVALID_OPT_IN_TOKEN');

  // Correct token activates subscriber
  const confirmed = service.confirmDoubleOptIn({
    email: 'reader1@example.com',
    token: req1.data!.optInToken,
    nowIso: '2026-12-01T00:06:00Z',
  });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.data?.status, 'active');

  // Second subscriber confirmed then unsubscribed
  const req2 = service.requestSubscription({
    email: 'reader2@example.com',
    locale: 'en',
    segments: ['winter-issue'],
    nowIso: '2026-12-01T00:10:00Z',
  });
  service.confirmDoubleOptIn({
    email: 'reader2@example.com',
    token: req2.data!.optInToken,
    nowIso: '2026-12-01T00:11:00Z',
  });
  service.recordDeliveryFeedback({
    email: 'reader2@example.com',
    event: 'unsubscribe',
    nowIso: '2026-12-02T00:00:00Z',
  });

  // First dispatch sends to active reader1 and suppresses reader2
  const firstSend = service.dispatchIssue({
    publicationId: 'no-wave',
    issueNumber: 12,
    segment: 'winter-issue',
    subject: '无浪潮 第十二期 · 冬港',
    htmlBody: '<html><body><h1>冬港</h1><p>本期选辑上线。</p></body></html>',
    unsubscribeBaseUrl: 'https://no-wave.example/unsubscribe',
    nowIso: '2026-12-10T08:00:00Z',
  });
  assert.equal(firstSend.ok, true);
  assert.equal(firstSend.data?.newlySentCount, 1);
  assert.equal(firstSend.data?.suppressedCount, 1);
  assert.equal(firstSend.data?.skippedAlreadySentCount, 0);

  // Retry of the exact same issue skips already-sent recipients
  const retrySend = service.dispatchIssue({
    publicationId: 'no-wave',
    issueNumber: 12,
    segment: 'winter-issue',
    subject: '无浪潮 第十二期 · 冬港',
    htmlBody: '<html><body><h1>冬港</h1><p>本期选辑上线。</p></body></html>',
    unsubscribeBaseUrl: 'https://no-wave.example/unsubscribe',
    nowIso: '2026-12-10T08:05:00Z',
  });
  assert.equal(retrySend.ok, true);
  assert.equal(retrySend.data?.newlySentCount, 0);
  assert.equal(retrySend.data?.skippedAlreadySentCount, 1);
});

test('trips deliverability circuit breaker when hard bounce or complaint rate breaches threshold', () => {
  const service = new NewsletterOrchestratorService();

  for (let i = 1; i <= 4; i += 1) {
    const req = service.requestSubscription({
      email: `user${i}@example.com`,
      locale: 'zh-CN',
      segments: ['all'],
      nowIso: '2026-12-01T00:00:00Z',
    });
    service.confirmDoubleOptIn({
      email: `user${i}@example.com`,
      token: req.data!.optInToken,
      nowIso: '2026-12-01T00:01:00Z',
    });
  }

  // Issue 1 sends to 4 subscribers
  const issue1 = service.dispatchIssue({
    publicationId: 'no-wave',
    issueNumber: 1,
    segment: 'all',
    subject: 'Issue 1',
    htmlBody: '<html><body>Issue 1</body></html>',
    unsubscribeBaseUrl: 'https://no-wave.example/unsubscribe',
    nowIso: '2026-12-02T00:00:00Z',
  });
  assert.equal(issue1.ok, true);

  // 1 of 4 hard bounces => 25% >= 5% breaker threshold
  service.recordDeliveryFeedback({
    email: 'user1@example.com',
    event: 'hard_bounce',
    nowIso: '2026-12-02T00:10:00Z',
  });

  // Suppressed email cannot re-subscribe silently
  const blockedResub = service.requestSubscription({
    email: 'user1@example.com',
    locale: 'zh-CN',
    nowIso: '2026-12-03T00:00:00Z',
  });
  assert.equal(blockedResub.ok, false);
  assert.equal(blockedResub.errorCode, 'EMAIL_SUPPRESSED');

  // Issue 2 is blocked by circuit breaker and increments breaker trip metric
  const issue2 = service.dispatchIssue({
    publicationId: 'no-wave',
    issueNumber: 2,
    segment: 'all',
    subject: 'Issue 2',
    htmlBody: '<html><body>Issue 2</body></html>',
    unsubscribeBaseUrl: 'https://no-wave.example/unsubscribe',
    nowIso: '2026-12-05T00:00:00Z',
  });
  assert.equal(issue2.ok, false);
  assert.equal(issue2.errorCode, 'DISPATCH_GATE_BLOCKED');

  const snap = service.getMetricsSnapshot();
  assert.equal(snap.circuitBreakerTrips, 1);
  assert.ok(service.renderPrometheusMetrics().includes('nowave_newsletter_circuit_breaker_trips_total 1'));
});
