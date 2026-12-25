/**
 * Subscriber Lifecycle Analytics, Cohort Retention & Deliverability Health Engine.
 *
 * Computes:
 * - Deterministic subscriber lifecycle segmentation (active_core, casual,
 *   new_reader, at_risk, dormant, suppressed)
 * - Monthly cohort retention matrix (M+0 .. M+5)
 * - Issue engagement funnel (sent -> delivered -> opened -> clicked -> unsubscribed)
 * - Bulk-sender deliverability health grader aligned with Gmail/Yahoo thresholds
 *   (complaint rate >= 0.3% critical, hard bounce >= 5% critical)
 */

export type SubscriberSegment =
  | 'active_core'
  | 'casual'
  | 'new_reader'
  | 'at_risk'
  | 'dormant'
  | 'suppressed';

export interface SubscriberRecord {
  id: string;
  subscribedAt: string; // ISO-8601
  status: 'active' | 'unsubscribed' | 'bounced_hard' | 'complained';
  emailsReceived90d: number;
  opens90d: number;
  clicks90d: number;
  lastEngagedAt?: string;
  activeMonths?: string[]; // YYYY-MM months with >=1 open/click
}

export interface IssueDeliveryStats {
  issueId: string;
  issueTitle: string;
  sentAt: string;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  hardBounced: number;
  softBounced: number;
  spamComplaints: number;
  unsubscribed: number;
}

export interface SegmentSummary {
  segment: SubscriberSegment;
  count: number;
  sharePercent: number;
}

export interface CohortRetentionRow {
  cohortMonth: string; // YYYY-MM
  cohortSize: number;
  retentionByOffset: number[]; // M+0 .. M+5 percentages (0..100)
}

export interface DeliverabilityHealthReport {
  grade: 'healthy' | 'warning' | 'circuit_open';
  deliveryRate: number;
  openRate: number;
  clickRate: number;
  clickToOpenRate: number;
  hardBounceRate: number;
  complaintRate: number;
  unsubscribeRate: number;
  alerts: string[];
}

const DAY_MS = 86_400_000;

export function classifySubscriberSegment(
  sub: SubscriberRecord,
  referenceNowMs: number,
): SubscriberSegment {
  if (sub.status !== 'active') return 'suppressed';

  const joinedMs = Date.parse(sub.subscribedAt);
  const ageDays = Number.isFinite(joinedMs) ? Math.max(0, (referenceNowMs - joinedMs) / DAY_MS) : 999;
  if (ageDays <= 30 && sub.emailsReceived90d <= 3) {
    return 'new_reader';
  }

  const lastMs = sub.lastEngagedAt ? Date.parse(sub.lastEngagedAt) : NaN;
  const daysSinceEngaged = Number.isFinite(lastMs) ? Math.max(0, (referenceNowMs - lastMs) / DAY_MS) : 999;

  const openRatio = sub.emailsReceived90d > 0 ? sub.opens90d / sub.emailsReceived90d : 0;

  if (daysSinceEngaged <= 35 && (openRatio >= 0.5 || sub.clicks90d >= 2)) {
    return 'active_core';
  }
  if (daysSinceEngaged <= 60 && sub.opens90d >= 1) {
    return 'casual';
  }
  if (daysSinceEngaged <= 120) {
    return 'at_risk';
  }
  return 'dormant';
}

export function summarizeSubscriberSegments(
  subscribers: SubscriberRecord[],
  referenceNowMs = Date.now(),
): SegmentSummary[] {
  const counts = new Map<SubscriberSegment, number>([
    ['active_core', 0],
    ['casual', 0],
    ['new_reader', 0],
    ['at_risk', 0],
    ['dormant', 0],
    ['suppressed', 0],
  ]);

  for (const sub of subscribers) {
    const seg = classifySubscriberSegment(sub, referenceNowMs);
    counts.set(seg, (counts.get(seg) ?? 0) + 1);
  }

  const total = subscribers.length;
  return Array.from(counts.entries()).map(([segment, count]) => ({
    segment,
    count,
    sharePercent: total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0,
  }));
}

function addMonths(ym: string, offset: number): string {
  const [yStr, mStr] = ym.split('-');
  const y = Number.parseInt(yStr, 10);
  const m = Number.parseInt(mStr, 10) - 1;
  const dt = new Date(Date.UTC(y, m + offset, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function computeCohortRetentionMatrix(
  subscribers: SubscriberRecord[],
  horizonMonths = 6,
): CohortRetentionRow[] {
  const cohorts = new Map<string, SubscriberRecord[]>();
  for (const sub of subscribers) {
    const ym = sub.subscribedAt.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) continue;
    const list = cohorts.get(ym) ?? [];
    list.push(sub);
    cohorts.set(ym, list);
  }

  const sortedMonths = Array.from(cohorts.keys()).sort();
  return sortedMonths.map((cohortMonth) => {
    const members = cohorts.get(cohortMonth)!;
    const retentionByOffset: number[] = [];
    for (let offset = 0; offset < horizonMonths; offset += 1) {
      const targetYm = addMonths(cohortMonth, offset);
      let activeCount = 0;
      for (const member of members) {
        if (offset === 0) {
          activeCount += 1;
        } else if (member.activeMonths?.includes(targetYm)) {
          activeCount += 1;
        }
      }
      retentionByOffset.push(Number(((activeCount / members.length) * 100).toFixed(1)));
    }
    return {
      cohortMonth,
      cohortSize: members.length,
      retentionByOffset,
    };
  });
}

/**
 * Evaluates aggregate deliverability health across recent newsletter issues
 * and triggers circuit-breaker alerts when hard bounces or spam complaints
 * breach bulk-sender safety limits.
 */
export function evaluateDeliverabilityHealth(issues: IssueDeliveryStats[]): DeliverabilityHealthReport {
  let sent = 0;
  let delivered = 0;
  let opened = 0;
  let clicked = 0;
  let hardBounced = 0;
  let spamComplaints = 0;
  let unsubscribed = 0;

  for (const issue of issues) {
    sent += Math.max(0, issue.sent);
    delivered += Math.max(0, issue.delivered);
    opened += Math.max(0, issue.opened);
    clicked += Math.max(0, issue.clicked);
    hardBounced += Math.max(0, issue.hardBounced);
    spamComplaints += Math.max(0, issue.spamComplaints);
    unsubscribed += Math.max(0, issue.unsubscribed);
  }

  const ratio = (n: number, d: number): number => (d > 0 ? Number((n / d).toFixed(4)) : 0);

  const deliveryRate = ratio(delivered, sent);
  const openRate = ratio(opened, delivered);
  const clickRate = ratio(clicked, delivered);
  const clickToOpenRate = ratio(clicked, opened);
  const hardBounceRate = ratio(hardBounced, sent);
  const complaintRate = ratio(spamComplaints, delivered);
  const unsubscribeRate = ratio(unsubscribed, delivered);

  const alerts: string[] = [];
  let grade: DeliverabilityHealthReport['grade'] = 'healthy';

  if (complaintRate >= 0.003) {
    grade = 'circuit_open';
    alerts.push(`Spam complaint rate ${(complaintRate * 100).toFixed(2)}% exceeds 0.30% critical limit.`);
  } else if (complaintRate >= 0.001) {
    grade = 'warning';
    alerts.push(`Spam complaint rate ${(complaintRate * 100).toFixed(2)}% approaches Gmail 0.30% ceiling.`);
  }

  if (hardBounceRate >= 0.05) {
    grade = 'circuit_open';
    alerts.push(`Hard bounce rate ${(hardBounceRate * 100).toFixed(2)}% exceeds 5.00% circuit-breaker limit.`);
  } else if (hardBounceRate >= 0.02) {
    if (grade === 'healthy') grade = 'warning';
    alerts.push(`Hard bounce rate ${(hardBounceRate * 100).toFixed(2)}% exceeds 2.00% hygiene threshold.`);
  }

  if (unsubscribeRate >= 0.02) {
    if (grade === 'healthy') grade = 'warning';
    alerts.push(`Unsubscribe rate ${(unsubscribeRate * 100).toFixed(2)}% is elevated (>= 2.00%).`);
  }

  return {
    grade,
    deliveryRate,
    openRate,
    clickRate,
    clickToOpenRate,
    hardBounceRate,
    complaintRate,
    unsubscribeRate,
    alerts,
  };
}
