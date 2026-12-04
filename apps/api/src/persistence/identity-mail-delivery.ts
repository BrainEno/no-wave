import {
  IDENTITY_MAIL_EVENT_TYPE,
  identityMailEventKey,
  type IdentityMailDeliveryObservation,
  type IdentityMailLookupStore,
  type IdentityMailOutboxPayload,
  type IdentityTokenPurpose,
} from "../application/identity-mail-contract.ts";
import { identityMailContent, isMailEnabled, resolveIdentityMailer, type IdentityMailer } from "../application/identity-mailer.ts";
import type { StoredOutboxEvent } from "../application/persistence-ports.ts";
import { openIdentityMailLink } from "../security/identity-mail-link.ts";

const PURPOSES: readonly IdentityTokenPurpose[] = Object.freeze(["password_reset", "email_verification"]);
const PAYLOAD_KEYS = Object.freeze(["purpose", "tokenHash", "encryptedLink"]);
const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function payloadFor(event: StoredOutboxEvent): IdentityMailOutboxPayload {
  if (!event || event.event_type !== IDENTITY_MAIL_EVENT_TYPE || typeof event.event_key !== "string" ||
      typeof event.aggregate_id !== "string") {
    throw new TypeError("Unsupported or malformed identity mail event.");
  }
  let payload: unknown = event.payload;
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); }
    catch { throw new TypeError("Identity mail event payload is malformed JSON."); }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("Identity mail event payload is malformed.");
  }
  const row = payload as Record<string, unknown>;
  if (Object.keys(row).length !== PAYLOAD_KEYS.length || Object.keys(row).some(key => !PAYLOAD_KEYS.includes(key)) ||
      !PURPOSES.includes(row.purpose as IdentityTokenPurpose) || typeof row.tokenHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.tokenHash) || typeof row.encryptedLink !== "string" ||
      row.encryptedLink.length < 1 || row.encryptedLink.length > 8192) {
    throw new TypeError("Identity mail event payload is malformed.");
  }
  const result = row as IdentityMailOutboxPayload;
  if (event.event_key !== identityMailEventKey(result.purpose, result.tokenHash)) {
    throw new TypeError("Identity mail event key does not match its payload.");
  }
  return result;
}

function safeError(error: unknown): { code: string; errorName: string } {
  const code = (error as { code?: unknown } | null)?.code;
  const name = error instanceof Error ? error.name : "Error";
  return {
    code: typeof code === "string" && SAFE_CODE.test(code) ? code : "MAIL_FAILED",
    errorName: SAFE_CODE.test(name) ? name : "Error",
  };
}

/**
 * Deliver an identity-mail outbox row. The outbox contains only an authenticated
 * ciphertext and a digest; the bearer link is opened in worker memory immediately
 * before SMTP and is never included in observations or logs.
 */
export function createIdentityMailDelivery({
  store,
  env = process.env,
  mailer = resolveIdentityMailer(env),
  onDelivery = null,
}: {
  store: IdentityMailLookupStore;
  env?: NodeJS.ProcessEnv;
  mailer?: IdentityMailer;
  onDelivery?: ((observation: IdentityMailDeliveryObservation) => void) | null;
}) {
  if (!store || typeof store.findIdentityMailDelivery !== "function") {
    throw new TypeError("A store with identity-mail lookup is required.");
  }
  if (!mailer || typeof mailer.send !== "function") throw new TypeError("An identity mailer is required.");

  function observe(observation: IdentityMailDeliveryObservation): void {
    try { onDelivery?.(observation); }
    catch { /* Metrics and logs cannot change durable delivery state. */ }
  }

  return async function deliverIdentityMail(event: StoredOutboxEvent): Promise<void> {
    const payload = payloadFor(event);
    const startedAt = Date.now();
    const elapsed = () => Math.max(0, Date.now() - startedAt);
    if (!isMailEnabled(env)) {
      observe({ eventId: event.id, purpose: payload.purpose, outcome: "skipped", durationMs: elapsed(), code: "MAIL_DISABLED" });
      return;
    }
    try {
      const recipient = await store.findIdentityMailDelivery({ tokenHash: payload.tokenHash, purpose: payload.purpose });
      if (!recipient || recipient.userId !== event.aggregate_id) {
        observe({ eventId: event.id, purpose: payload.purpose, outcome: "skipped", durationMs: elapsed(), code: "IDENTITY_TOKEN_INACTIVE" });
        return;
      }
      const link = openIdentityMailLink({
        encryptedLink: payload.encryptedLink, purpose: payload.purpose, tokenHash: payload.tokenHash, env,
      });
      const content = identityMailContent(payload.purpose);
      await mailer.send({ to: recipient.email, purpose: payload.purpose, ...content, link });
      observe({ eventId: event.id, purpose: payload.purpose, outcome: "sent", durationMs: elapsed() });
    } catch (error: unknown) {
      observe({
        eventId: event.id,
        purpose: payload.purpose,
        outcome: "failed",
        durationMs: elapsed(),
        ...safeError(error),
      });
      throw error;
    }
  };
}
