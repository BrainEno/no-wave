import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifySubscriberSegment,
  computeCohortRetentionMatrix,
  evaluateDeliverabilityHealth,
  summarizeSubscriberSegments,
  type IssueDeliveryStats,
  type SubscriberRecord,
} from './subscriber-analytics.ts';

const NOW_MS = Date.parse('2026-12-25T00:00:00Z');

const SUBSCRIBERS: SubscriberRecord[] = [
  {
    id: 's1',
    subscribedAt: '2026-09-01T00:00:00Z',
    status: 'active',
    emailsReceived90d: 10,
    opens90d: 8,
    clicks90d: 4,
    lastEngagedAt: '2026-12-20T00:00:00Z',
    activeMonths: ['2026-09', '2026-10', '2026-11', '2026-12'],
  },
  {
    id: 's2',
    subscribedAt: '2026-12-15T00:00:00Z',
    status: 'active',
    emailsReceived90d: 2,
    opens90d: 1,
    clicks90d: 0,
    lastEngagedAt: '2026-12-18T00:00:00Z',
    activeMonths: ['2026-12'],
  },
  {
    id: 's3',
    subscribedAt: '2026-09-10T00:00:00Z',
    status: 'active',
    emailsReceived90d: 10,
    opens90d: 0,
    clicks90d: 0,
    lastEngagedAt: '2026-07-01T00:00:00Z',
    activeMonths: ['2026-09'],
  },
  {
    id: 's4',
    subscribedAt: '2026-09-12T00:00:00Z',
    status: 'bounced_hard',
    emailsReceived90d: 4,
    opens90d: 0,
    clicks90d: 0,
  },
];

test('classifySubscriberSegment and summarizeSubscriberSegments bucket subscribers accurately', () => {
  assert.equal(classifySubscriberSegment(SUBSCRIBERS[0], NOW_MS), 'active_core');
  assert.equal(classifySubscriberSegment(SUBSCRIBERS[1], NOW_MS), 'new_reader');
  assert.equal(classifySubscriberSegment(SUBSCRIBERS[2], NOW_MS), 'dormant');
  assert.equal(classifySubscriberSegment(SUBSCRIBERS[3], NOW_MS), 'suppressed');

  const summary = summarizeSubscriberSegments(SUBSCRIBERS, NOW_MS);
  const core = summary.find((s) => s.segment === 'active_core');
  assert.equal(core?.count, 1);
  assert.equal(core?.sharePercent, 25);
});

test('computeCohortRetentionMatrix computes monthly retention percentages', () => {
  const matrix = computeCohortRetentionMatrix(SUBSCRIBERS, 4);
  const sep = matrix.find((r) => r.cohortMonth === '2026-09');
  assert.ok(sep);
  assert.equal(sep.cohortSize, 3);
  assert.equal(sep.retentionByOffset[0], 100);
  assert.equal(sep.retentionByOffset[1], 33.3);
});

test('evaluateDeliverabilityHealth triggers circuit_open on excessive complaints or hard bounces', () => {
  const healthyIssues: IssueDeliveryStats[] = [
    {
      issueId: 'i1',
      issueTitle: 'Issue 11',
      sentAt: '2026-12-01T00:00:00Z',
      sent: 1000,
      delivered: 990,
      opened: 520,
      clicked: 140,
      hardBounced: 5,
      softBounced: 5,
      spamComplaints: 0,
      unsubscribed: 3,
    },
  ];
  const ok = evaluateDeliverabilityHealth(healthyIssues);
  assert.equal(ok.grade, 'healthy');
  assert.equal(ok.alerts.length, 0);

  const badIssues: IssueDeliveryStats[] = [
    {
      ...healthyIssues[0],
      spamComplaints: 5, // 0.5% > 0.3%
      hardBounced: 60, // 6% > 5%
    },
  ];
  const tripped = evaluateDeliverabilityHealth(badIssues);
  assert.equal(tripped.grade, 'circuit_open');
  assert.equal(tripped.alerts.length, 2);
});
