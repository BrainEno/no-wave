/**
 * Newsletter Mail Transport Abstraction.
 *
 * Bridges NewsletterOrchestratorService to No Wave's real MailProvider layer
 * (`smtp`, `sendgrid`, `resend`, `brevo`), transmits BOTH HTML + plain-text
 * bodies and real RFC 8058 One-Click Unsubscribe headers (`List-Unsubscribe`
 * + `List-Unsubscribe-Post: List-Unsubscribe=One-Click`) on the wire, and
 * refuses to fabricate delivery when production mail credentials are not
 * configured.
 */

import { randomUUID } from 'node:crypto';
import {
  MailProviderError,
  type MailNotReadyReason,
  type MailProvider,
  type MailProviderKind,
} from './mail-provider.ts';

export interface NewsletterMailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly idempotencyKey: string;
  /**
   * Optional RFC 8058 one-click unsubscribe URL.
   * Present on all campaign/digest emails; omitted on Double Opt-In
   * confirmation emails (which are transactional opt-in prompts).
   */
  readonly listUnsubscribeUrl?: string;
  readonly listUnsubscribePost?: 'List-Unsubscribe=One-Click';
  readonly messageKind?: 'campaign' | 'opt_in_confirmation';
}

export interface NewsletterTransportReceipt {
  readonly provider: MailProviderKind | 'fake';
  readonly messageId: string;
  /**
   * Provider acceptance means the upstream mail relay accepted the message for
   * delivery attempt. Actual inbox delivery is only confirmed asynchronously
   * via provider webhook events (`delivered`).
   */
  readonly status: 'accepted';
  readonly idempotencyKey: string;
}

export type ProviderIdempotencySupport = 'native_provider_dedupe' | 'tracing_header_only' | 'none';

/**
 * Classifies whether a given mail provider enforces server-side delivery
 * deduplication on the idempotency key or only accepts tracing headers:
 * - `resend`: enforces native HTTP `Idempotency-Key` deduplication.
 * - `sendgrid`, `brevo`, `smtp`: idempotency key is passed only as a custom
 *   tracing header (`X-Idempotency-Key` / `X-NoWave-Idempotency-Key`); retries
 *   after an ambiguous network timeout may cause duplicate delivery.
 */
export function resolveProviderIdempotencySupport(
  kind: MailProviderKind | 'fake' | 'unconfigured',
): ProviderIdempotencySupport {
  if (kind === 'resend') return 'native_provider_dedupe';
  if (kind === 'sendgrid' || kind === 'brevo' || kind === 'smtp') return 'tracing_header_only';
  return 'none';
}

export interface NewsletterMailTransport {
  readonly kind: MailProviderKind | 'fake' | 'unconfigured';
  readonly isProductionReady: boolean;
  readonly idempotencySupport?: ProviderIdempotencySupport;
  send(message: NewsletterMailMessage): Promise<NewsletterTransportReceipt>;
}

/**
 * Formats RFC 8058 headers for one-click unsubscribe:
 * - `List-Unsubscribe: <https://...>`
 * - `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
 */
export function buildRfc8058Headers(
  listUnsubscribeUrl?: string,
  listUnsubscribePost?: 'List-Unsubscribe=One-Click',
): Record<string, string> | undefined {
  const url = listUnsubscribeUrl?.trim();
  if (!url) return undefined;
  return {
    'List-Unsubscribe': `<${url}>`,
    'List-Unsubscribe-Post': listUnsubscribePost ?? 'List-Unsubscribe=One-Click',
  };
}

/**
 * Production adapter backed by No Wave's real MailProvider (`smtp`, `resend`,
 * `sendgrid`, or `brevo`).
 */
export function createMailProviderNewsletterTransport(options: {
  readonly provider: MailProvider;
  readonly from: string;
  readonly fromName?: string;
}): NewsletterMailTransport {
  return {
    kind: options.provider.kind,
    isProductionReady: true,
    idempotencySupport: resolveProviderIdempotencySupport(options.provider.kind),
    async send(message: NewsletterMailMessage): Promise<NewsletterTransportReceipt> {
      const rfc8058Headers = buildRfc8058Headers(
        message.listUnsubscribeUrl,
        message.listUnsubscribePost,
      );
      const unsubscribeFooter = message.listUnsubscribeUrl
        ? `\n\n---\nUnsubscribe: ${message.listUnsubscribeUrl}`
        : '';
      const receipt = await options.provider.send({
        to: message.to,
        from: options.from,
        fromName: options.fromName,
        subject: message.subject,
        text: `${message.text}${unsubscribeFooter}`,
        html: message.html,
        ...(rfc8058Headers ? { headers: rfc8058Headers } : {}),
        idempotencyKey: message.idempotencyKey,
      });
      return {
        provider: receipt.provider,
        messageId: receipt.messageId ?? `${receipt.provider}:${randomUUID()}`,
        status: 'accepted',
        idempotencyKey: message.idempotencyKey,
      };
    },
  };
}

/**
 * Explicit fail-closed transport used when production mail credentials are not
 * configured. Never fakes a successful send.
 */
export function createUnconfiguredNewsletterTransport(
  reason: MailNotReadyReason | 'MAIL_PROVIDER_NOT_CONFIGURED' = 'MAIL_PROVIDER_NOT_CONFIGURED',
): NewsletterMailTransport {
  return {
    kind: 'unconfigured',
    isProductionReady: false,
    async send(): Promise<NewsletterTransportReceipt> {
      throw new MailProviderError(
        'MAIL_PROVIDER_NOT_CONFIGURED',
        `Newsletter mail provider is not configured (${reason}). Refusing to fake delivery.`,
        false,
      );
    },
  };
}

export interface FakeSentRecord {
  readonly message: NewsletterMailMessage;
  readonly headers?: Readonly<Record<string, string>>;
  readonly messageId: string;
  readonly acceptedAtIso: string;
}

export type FakeSendBehavior =
  | { readonly mode: 'accept' }
  | { readonly mode: 'retryable_error'; readonly code: string; readonly message: string }
  | { readonly mode: 'permanent_error'; readonly code: string; readonly message: string };

export interface FakeFailureRule {
  readonly to?: string;
  readonly attempt?: number;
  readonly messageKind?: 'campaign' | 'opt_in_confirmation';
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

/**
 * Test-only fake transport for verifying retry, backoff, circuit breaker,
 * persistence, and concurrency behavior WITHOUT claiming live SMTP/provider
 * transmission.
 */
export class FakeNewsletterMailTransport implements NewsletterMailTransport {
  readonly kind = 'fake' as const;
  readonly isProductionReady = false;
  readonly sent: FakeSentRecord[] = [];
  private readonly behaviorsByRecipient = new Map<string, FakeSendBehavior[]>();
  private defaultBehavior: FakeSendBehavior = { mode: 'accept' };
  private readonly failureRules: FakeFailureRule[] = [];
  private readonly attemptsByKey = new Map<string, number>();
  private seq = 0;

  setDefaultBehavior(behavior: FakeSendBehavior): void {
    this.defaultBehavior = behavior;
  }

  enqueueRecipientBehavior(email: string, behavior: FakeSendBehavior): void {
    const key = email.trim().toLowerCase();
    const queue = this.behaviorsByRecipient.get(key) ?? [];
    queue.push(behavior);
    this.behaviorsByRecipient.set(key, queue);
  }

  addFailureRule(rule: FakeFailureRule): void {
    this.failureRules.push(rule);
  }

  clearFailureRules(): void {
    this.failureRules.length = 0;
  }

  async send(message: NewsletterMailMessage): Promise<NewsletterTransportReceipt> {
    const attempt = (this.attemptsByKey.get(message.idempotencyKey) ?? 0) + 1;
    this.attemptsByKey.set(message.idempotencyKey, attempt);

    const key = message.to.trim().toLowerCase();
    const queue = this.behaviorsByRecipient.get(key);
    const behavior = queue && queue.length > 0 ? queue.shift()! : this.defaultBehavior;
    if (behavior.mode === 'retryable_error') {
      throw new MailProviderError(behavior.code, behavior.message, true);
    }
    if (behavior.mode === 'permanent_error') {
      throw new MailProviderError(behavior.code, behavior.message, false);
    }

    for (const rule of this.failureRules) {
      const toMatches = !rule.to || rule.to.toLowerCase() === key;
      const attemptMatches = rule.attempt === undefined || rule.attempt === attempt;
      const kindMatches = !rule.messageKind || rule.messageKind === message.messageKind;
      if (toMatches && attemptMatches && kindMatches) {
        throw new MailProviderError(rule.code, rule.message, rule.retryable);
      }
    }

    this.seq += 1;
    const messageId = `fake_msg_${this.seq.toString().padStart(6, '0')}`;
    const headers = buildRfc8058Headers(
      message.listUnsubscribeUrl,
      message.listUnsubscribePost,
    );
    this.sent.push({
      message,
      ...(headers ? { headers } : {}),
      messageId,
      acceptedAtIso: new Date().toISOString(),
    });
    return {
      provider: 'fake',
      messageId,
      status: 'accepted',
      idempotencyKey: message.idempotencyKey,
    };
  }
}
