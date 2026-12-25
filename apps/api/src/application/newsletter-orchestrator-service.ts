/**
 * Newsletter Subscriber Lifecycle & Digest Dispatch Orchestrator.
 *
 * Orchestrates:
 * - Double opt-in subscription confirmation with signed verification tokens
 * - Automatic suppression list enforcement for unsubscribes, hard bounces,
 *   and spam complaints
 * - Audience segmentation & deliverability dispatch gate verification
 * - Per-recipient idempotency ledger preventing duplicate issue sends
 * - Bounded-cardinality Prometheus telemetry via NewsletterObservabilityCollector
 */

import { createHash } from 'node:crypto';
import {
  evaluateNewsletterDispatchGate,
  type DispatchGateDecision,
} from '../domain/newsletter-dispatch-policy.ts';
import {
  NewsletterObservabilityCollector,
  type NewsletterMetricsSnapshot,
} from '../infrastructure/newsletter-observability.ts';

export type SubscriberStatus =
  | 'pending_opt_in'
  | 'active'
  | 'unsubscribed'
  | 'bounced'
  | 'complained';

export interface SubscriberRecord {
  readonly subscriberId: string;
  readonly email: string;
  readonly locale: 'zh-CN' | 'en';
  readonly tier: 'free' | 'patron';
  readonly segments: readonly string[];
  readonly status: SubscriberStatus;
  readonly optInToken: string;
  readonly createdAtIso: string;
  readonly confirmedAtIso?: string;
  readonly updatedAtIso: string;
}

export interface DispatchIssueCommand {
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly segment: string;
  readonly subject: string;
  readonly htmlBody: string;
  readonly unsubscribeBaseUrl: string;
  readonly nowIso: string;
  readonly maxBatchSize?: number;
  readonly maxRecipientsPerMinute?: number;
}

export interface DispatchDeliveryReceipt {
  readonly idempotencyKey: string;
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly segment: string;
  readonly dispatchedAtIso: string;
  readonly eligibleRecipientCount: number;
  readonly newlySentCount: number;
  readonly skippedAlreadySentCount: number;
  readonly suppressedCount: number;
  readonly batchCount: number;
  readonly estimatedTotalSeconds: number;
  readonly warnings: readonly string[];
}

export interface OrchestratorResult<T> {
  readonly ok: boolean;
  readonly data?: T;
  readonly gateDecision?: DispatchGateDecision;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function buildOptInToken(email: string, createdAtIso: string): string {
  return createHash('sha256')
    .update(`nw-optin:${email}:${createdAtIso}`)
    .digest('hex')
    .slice(0, 32);
}

export class NewsletterOrchestratorService {
  private readonly subscribersByEmail = new Map<string, SubscriberRecord>();
  private readonly sentRecipientLedger = new Set<string>();
  private readonly dispatchHistory: DispatchDeliveryReceipt[] = [];
  private readonly observability: NewsletterObservabilityCollector;
  private seq = 0;

  constructor(options?: { observability?: NewsletterObservabilityCollector }) {
    this.observability =
      options?.observability ?? new NewsletterObservabilityCollector();
  }

  /**
   * Registers a new subscriber in `pending_opt_in` state unless suppressed or
   * already active.
   */
  requestSubscription(params: {
    readonly email: string;
    readonly locale: 'zh-CN' | 'en';
    readonly tier?: 'free' | 'patron';
    readonly segments?: readonly string[];
    readonly nowIso: string;
  }): OrchestratorResult<SubscriberRecord> {
    const email = normalizeEmail(params.email);
    if (!isPlausibleEmail(email)) {
      return {
        ok: false,
        errorCode: 'INVALID_EMAIL',
        errorMessage: 'Subscriber email address is invalid.',
      };
    }

    const existing = this.subscribersByEmail.get(email);
    if (existing) {
      if (existing.status === 'complained' || existing.status === 'bounced') {
        return {
          ok: false,
          errorCode: 'EMAIL_SUPPRESSED',
          errorMessage: `Email is suppressed due to prior status: ${existing.status}.`,
        };
      }
      if (existing.status === 'active') {
        return { ok: true, data: existing };
      }
    }

    this.seq += 1;
    const segments = Array.from(
      new Set((params.segments ?? ['all']).map((s) => s.trim().toLowerCase()).filter(Boolean)),
    );
    if (!segments.includes('all')) {
      segments.unshift('all');
    }

    const record: SubscriberRecord = {
      subscriberId: existing?.subscriberId ?? `subr_${this.seq.toString().padStart(5, '0')}`,
      email,
      locale: params.locale,
      tier: params.tier ?? 'free',
      segments,
      status: 'pending_opt_in',
      optInToken: buildOptInToken(email, params.nowIso),
      createdAtIso: existing?.createdAtIso ?? params.nowIso,
      updatedAtIso: params.nowIso,
    };

    this.subscribersByEmail.set(email, record);
    return { ok: true, data: record };
  }

  confirmDoubleOptIn(params: {
    readonly email: string;
    readonly token: string;
    readonly nowIso: string;
  }): OrchestratorResult<SubscriberRecord> {
    const email = normalizeEmail(params.email);
    const existing = this.subscribersByEmail.get(email);
    if (!existing) {
      return {
        ok: false,
        errorCode: 'SUBSCRIBER_NOT_FOUND',
        errorMessage: 'Subscriber record was not found.',
      };
    }

    if (existing.status === 'active') {
      return { ok: true, data: existing };
    }

    if (existing.status !== 'pending_opt_in') {
      return {
        ok: false,
        errorCode: 'CANNOT_CONFIRM_STATUS',
        errorMessage: `Subscriber in status ${existing.status} cannot confirm opt-in.`,
      };
    }

    if (existing.optInToken !== params.token) {
      return {
        ok: false,
        errorCode: 'INVALID_OPT_IN_TOKEN',
        errorMessage: 'Double opt-in confirmation token does not match.',
      };
    }

    const confirmed: SubscriberRecord = {
      ...existing,
      status: 'active',
      confirmedAtIso: params.nowIso,
      updatedAtIso: params.nowIso,
    };
    this.subscribersByEmail.set(email, confirmed);
    return { ok: true, data: confirmed };
  }

  recordDeliveryFeedback(params: {
    readonly email: string;
    readonly event: 'delivered' | 'hard_bounce' | 'soft_bounce' | 'complaint' | 'unsubscribe';
    readonly nowIso: string;
  }): OrchestratorResult<SubscriberRecord> {
    const email = normalizeEmail(params.email);
    const existing = this.subscribersByEmail.get(email);
    if (!existing) {
      return {
        ok: false,
        errorCode: 'SUBSCRIBER_NOT_FOUND',
        errorMessage: 'Subscriber record was not found.',
      };
    }

    this.observability.recordDeliveryEvent(params.event, 1);

    let nextStatus: SubscriberStatus = existing.status;
    if (params.event === 'hard_bounce') nextStatus = 'bounced';
    if (params.event === 'complaint') nextStatus = 'complained';
    if (params.event === 'unsubscribe') nextStatus = 'unsubscribed';

    const updated: SubscriberRecord = {
      ...existing,
      status: nextStatus,
      updatedAtIso: params.nowIso,
    };
    this.subscribersByEmail.set(email, updated);
    return { ok: true, data: updated };
  }

  /**
   * Dispatches a newsletter issue to all active, non-suppressed subscribers
   * matching the target segment, enforcing deliverability circuit breakers and
   * per-recipient idempotency.
   */
  dispatchIssue(cmd: DispatchIssueCommand): OrchestratorResult<DispatchDeliveryReceipt> {
    const targetSegment = cmd.segment.trim().toLowerCase();
    const allSubscribers = Array.from(this.subscribersByEmail.values());

    let suppressedCount = 0;
    const eligible: SubscriberRecord[] = [];

    for (const sub of allSubscribers) {
      if (!sub.segments.includes(targetSegment)) continue;
      if (sub.status === 'active') {
        eligible.push(sub);
      } else if (
        sub.status === 'unsubscribed' ||
        sub.status === 'bounced' ||
        sub.status === 'complained'
      ) {
        suppressedCount += 1;
      }
    }

    const metrics = this.observability.snapshot();
    const hasValidUnsubscribeUrl =
      cmd.unsubscribeBaseUrl.startsWith('https://') &&
      cmd.unsubscribeBaseUrl.length >= 12;

    const gateDecision = evaluateNewsletterDispatchGate({
      publicationId: cmd.publicationId,
      issueNumber: cmd.issueNumber,
      segment: targetSegment,
      recipientCount: eligible.length,
      recentHardBounceRate: metrics.hardBounceRate,
      recentComplaintRate: metrics.complaintRate,
      hasValidUnsubscribeUrl,
      htmlByteLength: Buffer.byteLength(cmd.htmlBody, 'utf8'),
      maxBatchSize: cmd.maxBatchSize,
      maxRecipientsPerMinute: cmd.maxRecipientsPerMinute,
    });

    if (!gateDecision.allowed) {
      if (
        gateDecision.blockReasons.some(
          (r) =>
            r.startsWith('COMPLAINT_CIRCUIT_OPEN') ||
            r.startsWith('HARD_BOUNCE_CIRCUIT_OPEN'),
        )
      ) {
        this.observability.recordCircuitBreakerTrip();
      }
      return {
        ok: false,
        gateDecision,
        errorCode: 'DISPATCH_GATE_BLOCKED',
        errorMessage: gateDecision.blockReasons.join('; '),
      };
    }

    let newlySentCount = 0;
    let skippedAlreadySentCount = 0;

    for (const sub of eligible) {
      const ledgerKey = `${gateDecision.idempotencyKey}:${sub.subscriberId}`;
      if (this.sentRecipientLedger.has(ledgerKey)) {
        skippedAlreadySentCount += 1;
        continue;
      }
      this.sentRecipientLedger.add(ledgerKey);
      newlySentCount += 1;
    }

    if (newlySentCount > 0) {
      this.observability.recordDeliveryEvent('sent', newlySentCount);
    }

    const receipt: DispatchDeliveryReceipt = {
      idempotencyKey: gateDecision.idempotencyKey,
      publicationId: cmd.publicationId,
      issueNumber: cmd.issueNumber,
      segment: targetSegment,
      dispatchedAtIso: cmd.nowIso,
      eligibleRecipientCount: eligible.length,
      newlySentCount,
      skippedAlreadySentCount,
      suppressedCount,
      batchCount: gateDecision.batches.length,
      estimatedTotalSeconds: gateDecision.estimatedTotalSeconds,
      warnings: gateDecision.warnings,
    };

    this.dispatchHistory.push(receipt);
    return { ok: true, data: receipt, gateDecision };
  }

  getSubscriber(email: string): SubscriberRecord | null {
    return this.subscribersByEmail.get(normalizeEmail(email)) ?? null;
  }

  getDispatchHistory(): readonly DispatchDeliveryReceipt[] {
    return [...this.dispatchHistory];
  }

  getMetricsSnapshot(): NewsletterMetricsSnapshot {
    return this.observability.snapshot();
  }

  renderPrometheusMetrics(): string {
    return this.observability.toPrometheusText();
  }
}
