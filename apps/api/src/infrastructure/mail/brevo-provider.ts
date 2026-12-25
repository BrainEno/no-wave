/**
 * Brevo (formerly Sendinblue).
 *
 * Brevo's free plan carries 300 letters a day; the plan's details live in
 * `docs/operations/mail-providers.md`.
 *
 * Its endpoint is a single POST to `/v3/smtp/email` with a key that may be
 * sent as `api-key` or as `Bearer`. Brevo accepts both, and the header a
 * deployment configured is the header that is used — an operator who pasted a
 * key into a Bearer-only field should not have to wonder which one is in use.
 *
 * Note on idempotency: Brevo `/v3/smtp/email` does NOT offer a native HTTP
 * `Idempotency-Key` deduplication header. When `idempotencyKey` is provided,
 * it is recorded in `headers['X-NoWave-Idempotency-Key']` for traceability,
 * while deduplication is enforced by No Wave's persistent outbox ledger.
 */

import {
  MailProviderError,
  sanitizeOutboundMailHeaders,
  type MailDeliveryReceipt,
  type MailProvider,
  type OutboundMail,
} from "../../application/mail-provider.ts";
import {
  assertMailAccepted,
  isPlausibleMailAddress,
  postMailJson,
  readProviderErrorDetail,
  readProviderMessageId,
} from "./mail-http.ts";

/** Where Brevo's send endpoint lives. */
export const BREVO_ENDPOINT = "https://api.brevo.com/v3/smtp/email";

/** How Brevo's key may be presented. */
export const BREVO_KEY_STYLES = Object.freeze(["bearer", "api-key"] as const);

/** One way of presenting the key. */
export type BrevoKeyStyle = (typeof BREVO_KEY_STYLES)[number];

/** Is this a presentation Brevo accepts? */
export function isBrevoKeyStyle(value: unknown): value is BrevoKeyStyle {
  return typeof value === "string" && (BREVO_KEY_STYLES as readonly string[]).includes(value);
}

/** Build the body Brevo expects for one letter. */
export function buildBrevoBody(message: OutboundMail): Record<string, unknown> {
  const mergedHeadersInput: Record<string, string> = {
    ...(message.headers ?? {}),
    ...(message.idempotencyKey && message.idempotencyKey.trim().length > 0
      ? { "X-NoWave-Idempotency-Key": message.idempotencyKey.trim().slice(0, 256) }
      : {}),
  };
  const customHeaders =
    Object.keys(mergedHeadersInput).length > 0
      ? sanitizeOutboundMailHeaders(mergedHeadersInput)
      : undefined;
  const body: Record<string, unknown> = {
    sender: { name: (message.fromName ?? "").trim() || undefined, email: message.from },
    to: [{ email: message.to }],
    subject: message.subject,
    text: { content: message.text },
  };
  if (message.html && message.html.trim().length > 0) {
    body.htmlContent = message.html;
    body.textContent = message.text;
  }
  if (customHeaders) {
    body.headers = customHeaders;
  }
  return body;
}

/**
 * A Brevo provider.
 *
 * The key is handed in rather than read from the environment, so this file
 * never touches `process.env` and can be tested with a key that is obviously
 * not real.
 */
export function createBrevoProvider({
  apiKey,
  keyStyle = "api-key",
  endpoint = BREVO_ENDPOINT,
  timeoutMs,
  fetchImpl = fetch,
}: {
  apiKey: string;
  keyStyle?: BrevoKeyStyle;
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): MailProvider {
  const key = apiKey.trim();
  if (key.length === 0) throw new TypeError("A Brevo API key is required.");
  if (!isBrevoKeyStyle(keyStyle)) throw new TypeError("The Brevo key style is not one Brevo accepts.");
  return {
    kind: "brevo",
    async send(message: OutboundMail): Promise<MailDeliveryReceipt> {
      if (!isPlausibleMailAddress(message.to)) {
        throw new MailProviderError("MAIL_PROVIDER_REJECTED", "The mail provider rejected the recipient address.", false);
      }
      if (!isPlausibleMailAddress(message.from)) {
        throw new MailProviderError("MAIL_PROVIDER_REJECTED", "The mail provider rejected the sender address.", false);
      }
      const response = await postMailJson({
        url: endpoint,
        headers: keyStyle === "bearer" ? { authorization: `Bearer ${key}` } : { "api-key": key },
        body: buildBrevoBody(message),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        fetchImpl,
      });
      try {
        assertMailAccepted({ kind: "brevo", status: response.status, json: response.json, text: response.text });
      } catch (error: unknown) {
        const rawDetail = readProviderErrorDetail(response.text);
        const detail = rawDetail ? rawDetail.split(key).join("[redacted]") : rawDetail;
        if (detail) {
          throw new MailProviderError(
            (error as MailProviderError).code,
            `The mail provider rejected the letter: ${detail}`,
            (error as MailProviderError).retryable,
          );
        }
        throw error;
      }
      return { provider: "brevo", messageId: readProviderMessageId(response.json) };
    },
  };
}
