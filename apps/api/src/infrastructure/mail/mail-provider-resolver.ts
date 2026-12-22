/**
 * Which provider this deployment uses.
 *
 * The operator chooses with `MAIL_PROVIDER`: `smtp`, `sendgrid`, `resend` or
 * `brevo`. Everything else — the key, the sender's name, the timeout — is
 * read from the environment too, and **never** from a request, a query
 * parameter or a database row. A visitor cannot pick the provider a letter
 * goes through.
 *
 * The resolver is the only place that reads the environment for the provider
 * layer, and it answers two questions:
 *
 *   - **Can this deployment send a letter?** (`resolveMailCapability`)
 *   - **Which provider is it?** (`resolveMailProvider`)
 *
 * The first is what the API and the Web tier show; the second is what the
 * worker uses. They must agree, so they are answered by the same code.
 */

import {
  MAIL_NOT_READY_REASONS,
  isMailProviderKind,
  type MailCapability,
  type MailProvider,
  type MailProviderKind,
} from "../../application/mail-provider.ts";
import { isMailEnabled } from "../../application/mail-switch.ts";
import { createBrevoProvider, isBrevoKeyStyle, type BrevoKeyStyle } from "./brevo-provider.ts";
import { createResendProvider, isResendApiKey } from "./resend-provider.ts";
import { createSendGridProvider, isSendGridApiKey } from "./sendgrid-provider.ts";

/** The provider an SMTP deployment uses. */
export const SMTP_PROVIDER_KIND = "smtp";

/**
 * The provider the environment asks for.
 *
 * No value means SMTP: that is what this repository did before there was a
 * choice, and a deployment that upgrades must keep working without anyone
 * touching its configuration.
 *
 * The name is trimmed and lowercased, so `MAIL_PROVIDER=SendGrid` works. It is
 * an operator's configuration value, not a visitor's input, and there is no
 * reason to make the spelling of a vendor's name a trap.
 */
export function resolveMailProviderKind(env: NodeJS.ProcessEnv = process.env): MailProviderKind | null {
  const raw = typeof env.MAIL_PROVIDER === "string" ? env.MAIL_PROVIDER.trim().toLowerCase() : "";
  if (raw.length === 0) return SMTP_PROVIDER_KIND;
  return isMailProviderKind(raw) ? raw : null;
}

/** The sender's address, when one is configured. */
export function resolveMailFrom(env: NodeJS.ProcessEnv = process.env): string {
  const raw = typeof env.MAIL_FROM === "string" ? env.MAIL_FROM.trim() : "";
  return raw;
}

/** The sender's display name, when one is configured. */
export function resolveMailFromName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = typeof env.MAIL_FROM_NAME === "string" ? env.MAIL_FROM_NAME.trim() : "";
  return raw.length > 0 ? raw : undefined;
}

/**
 * Each provider's key, read from its own variable.
 *
 * The names are read one by one rather than through a table, so that the
 * configuration inventory's scanner can see which variable belongs to which
 * provider — a table lookup hides that from anything that reads the source.
 */
export function resolveSendGridApiKey(env: NodeJS.ProcessEnv = process.env): string {
  return typeof env.MAIL_SENDGRID_API_KEY === "string" ? env.MAIL_SENDGRID_API_KEY.trim() : "";
}

/** Resend's key. */
export function resolveResendApiKey(env: NodeJS.ProcessEnv = process.env): string {
  return typeof env.MAIL_RESEND_API_KEY === "string" ? env.MAIL_RESEND_API_KEY.trim() : "";
}

/** Brevo's key. */
export function resolveBrevoApiKey(env: NodeJS.ProcessEnv = process.env): string {
  return typeof env.MAIL_BREVO_API_KEY === "string" ? env.MAIL_BREVO_API_KEY.trim() : "";
}

/** How Brevo's key is presented. */
export function resolveBrevoKeyStyle(env: NodeJS.ProcessEnv = process.env): BrevoKeyStyle {
  const raw = typeof env.MAIL_BREVO_KEY_STYLE === "string" ? env.MAIL_BREVO_KEY_STYLE.trim().toLowerCase() : "";
  return isBrevoKeyStyle(raw) ? raw : "api-key";
}

/**
 * The timeout one provider request may take.
 *
 * A typo must not become an unbounded wait, so an unusable value falls back
 * to the default instead of being passed on.
 */
export function resolveMailProviderTimeoutMs(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = typeof env.MAIL_PROVIDER_TIMEOUT_MS === "string" ? env.MAIL_PROVIDER_TIMEOUT_MS.trim() : "";
  if (!/^[1-9]\d*$/.test(raw)) return undefined;
  return Math.min(Number(raw), 60_000);
}

/**
 * The hosts a loopback endpoint may live on.
 *
 * A local relay is the one place where plain HTTP is acceptable, and it is the
 * same rule the SMTP path already uses for `MAIL_SMTP_SECURITY=none`: the
 * traffic never leaves the machine, so there is no wire to sniff. Everything
 * else must be HTTPS.
 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "::1", "localhost"]);

/**
 * The endpoint one provider request goes to.
 *
 * Most deployments never set this: each provider's default endpoint is the
 * right one. It exists because two real situations need another address:
 *
 *   - **SendGrid's EU region.** A deployment whose readers are in the EU can
 *     use `https://api.eu.sendgrid.com/v3/mail/send`, which keeps the traffic
 *     inside the region the account was opened in.
 *   - **A gateway in front of the provider.** Some deployments route provider
 *     traffic through their own egress.
 *
 * The value must be an absolute `https:` URL, except on a loopback host where
 * plain HTTP is allowed for a local relay. Anything else is refused: an
 * endpoint that is not HTTPS would put the API key on the wire in the clear,
 * and a relative or malformed one would send the letter somewhere nobody
 * intended.
 */
export function resolveMailProviderEndpoint(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = typeof env.MAIL_PROVIDER_ENDPOINT === "string" ? env.MAIL_PROVIDER_ENDPOINT.trim() : "";
  if (raw.length === 0) return null;
  try {
    const url = new URL(raw);
    const loopback = LOOPBACK_HOSTS.has(url.hostname);
    if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) return null;
    if (url.username !== "" || url.password !== "") return null;
    if (url.search !== "" || url.hash !== "") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Whether this provider's key is one it would accept.
 *
 * A shape check, not a verification: it catches a value that was pasted from
 * the wrong place — a password, a placeholder, a truncated key — without a
 * network call. The capability and the resolver must agree on this, because
 * the capability is what the interface shows: a deployment that says "ready"
 * and then cannot build a provider would send a visitor to an empty mailbox.
 */
export function isUsableProviderKey(kind: Exclude<MailProviderKind, "smtp">, key: string): boolean {
  if (kind === "sendgrid") return isSendGridApiKey(key);
  if (kind === "resend") return isResendApiKey(key);
  // Brevo's keys are opaque strings with no documented prefix, so their shape
  // cannot be checked. Presence is all there is to know.
  return key.length > 0;
}

/**
 * What this deployment can do about account mail.
 *
 * The answer names the provider and whether it is ready. It says nothing
 * about the key, the sender or the relay: this value can be shown to a
 * visitor, and it is the only thing about the configuration that is.
 */
export function resolveMailCapability(env: NodeJS.ProcessEnv = process.env): MailCapability {
  if (!isMailEnabled(env)) {
    return { enabled: false, provider: null, ready: false, reason: MAIL_NOT_READY_REASONS.DISABLED };
  }
  const kind = resolveMailProviderKind(env);
  if (kind === null) {
    return { enabled: true, provider: null, ready: false, reason: MAIL_NOT_READY_REASONS.PROVIDER_UNSET };
  }
  if (kind === SMTP_PROVIDER_KIND) {
    const host = typeof env.MAIL_SMTP_HOST === "string" ? env.MAIL_SMTP_HOST.trim() : "";
    const from = resolveMailFrom(env);
    const ready = host.length > 0 && from.length > 0;
    return {
      enabled: true,
      provider: SMTP_PROVIDER_KIND,
      ready,
      reason: ready ? null : MAIL_NOT_READY_REASONS.PROVIDER_INCOMPLETE,
    };
  }
  const key = resolveProviderKey(kind, env);
  const from = resolveMailFrom(env);
  const ready = isUsableProviderKey(kind, key) && from.length > 0;
  return {
    enabled: true,
    provider: kind,
    ready,
    reason: ready ? null : MAIL_NOT_READY_REASONS.PROVIDER_INCOMPLETE,
  };
}

/**
 * The key for one provider, from that provider's own variable.
 *
 * Only the provider that was chosen is read: a deployment that holds two keys
 * must not have both of them read on every request, and a key for a provider
 * that is not in use is not part of this deployment's configuration at all.
 */
export function resolveProviderKey(kind: Exclude<MailProviderKind, "smtp">, env: NodeJS.ProcessEnv = process.env): string {
  if (kind === "sendgrid") return resolveSendGridApiKey(env);
  if (kind === "resend") return resolveResendApiKey(env);
  return resolveBrevoApiKey(env);
}

/**
 * The provider this deployment uses.
 *
 * `null` means there is none to build: mail is off, the provider name is not
 * one this repository knows, or the provider's configuration is incomplete.
 * The caller decides what to do with that — the worker refuses to pretend a
 * letter was sent.
 */
export function resolveMailProvider(env: NodeJS.ProcessEnv = process.env): MailProvider | null {
  if (!isMailEnabled(env)) return null;
  const kind = resolveMailProviderKind(env);
  if (kind === null) return null;
  const timeoutMs = resolveMailProviderTimeoutMs(env);
  try {
    if (kind === SMTP_PROVIDER_KIND) return null; // SMTP is the relay path, not an HTTP provider.
    const endpoint = resolveMailProviderEndpoint(env);
    if (kind === "sendgrid") {
      const key = resolveSendGridApiKey(env);
      if (!isUsableProviderKey(kind, key)) return null;
      return createSendGridProvider({ apiKey: key, ...(endpoint === null ? {} : { endpoint }), ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    }
    if (kind === "resend") {
      const key = resolveResendApiKey(env);
      if (!isUsableProviderKey(kind, key)) return null;
      return createResendProvider({ apiKey: key, ...(endpoint === null ? {} : { endpoint }), ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    }
    const key = resolveBrevoApiKey(env);
    if (!isUsableProviderKey(kind, key)) return null;
    return createBrevoProvider({ apiKey: key, keyStyle: resolveBrevoKeyStyle(env), ...(endpoint === null ? {} : { endpoint }), ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  } catch {
    // A key that is not shaped like a key is a configuration mistake. The
    // resolver answers "there is no provider" and the caller says so; it does
    // not throw from a place that has no way to explain itself.
    return null;
  }
}
