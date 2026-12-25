/**
 * Newsletter Mail Transport Abstraction.
 *
 * Bridges NewsletterOrchestratorService to No Wave's real MailProvider layer
 * (`smtp`, `sendgrid`, `resend`, `brevo`), enforces RFC 8058 One-Click
 * Unsubscribe metadata, and refuses to fabricate delivery when production
 * mail credentials are not configured.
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
  readonly listUnsubscribeUrl: string;
  readonly listUnsubscribePost: 'List-Unsubscribe=One-Click';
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

export interface NewsletterMailTransport {
  readonly kind: MailProviderKind | 'fake' | 'unconfigured';
  readonly isProductionReady: boolean;
  send(message: NewsletterMailMessage): Promise<NewsletterTransportReceipt>;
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
    async send(message: NewsletterMailMessage): Promise<NewsletterTransportReceipt> {
      const unsubscribeFooter = `\n\n---\nOne-Click Unsubscribe (RFC 8058): ${message.listUnsubscribeUrl}`;
      const receipt = await options.provider.send({
        to: message.to,
        from: options.from,
        fromName: options.fromName,
        subject: message.subject,
        text: `${message.text}${unsubscribeFooter}`,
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
  readonly messageId: string;
  readonly acceptedAtIso: string;
}

export type FakeSendBehavior =
  | { readonly mode: 'accept' }
  | { readonly mode: 'retryable_error'; readonly code: string; readonly message: string }
  | { readonly mode: 'permanent_error'; readonly code: string; readonly message: string };

/**
 * Explicitly marked Fake Provider strictly for automated unit and database
 * integration tests. Never use in production deployments.
 */
export class FakeNewsletterMailTransport implements NewsletterMailTransport {
  readonly kind = 'fake' as const;
  readonly isProductionReady = false;
  readonly sent: FakeSentRecord[] = [];
  private readonly behaviorsByRecipient = new Map<string, FakeSendBehavior[]>();
  private defaultBehavior: FakeSendBehavior = { mode: 'accept' };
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

  async send(message: NewsletterMailMessage): Promise<NewsletterTransportReceipt> {
    const key = message.to.trim().toLowerCase();
    const queue = this.behaviorsByRecipient.get(key);
    const behavior = queue && queue.length > 0 ? queue.shift()! : this.defaultBehavior;

    if (behavior.mode === 'retryable_error') {
      throw new MailProviderError(behavior.code, behavior.message, true);
    }
    if (behavior.mode === 'permanent_error') {
      throw new MailProviderError(behavior.code, behavior.message, false);
    }

    this.seq += 1;
    const messageId = `fake_msg_${this.seq.toString().padStart(6, '0')}`;
    this.sent.push({
      message,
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
