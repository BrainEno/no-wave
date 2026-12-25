/**
 * Durable Newsletter Subscriber Lifecycle, Outbox Dispatch & Webhook Orchestrator.
 *
 * Production guarantees:
 * - Zero in-memory subscriber, ledger, or dispatch state: every mutation is
 *   persisted transactionally via `NewsletterStore` (PostgreSQL or SQLite).
 * - Cryptographically random 256-bit Double Opt-in and RFC 8058 Unsubscribe
 *   tokens (`crypto.randomBytes(32)`), stored strictly as SHA-256 hashes and
 *   verified in constant time (`crypto.timingSafeEqual`).
 * - Real mail provider transport integration (`NewsletterMailTransport`) with
 *   fail-closed default (`MAIL_PROVIDER_NOT_CONFIGURED`) when credentials are
 *   absent — never fabricates delivery success.
 * - Strict separation between `queued`, `retrying`, `accepted` (provider
 *   accepted), `delivered` (webhook confirmed), `bounced`, `complained`, and
 *   `failed` states.
 * - Lease-based persistent outbox with exponential retry backoff and
 *   deduplicated provider webhook ingestion.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  evaluateNewsletterDispatchGate,
  type DispatchGateDecision,
} from '../domain/newsletter-dispatch-policy.ts';
import {
  NewsletterObservabilityCollector,
  type NewsletterMetricsSnapshot,
} from '../infrastructure/newsletter-observability.ts';
import { MailProviderError } from './mail-provider.ts';
import {
  createUnconfiguredNewsletterTransport,
  type NewsletterMailTransport,
} from './newsletter-mail-transport.ts';
import type {
  DeliveryStatus,
  EnqueueCampaignReceipt,
  NewsletterStore,
  PersistedDelivery,
  PersistedSubscriber,
  PersistedSuppression,
  ProviderWebhookEventType,
  SubscriberStatus,
  SuppressionReason,
} from '../persistence/newsletter-store.ts';

export type {
  DeliveryStatus,
  EnqueueCampaignReceipt,
  PersistedDelivery,
  PersistedSubscriber,
  PersistedSuppression,
  ProviderWebhookEventType,
  SubscriberStatus,
  SuppressionReason,
};

export interface SubscriptionRequestResult {
  readonly subscriber: PersistedSubscriber;
  /**
   * Raw one-time Double Opt-in token returned ONLY to the caller so it can be
   * dispatched in the verification email. Only its SHA-256 hash is stored in
   * the database, and it must never be written to logs.
   */
  readonly optInToken?: string;
  readonly optInExpiresAtIso?: string;
}

export interface DispatchIssueCommand {
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly segment: string;
  readonly subject: string;
  readonly htmlBody: string;
  readonly textBody?: string;
  readonly unsubscribeBaseUrl: string;
  readonly nowIso: string;
  readonly maxAttempts?: number;
  readonly maxBatchSize?: number;
  readonly maxRecipientsPerMinute?: number;
}

export interface OutboxDrainReport {
  readonly workerId: string;
  readonly claimedCount: number;
  readonly acceptedCount: number;
  readonly retryingCount: number;
  readonly uncertainCount: number;
  readonly failedCount: number;
  readonly errors: readonly {
    readonly deliveryId: string;
    readonly code: string;
    readonly retryable: boolean;
    readonly uncertainOutcome?: boolean;
  }[];
}

export interface ProviderWebhookCommand {
  readonly providerKind: string;
  readonly providerEventId: string;
  readonly providerMessageId: string | null;
  readonly eventType: ProviderWebhookEventType;
  readonly recipientEmail: string;
  readonly payload: Record<string, unknown>;
  readonly nowIso: string;
}

export interface OrchestratorResult<T> {
  readonly ok: boolean;
  readonly data?: T;
  readonly gateDecision?: DispatchGateDecision;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

const DEFAULT_OPT_IN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_UNSUBSCRIBE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const DEFAULT_LEASE_MS = 60 * 1000; // 60 seconds
const DEFAULT_BASE_BACKOFF_MS = 30 * 1000; // 30 seconds

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function generateCryptographicToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashNewsletterToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function stripHtmlTagsToText(html: string): string {
  const out: string[] = [];
  let inTag = false;
  let hiddenBlockTag: 'script' | 'style' | null = null;
  let tagBuffer = '';

  for (let i = 0; i < html.length; i += 1) {
    const ch = html[i];
    if (inTag) {
      if (ch === '>') {
        const normalizedTag = tagBuffer.trim().toLowerCase();
        const tagNameMatch = /^\/?\s*([a-z0-9]+)/.exec(normalizedTag);
        const tagName = tagNameMatch?.[1] ?? '';
        const isClosing = normalizedTag.startsWith('/');
        if (hiddenBlockTag) {
          if (isClosing && tagName === hiddenBlockTag) {
            hiddenBlockTag = null;
          }
        } else if (!isClosing && (tagName === 'script' || tagName === 'style')) {
          hiddenBlockTag = tagName;
        }
        inTag = false;
        tagBuffer = '';
        out.push(' ');
      } else {
        tagBuffer += ch;
      }
      continue;
    }

    if (ch === '<') {
      inTag = true;
      tagBuffer = '';
      continue;
    }

    if (!hiddenBlockTag) {
      out.push(ch);
    }
  }

  return out.join('').replace(/\s+/g, ' ').trim();
}

function computeRetryBackoffMs(attemptNumber: number, baseMs = DEFAULT_BASE_BACKOFF_MS): number {
  const cappedExponent = Math.min(Math.max(0, attemptNumber - 1), 6);
  return baseMs * Math.pow(2, cappedExponent);
}

function buildUnsubscribeUrl(baseUrl: string, rawToken: string, publicationId?: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  const pubQuery = publicationId ? `&publicationId=${encodeURIComponent(publicationId)}` : '';
  return `${trimmed}?token=${encodeURIComponent(rawToken)}${pubQuery}`;
}

export class NewsletterOrchestratorService {
  private readonly store: NewsletterStore;
  private readonly transport: NewsletterMailTransport;
  private readonly observability: NewsletterObservabilityCollector;
  private readonly optInTtlMs: number;
  private readonly unsubscribeTtlMs: number;

  constructor(options: {
    readonly store: NewsletterStore;
    readonly transport?: NewsletterMailTransport;
    readonly observability?: NewsletterObservabilityCollector;
    readonly optInTtlMs?: number;
    readonly unsubscribeTtlMs?: number;
  }) {
    this.store = options.store;
    this.transport = options.transport ?? createUnconfiguredNewsletterTransport();
    this.observability =
      options.observability ?? new NewsletterObservabilityCollector();
    this.optInTtlMs = options.optInTtlMs ?? DEFAULT_OPT_IN_TTL_MS;
    this.unsubscribeTtlMs = options.unsubscribeTtlMs ?? DEFAULT_UNSUBSCRIBE_TTL_MS;
  }

  /**
   * Registers a subscriber in `pending_opt_in` state and persists only the
   * SHA-256 hash of a 256-bit cryptographically random verification token.
   * Suppressed or previously unsubscribed addresses are refused and cannot be
   * silently reactivated.
   */
  async requestSubscription(params: {
    readonly email: string;
    readonly publicationId?: string;
    readonly locale: 'zh-CN' | 'en';
    readonly tier?: 'free' | 'patron';
    readonly segments?: readonly string[];
    readonly nowIso: string;
  }): Promise<OrchestratorResult<SubscriptionRequestResult>> {
    const email = normalizeEmail(params.email);
    if (!isPlausibleEmail(email)) {
      return {
        ok: false,
        errorCode: 'INVALID_EMAIL',
        errorMessage: 'Subscriber email address is invalid.',
      };
    }

    const segments = Array.from(
      new Set((params.segments ?? ['all']).map((s) => s.trim().toLowerCase()).filter(Boolean)),
    );
    if (!segments.includes('all')) {
      segments.unshift('all');
    }

    const rawToken = generateCryptographicToken();
    const tokenHash = hashNewsletterToken(rawToken);
    const expiresAtIso = new Date(Date.parse(params.nowIso) + this.optInTtlMs).toISOString();

    const persisted = await this.store.createPendingSubscription({
      subscriberId: `subr_${randomUUID()}`,
      ...(params.publicationId ? { publicationId: params.publicationId.trim() } : {}),
      email,
      locale: params.locale,
      tier: params.tier ?? 'free',
      segments,
      tokenId: `tok_${randomUUID()}`,
      tokenHash,
      tokenExpiresAtIso: expiresAtIso,
      nowIso: params.nowIso,
    });

    if (!persisted.ok) {
      return {
        ok: false,
        errorCode: persisted.errorCode,
        errorMessage: `Email is suppressed due to prior status: ${persisted.reason}.`,
      };
    }

    if (persisted.subscriber.status === 'active') {
      return { ok: true, data: { subscriber: persisted.subscriber } };
    }

    return {
      ok: true,
      data: {
        subscriber: persisted.subscriber,
        optInToken: rawToken,
        optInExpiresAtIso: expiresAtIso,
      },
    };
  }

  /**
   * Atomically verifies and consumes a single-use Double Opt-in token inside a
   * database transaction. Concurrent confirmations cannot double-consume the
   * same token.
   */
  async confirmDoubleOptIn(params: {
    readonly email: string;
    readonly token: string;
    readonly publicationId?: string;
    readonly nowIso: string;
  }): Promise<OrchestratorResult<PersistedSubscriber>> {
    const email = normalizeEmail(params.email);
    if (!params.token || params.token.trim().length < 16) {
      return {
        ok: false,
        errorCode: 'INVALID_OPT_IN_TOKEN',
        errorMessage: 'Double opt-in confirmation token is invalid.',
      };
    }

    const tokenHash = hashNewsletterToken(params.token.trim());
    const result = await this.store.consumeOptInToken({
      email,
      tokenHash,
      ...(params.publicationId ? { publicationId: params.publicationId.trim() } : {}),
      nowIso: params.nowIso,
    });

    if (!result.ok || !result.subscriber) {
      return {
        ok: false,
        errorCode: result.errorCode ?? 'INVALID_OPT_IN_TOKEN',
        errorMessage: `Double opt-in confirmation failed (${result.errorCode ?? 'INVALID_OPT_IN_TOKEN'}).`,
      };
    }

    return { ok: true, data: result.subscriber };
  }

  /**
   * RFC 8058 One-Click Unsubscribe using a cryptographically random token.
   * Strictly publication-scoped: unsubscribes only the token's subscriber row
   * without writing a global suppression or affecting other publications.
   * Works without login and is idempotent on repeat requests.
   */
  async unsubscribeByToken(params: {
    readonly token: string;
    readonly publicationId?: string;
    readonly nowIso: string;
  }): Promise<
    OrchestratorResult<{
      readonly email: string;
      readonly subscriberId?: string;
      readonly publicationId?: string;
      readonly alreadySuppressed: boolean;
      readonly alreadyUnsubscribed: boolean;
    }>
  > {
    if (!params.token || params.token.trim().length < 16) {
      return {
        ok: false,
        errorCode: 'INVALID_UNSUBSCRIBE_TOKEN',
        errorMessage: 'Unsubscribe token is invalid.',
      };
    }

    const tokenHash = hashNewsletterToken(params.token.trim());
    const result = await this.store.consumeUnsubscribeToken({
      tokenHash,
      ...(params.publicationId ? { publicationId: params.publicationId.trim() } : {}),
      nowIso: params.nowIso,
    });

    if (!result.ok || !result.email) {
      return {
        ok: false,
        errorCode: result.errorCode ?? 'INVALID_UNSUBSCRIBE_TOKEN',
        errorMessage: 'Unsubscribe token is invalid or expired.',
      };
    }

    const alreadyUnsubscribed = result.alreadyUnsubscribed ?? result.alreadySuppressed;
    if (!alreadyUnsubscribed) {
      this.observability.recordDeliveryEvent('unsubscribe');
    }
    return {
      ok: true,
      data: {
        email: result.email,
        ...(result.subscriberId ? { subscriberId: result.subscriberId } : {}),
        ...(result.publicationId ? { publicationId: result.publicationId } : {}),
        alreadySuppressed: alreadyUnsubscribed,
        alreadyUnsubscribed,
      },
    };
  }

  /**
   * Manually suppresses an email address (e.g. operator action or direct
   * unsubscribe) and persists it to `newsletter_suppressions`.
   */
  async suppressAddress(params: {
    readonly email: string;
    readonly reason: SuppressionReason;
    readonly sourceEventId?: string | null;
    readonly nowIso: string;
  }): Promise<OrchestratorResult<PersistedSuppression>> {
    const email = normalizeEmail(params.email);
    if (!isPlausibleEmail(email)) {
      return {
        ok: false,
        errorCode: 'INVALID_EMAIL',
        errorMessage: 'Email address is invalid.',
      };
    }

    const suppression = await this.store.suppressEmail({
      email,
      reason: params.reason,
      sourceEventId: params.sourceEventId ?? null,
      nowIso: params.nowIso,
    });

    if (params.reason === 'hard_bounce') this.observability.recordDeliveryEvent('hard_bounce');
    else if (params.reason === 'complaint') this.observability.recordDeliveryEvent('complaint');
    else this.observability.recordDeliveryEvent('unsubscribe');

    return { ok: true, data: suppression };
  }

  /**
   * Evaluates the deliverability circuit breaker and atomically enqueues
   * persistent `newsletter_deliveries(status='queued')` and
   * `newsletter_outbox_events(status='pending')` rows.
   *
   * Enqueueing NEVER claims that mail has been sent or delivered; actual
   * provider transmission happens in `drainOutboxBatch()`.
   */
  async enqueueIssueDispatch(
    cmd: DispatchIssueCommand,
  ): Promise<OrchestratorResult<EnqueueCampaignReceipt>> {
    const segment = cmd.segment.trim().toLowerCase() || 'all';
    const snapshot = this.observability.snapshot();
    const idempotencyKey = `${cmd.publicationId.trim()}:issue-${cmd.issueNumber}:${segment}`;

    const subscribers = await this.store.listSubscribers(cmd.publicationId.trim());
    const activeMatchingCount = subscribers.filter(
      (s) => s.status === 'active' && s.segments.includes(segment),
    ).length;

    const gateDecision = evaluateNewsletterDispatchGate({
      publicationId: cmd.publicationId,
      issueNumber: cmd.issueNumber,
      segment,
      recipientCount: activeMatchingCount,
      recentHardBounceRate: snapshot.hardBounceRate,
      recentComplaintRate: snapshot.complaintRate,
      hasValidUnsubscribeUrl: cmd.unsubscribeBaseUrl.trim().startsWith('https://'),
      htmlByteLength: Buffer.byteLength(cmd.htmlBody, 'utf8'),
      maxBatchSize: cmd.maxBatchSize,
      maxRecipientsPerMinute: cmd.maxRecipientsPerMinute,
    });

    if (!gateDecision.allowed) {
      if (
        gateDecision.blockReasons.some(
          (r) =>
            r.startsWith('COMPLAINT_CIRCUIT_OPEN') || r.startsWith('HARD_BOUNCE_CIRCUIT_OPEN'),
        )
      ) {
        this.observability.recordCircuitBreakerTrip();
      }
      const primaryCode = gateDecision.blockReasons[0]?.split(':')[0] ?? 'DISPATCH_BLOCKED';
      return {
        ok: false,
        gateDecision,
        errorCode: primaryCode,
        errorMessage:
          gateDecision.blockReasons.join('; ') ||
          'Newsletter dispatch blocked by deliverability gate.',
      };
    }

    const textBody = cmd.textBody?.trim() || stripHtmlTagsToText(cmd.htmlBody) || cmd.subject;
    const receipt = await this.store.enqueueCampaignDispatch({
      campaignId: `cmp_${randomUUID()}`,
      publicationId: cmd.publicationId.trim(),
      issueNumber: cmd.issueNumber,
      segment,
      idempotencyKey,
      subject: cmd.subject.trim(),
      htmlBody: cmd.htmlBody,
      textBody,
      unsubscribeBaseUrl: cmd.unsubscribeBaseUrl.trim(),
      maxAttempts: cmd.maxAttempts ?? 5,
      nowIso: cmd.nowIso,
    });

    return {
      ok: true,
      data: receipt,
      gateDecision,
    };
  }

  /**
   * Claims a leased batch from the persistent outbox and transmits each
   * message through `NewsletterMailTransport`.
   *
   * Delivery semantics:
   * - Provider acceptance transitions delivery to `accepted` (NOT `delivered`).
   * - Retryable provider failures (timeouts, 429, 5xx) transition delivery to
   *   `retrying` with exponential backoff until `maxAttempts` is reached.
   * - Non-retryable failures (including `MAIL_PROVIDER_NOT_CONFIGURED`) move
   *   delivery to `failed` and outbox to `dead_letter`.
   */
  async drainOutboxBatch(params: {
    readonly workerId: string;
    readonly publicationId?: string;
    readonly limit?: number;
    readonly leaseMs?: number;
    readonly baseBackoffMs?: number;
    readonly nowIso: string;
  }): Promise<OutboxDrainReport> {
    const leaseToken = `lease_${randomUUID()}`;
    const leaseMs = params.leaseMs ?? DEFAULT_LEASE_MS;
    const leaseExpiresAtIso = new Date(Date.parse(params.nowIso) + leaseMs).toISOString();

    const jobs = await this.store.claimOutboxBatch({
      workerId: params.workerId,
      leaseToken,
      leaseExpiresAtIso,
      limit: params.limit ?? 25,
      nowIso: params.nowIso,
      ...(params.publicationId ? { publicationId: params.publicationId.trim() } : {}),
    });

    let acceptedCount = 0;
    let retryingCount = 0;
    let uncertainCount = 0;
    let failedCount = 0;
    const errors: {
      deliveryId: string;
      code: string;
      retryable: boolean;
      uncertainOutcome?: boolean;
    }[] = [];

    for (const job of jobs) {
      const rawUnsubToken = generateCryptographicToken();
      const unsubTokenHash = hashNewsletterToken(rawUnsubToken);
      const unsubExpiresAtIso = new Date(
        Date.parse(params.nowIso) + this.unsubscribeTtlMs,
      ).toISOString();

      await this.store.issueUnsubscribeToken({
        subscriberId: job.subscriberId,
        publicationId: job.publicationId,
        tokenId: `utok_${randomUUID()}`,
        tokenHash: unsubTokenHash,
        expiresAtIso: unsubExpiresAtIso,
        nowIso: params.nowIso,
      });

      const listUnsubscribeUrl = buildUnsubscribeUrl(
        job.unsubscribeBaseUrl,
        rawUnsubToken,
        job.publicationId,
      );

      try {
        const receipt = await this.transport.send({
          to: job.recipientEmail,
          subject: job.subject,
          text: job.textBody,
          html: job.htmlBody,
          idempotencyKey: job.deliveryIdempotencyKey,
          listUnsubscribeUrl,
          listUnsubscribePost: 'List-Unsubscribe=One-Click',
        });

        await this.store.markOutboxAccepted({
          outboxId: job.outboxId,
          leaseToken: job.leaseToken,
          deliveryId: job.deliveryId,
          providerKind: receipt.provider,
          providerMessageId: receipt.messageId,
          nowIso: params.nowIso,
        });
        this.observability.recordDeliveryEvent('sent');
        acceptedCount += 1;
      } catch (error) {
        const isProviderErr = error instanceof MailProviderError;
        const rawCode = isProviderErr ? error.code : 'TRANSPORT_ERROR';
        const rawMessage = error instanceof Error ? error.message : String(error);
        const isAmbiguousTimeout =
          rawCode === 'MAIL_PROVIDER_TIMEOUT' ||
          rawCode === 'PROVIDER_TIMEOUT' ||
          rawCode === 'ETIMEDOUT' ||
          rawCode === 'ABORT_ERR' ||
          /timeout|timed out|aborted|socket hang up/i.test(rawMessage);
        const code = isAmbiguousTimeout ? 'PROVIDER_TIMEOUT_UNCERTAIN' : rawCode;
        const hasNativeIdempotency =
          this.transport.idempotencySupport === 'native_provider_dedupe' ||
          this.transport.kind === 'resend';
        const message = isAmbiguousTimeout
          ? hasNativeIdempotency
            ? `${rawMessage} [ambiguous timeout; provider supports native Idempotency-Key deduplication on retry]`
            : `${rawMessage} [ambiguous timeout; provider (${this.transport.kind}) does NOT enforce server-side idempotency — delivery acceptance is unknown and retry risks duplicate send]`
          : rawMessage;
        const retryable = isProviderErr ? error.retryable : true;
        const nextAttemptNumber = job.attempts + 1;
        const deadLetter = !retryable || nextAttemptNumber >= job.maxAttempts;
        const nextAttemptAtIso = deadLetter
          ? null
          : new Date(
              Date.parse(params.nowIso) +
                computeRetryBackoffMs(nextAttemptNumber, params.baseBackoffMs),
            ).toISOString();

        await this.store.markOutboxFailure({
          outboxId: job.outboxId,
          leaseToken: job.leaseToken,
          deliveryId: job.deliveryId,
          errorCode: code,
          errorMessage: message,
          nextAttemptAtIso,
          deadLetter,
          nowIso: params.nowIso,
        });

        errors.push({
          deliveryId: job.deliveryId,
          code,
          retryable: !deadLetter,
          ...(isAmbiguousTimeout ? { uncertainOutcome: true } : {}),
        });
        if (isAmbiguousTimeout) uncertainCount += 1;
        if (deadLetter) failedCount += 1;
        else retryingCount += 1;
      }
    }

    return {
      workerId: params.workerId,
      claimedCount: jobs.length,
      acceptedCount,
      retryingCount,
      uncertainCount,
      failedCount,
      errors,
    };
  }

  /**
   * Processes an asynchronous mail provider webhook event (`delivered`,
   * `hard_bounce`, `soft_bounce`, `complaint`, `unsubscribe`) idempotently.
   * Duplicate deliveries of the same `(providerKind, providerEventId)` are
   * safely ignored without mutating delivery or suppression state.
   */
  async processProviderWebhook(
    cmd: ProviderWebhookCommand,
  ): Promise<
    OrchestratorResult<{
      readonly duplicate: boolean;
      readonly deliveryUpdated: boolean;
      readonly suppressed: boolean;
    }>
  > {
    const email = normalizeEmail(cmd.recipientEmail);
    if (!cmd.providerEventId.trim()) {
      return {
        ok: false,
        errorCode: 'INVALID_WEBHOOK_EVENT_ID',
        errorMessage: 'Provider webhook event ID is required.',
      };
    }

    const result = await this.store.recordProviderWebhookEvent({
      eventId: `pev_${randomUUID()}`,
      providerKind: cmd.providerKind.trim().toLowerCase(),
      providerEventId: cmd.providerEventId.trim(),
      providerMessageId: cmd.providerMessageId,
      eventType: cmd.eventType,
      recipientEmail: email,
      payloadJson: JSON.stringify(cmd.payload),
      nowIso: cmd.nowIso,
    });

    if (!result.duplicate) {
      this.observability.recordDeliveryEvent(cmd.eventType);
    }

    return { ok: true, data: result };
  }

  async getSubscriber(
    email: string,
    publicationId = 'default',
  ): Promise<PersistedSubscriber | null> {
    return this.store.findSubscriberByEmail(normalizeEmail(email), publicationId);
  }

  async getSuppression(email: string): Promise<PersistedSuppression | null> {
    return this.store.findSuppression(normalizeEmail(email));
  }

  async listDeliveriesForCampaign(campaignId: string): Promise<readonly PersistedDelivery[]> {
    return this.store.listDeliveriesForCampaign(campaignId);
  }

  async countPendingOutboxEvents(): Promise<number> {
    return this.store.countPendingOutboxEvents();
  }

  getMetricsSnapshot(): NewsletterMetricsSnapshot {
    return this.observability.snapshot();
  }

  renderPrometheusMetrics(): string {
    return this.observability.toPrometheusText();
  }
}
