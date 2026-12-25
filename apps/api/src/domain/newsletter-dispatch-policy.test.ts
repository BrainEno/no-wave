import assert from 'node:assert/strict';
import test from 'node:test';
import { NewsletterObservabilityCollector } from '../infrastructure/newsletter-observability.ts';
import {
  buildNewsletterIdempotencyKey,
  evaluateNewsletterDispatchGate,
} from './newsletter-dispatch-policy.ts';

test('buildNewsletterIdempotencyKey is deterministic across casing and whitespace', () => {
  const k1 = buildNewsletterIdempotencyKey('NoWave', 12, 'Active_Core');
  const k2 = buildNewsletterIdempotencyKey(' nowave ', 12, 'active_core');
  assert.equal(k1, k2);
  assert.ok(k1.startsWith('nw_nl_'));
});

test('evaluateNewsletterDispatchGate batches healthy sends and blocks circuit-open metrics', () => {
  const allowed = evaluateNewsletterDispatchGate({
    publicationId: 'nowave',
    issueNumber: 12,
    segment: 'all',
    recipientCount: 600,
    recentHardBounceRate: 0.008,
    recentComplaintRate: 0.0005,
    hasValidUnsubscribeUrl: true,
    htmlByteLength: 42_000,
    maxBatchSize: 250,
    maxRecipientsPerMinute: 500,
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.batches.length, 3);
  assert.deepEqual(
    allowed.batches.map((b) => b.size),
    [250, 250, 100],
  );

  const blocked = evaluateNewsletterDispatchGate({
    publicationId: 'nowave',
    issueNumber: 12,
    segment: 'all',
    recipientCount: 600,
    recentHardBounceRate: 0.06,
    recentComplaintRate: 0.004,
    hasValidUnsubscribeUrl: false,
    htmlByteLength: 42_000,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.blockReasons.length, 3);
});

test('NewsletterObservabilityCollector computes rates and formats Prometheus metrics', () => {
  const col = new NewsletterObservabilityCollector();
  col.recordDeliveryEvent('sent', 1000);
  col.recordDeliveryEvent('delivered', 980);
  col.recordDeliveryEvent('hard_bounce', 20);
  col.recordDeliveryEvent('complaint', 1);
  col.recordCircuitBreakerTrip();
  col.recordCalendarExport();

  const snap = col.snapshot();
  assert.equal(snap.hardBounceRate, 0.02);
  assert.equal(snap.circuitBreakerTrips, 1);

  const prom = col.toPrometheusText();
  assert.ok(prom.includes('nowave_newsletter_delivery_events_total{kind="sent"} 1000'));
  assert.ok(prom.includes('nowave_newsletter_hard_bounce_rate 0.02'));
  assert.ok(prom.includes('nowave_editorial_calendar_ics_exports_total 1'));
});
