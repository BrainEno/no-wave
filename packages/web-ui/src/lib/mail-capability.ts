/**
 * The account-mail capability, as the UI reads it.
 *
 * The Web tier used to have a single boolean: `MAIL_ENABLED`. That boolean
 * answers one question — "did the operator switch account mail on?" — and it
 * is still the switch. But it cannot answer the question a visitor actually
 * has: **"will a letter reach me if I ask for one?"**
 *
 * With more than one transport there is a third state the boolean could not
 * express: mail is on, the provider is chosen, and the provider's
 * configuration is incomplete. In that state the API **refuses** the request
 * (`409 MAIL_PROVIDER_NOT_READY`), but a visitor who never reaches the API
 * still needs to be told why — and the refusal arrives at a page that has
 * already rendered a form. This module exists so the interface can tell the
 * truth instead.
 *
 * The answer comes from the API (`GET /api/v1/mail`), relayed by the BFF
 * (`packages/web-http/src/mail.ts`). It is a fact about the deployment, not
 * about a person, and it carries no credential.
 *
 * This module is pure and has no framework dependency, so both the server
 * render and the browser can use it.
 */

/** The transports this service knows. */
export const MAIL_PROVIDERS = Object.freeze(["smtp", "sendgrid", "resend", "brevo"] as const);

/** One transport's name. */
export type MailProviderName = (typeof MAIL_PROVIDERS)[number];

/** Why a letter would not be sent. */
export const MAIL_NOT_READY_REASONS = Object.freeze([
  "MAIL_DISABLED",
  "MAIL_PROVIDER_UNSET",
  "MAIL_PROVIDER_INCOMPLETE",
] as const);

/** One reason a letter would not be sent. */
export type MailNotReadyReason = (typeof MAIL_NOT_READY_REASONS)[number];

/** What a deployment can do about account mail. */
export type MailCapability = {
  /** Whether the operator switched account mail on. */
  readonly enabled: boolean;
  /** The transport that would be used. */
  readonly provider: MailProviderName | null;
  /** Whether a letter would actually be sent right now. */
  readonly ready: boolean;
  /** Why not, when it is not. */
  readonly reason: MailNotReadyReason | null;
};

/**
 * The capability of a deployment whose mail is off.
 *
 * The default, and the answer every deployment starts with.
 */
export function disabledMailCapability(): MailCapability {
  return { enabled: false, provider: null, ready: false, reason: "MAIL_DISABLED" };
}

/**
 * The capability of a deployment whose capability could not be established.
 *
 * The API was unreachable, or its answer did not have the expected shape.
 * This is the same as "off", and that is deliberate: an unknown capability is
 * not a reason to promise a letter. The interface's job is to avoid sending a
 * visitor to an empty mailbox, and "we could not find out" is exactly the
 * situation in which that happens.
 */
export function unknownMailCapability(): MailCapability {
  return disabledMailCapability();
}

/**
 * Read a capability out of an answer.
 *
 * Both the bare shape and the API's `{ data: … }` envelope are accepted, so
 * the same function reads the API's answer and the BFF's relay of it.
 *
 * `null` for anything that does not have the shape, so a caller cannot act on
 * a half-understood answer. An unusable answer is treated as "off" rather
 * than as "on": promising a letter that may not arrive is the worse mistake.
 */
export function readMailCapability(payload: unknown): MailCapability | null {
  if (typeof payload !== "object" || payload === null) return null;
  const envelope = payload as Record<string, unknown>;
  const record = typeof envelope.data === "object" && envelope.data !== null && !Array.isArray(envelope.data)
    ? envelope.data as Record<string, unknown>
    : envelope;
  if (typeof record.enabled !== "boolean" || typeof record.ready !== "boolean") return null;
  const provider = typeof record.provider === "string" && (MAIL_PROVIDERS as readonly string[]).includes(record.provider)
    ? (record.provider as MailProviderName)
    : null;
  const reason = typeof record.reason === "string" && (MAIL_NOT_READY_REASONS as readonly string[]).includes(record.reason)
    ? (record.reason as MailNotReadyReason)
    : null;
  return { enabled: record.enabled, provider, ready: record.ready, reason };
}

/**
 * Would a letter actually be sent?
 *
 * The question the interface asks before offering a recovery form. It is
 * `ready` and nothing else: a deployment that is on but not ready must be
 * treated as not ready, because that is the state where the promise breaks.
 */
export function canSendMail(capability: MailCapability | null | undefined): boolean {
  return Boolean(capability?.ready);
}

/**
 * Why the interface should not offer a recovery form.
 *
 * `null` when a letter would be sent. The reasons are ordered by what the
 * visitor can act on: "this site cannot mail" is a fact, while "this site
 * cannot mail *yet*" is an apology.
 */
export function mailBlockReason(capability: MailCapability | null | undefined): MailNotReadyReason | null {
  if (!capability) return "MAIL_DISABLED";
  if (capability.ready) return null;
  if (capability.reason) return capability.reason;
  return capability.enabled ? "MAIL_PROVIDER_INCOMPLETE" : "MAIL_DISABLED";
}

/**
 * The provider's name, for a page that wants to say which transport is in
 * use. `null` when there is none to name.
 */
export function mailProviderLabel(capability: MailCapability | null | undefined): string | null {
  const provider = capability?.provider;
  if (!provider) return null;
  switch (provider) {
    case "sendgrid": return "SendGrid";
    case "resend": return "Resend";
    case "brevo": return "Brevo";
    case "smtp": return "SMTP";
    default: return null;
  }
}
