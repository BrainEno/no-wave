/**
 * The mail provider contract.
 *
 * Until now this repository had exactly one way to put a letter in somebody's
 * inbox: an SMTP submission relay (ADR 0015). That is the right transport for
 * an organisation with a relay of its own, and the wrong answer for a small
 * service: a relay needs an account, a domain and a DNS record, which is a
 * lot to ask of somebody who wants a free tier and a working password-reset
 * link tonight.
 *
 * The transactional providers that have a free plan all speak HTTP, and each
 * one shapes the request a little differently. So the contract here is the
 * **letter**, not the wire format: a provider knows how to turn one letter
 * into its own request, and nothing above it knows which provider it is.
 *
 * Two rules the whole layer rests on:
 *
 *   - **A provider never sees the API's business rules.** It receives a
 *     finished letter — a recipient, a subject, a body — and answers either
 *     "sent" or an error it can name.
 *   - **A provider never learns a secret it did not bring.** The API key is
 *     configuration, read from the environment by the provider itself, and it
 *     is never written into an error, a log line or an observation.
 *
 * The free plans are documented in `docs/operations/mail-providers.md`. None of
 * them needs a paid plan for the volume this repository produces, and the
 * layer does not require one.
 */

/** The providers this repository can talk to. */
export const MAIL_PROVIDER_KINDS = Object.freeze(["smtp", "sendgrid", "resend", "brevo"] as const);

/** One provider's name. */
export type MailProviderKind = (typeof MAIL_PROVIDER_KINDS)[number];

/**
 * Is this a provider this repository knows?
 *
 * A name outside the list is refused rather than guessed: `sendgrid ` with a
 * trailing space, or `mailgun`, is not a provider here, and answering with a
 * configuration error is better than answering with a delivery that never
 * happens.
 */
export function isMailProviderKind(value: unknown): value is MailProviderKind {
  return typeof value === "string" && (MAIL_PROVIDER_KINDS as readonly string[]).includes(value);
}

/**
 * The letter, ready to send.
 *
 * The body is plain text on purpose: every provider here can send it, and a
 * verification link that renders as a link is worth more than a letter that
 * renders as a design.
 */
export type OutboundMail = {
  /** The recipient's address. */
  readonly to: string;
  /** The sender's address. */
  readonly from: string;
  /** The sender's display name, when the provider shows one. */
  readonly fromName?: string;
  /** The subject line. */
  readonly subject: string;
  /** The body, including the link. */
  readonly text: string;
  /** Optional HTML body for rich newsletter/transactional messages. */
  readonly html?: string;
  /**
   * Optional RFC 5322 custom headers (for example `List-Unsubscribe` and
   * `List-Unsubscribe-Post: List-Unsubscribe=One-Click`).
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Optional provider-level idempotency key for safe retries on ambiguous
   * network timeouts (honoured natively by Resend via `Idempotency-Key` header
   * and attached as traceability metadata on providers without native support).
   */
  readonly idempotencyKey?: string;
};

const HEADER_NAME_PATTERN = /^[A-Za-z0-9-]+$/;

/**
 * Validates and sanitizes custom RFC 5322 mail headers to prevent CR/LF header
 * injection across SMTP and HTTP mail relays.
 */
export function sanitizeOutboundMailHeaders(
  headers?: Readonly<Record<string, string>>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const clean: Record<string, string> = {};
  let count = 0;
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim();
    if (!HEADER_NAME_PATTERN.test(name)) {
      throw new MailProviderError(
        "MAIL_PROVIDER_REJECTED",
        `Invalid outbound mail header name: ${name}`,
        false,
      );
    }
    if (/[\r\n\u0000]/.test(rawValue)) {
      throw new MailProviderError(
        "MAIL_PROVIDER_REJECTED",
        `Outbound mail header "${name}" contains illegal control characters.`,
        false,
      );
    }
    const value = rawValue.trim();
    if (value.length > 0) {
      clean[name] = value;
      count += 1;
    }
  }
  return count > 0 ? clean : undefined;
}


/**
 * What the provider said after it accepted the letter.
 *
 * The provider's own id is kept because it is the only handle an operator has
 * when a recipient says the letter never arrived — but it is only ever a
 * string the provider chose, and it is never a credential.
 */
export type MailDeliveryReceipt = {
  readonly provider: MailProviderKind;
  /** The provider's id for the accepted message, when it gives one. */
  readonly messageId: string | null;
};

/**
 * One provider.
 *
 * `send` either resolves with a receipt or throws a {@link MailProviderError}.
 * It never resolves with "probably fine": an uncertain outcome is an error,
 * because a letter that may or may not have been sent is exactly the case
 * where sending it twice is worse than admitting it failed.
 */
export type MailProvider = {
  readonly kind: MailProviderKind;
  send(message: OutboundMail): Promise<MailDeliveryReceipt>;
};

/**
 * A delivery failure the provider can name.
 *
 * `retryable` is the part that matters to the outbox: a rate limit or a
 * refused connection is worth another attempt, while a rejected key or a
 * malformed address is not, and retrying those only delays the operator
 * finding out that the configuration is wrong.
 */
export class MailProviderError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = "MailProviderError";
    this.code = code;
    this.retryable = retryable;
  }
}

/**
 * Why the deployment cannot send a letter right now.
 *
 * These are stable codes, not sentences: the Web tier turns them into its own
 * language, and an operator reads them in a log.
 */
export const MAIL_NOT_READY_REASONS = Object.freeze({
  /** The operator has not switched account mail on. */
  DISABLED: "MAIL_DISABLED",
  /** Mail is on, but no provider was chosen. */
  PROVIDER_UNSET: "MAIL_PROVIDER_UNSET",
  /** A provider was chosen, but its configuration is incomplete. */
  PROVIDER_INCOMPLETE: "MAIL_PROVIDER_INCOMPLETE",
} as const);

/** One reason a deployment cannot send a letter. */
export type MailNotReadyReason = (typeof MAIL_NOT_READY_REASONS)[keyof typeof MAIL_NOT_READY_REASONS];

/**
 * Whether this deployment can send a letter, and why not when it cannot.
 *
 * This is a **fact about the deployment**, not about a visitor: it says
 * whether the switch is on and whether the chosen provider is configured. It
 * names the provider and the reason, and nothing else — no host, no key, no
 * account, no address.
 */
export type MailCapability = {
  /** Whether the operator has switched account mail on at all. */
  readonly enabled: boolean;
  /** The provider that would be used, when one is chosen. */
  readonly provider: MailProviderKind | null;
  /** Whether a letter would actually be sent right now. */
  readonly ready: boolean;
  /** Why not, when it is not. */
  readonly reason: MailNotReadyReason | null;
};

/** A capability for a deployment that cannot send a letter. */
export function disabledMailCapability(reason: MailNotReadyReason = MAIL_NOT_READY_REASONS.DISABLED): MailCapability {
  return { enabled: false, provider: null, ready: false, reason };
}
