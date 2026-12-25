/**
 * Resend.
 *
 * Resend's free plan carries 3,000 letters a month and 100 a day; the plan's
 * details live in `docs/operations/mail-providers.md`.
 *
 * Its endpoint is a single POST to `/emails` with a Bearer key. Unlike
 * SendGrid, Resend puts the recipient **in the body** rather than in a
 * personalisation list, and it takes the sender as one string that may carry
 * a display name (`"Name <address>"`).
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

/** Where Resend's send endpoint lives. */
export const RESEND_ENDPOINT = "https://api.resend.com/emails";

/**
 * A Resend key.
 *
 * Resend keys start with `re_`. The check is a shape check; a key that does
 * not look like one is a configuration mistake worth naming here.
 */
export function isResendApiKey(value: string): boolean {
  return /^re_[A-Za-z0-9_-]{16,}$/.test(value.trim());
}

/**
 * The sender, as Resend wants it.
 *
 * A name is put in front of the address so the reader sees the name rather
 * than a bare mailbox. The address is checked separately: a name containing
 * an angle bracket would break the format, and the name here comes from the
 * operator's own configuration.
 */
export function buildResendFrom(message: OutboundMail): string {
  const name = (message.fromName ?? "").trim();
  if (name.length === 0) return message.from;
  const safeName = name.replace(/[<>",]/g, " ").trim();
  if (safeName.length === 0) return message.from;
  return `${safeName} <${message.from}>`;
}

/** Build the body Resend expects for one letter. */
export function buildResendBody(message: OutboundMail): Record<string, unknown> {
  const customHeaders = sanitizeOutboundMailHeaders(message.headers);
  const body: Record<string, unknown> = {
    from: buildResendFrom(message),
    to: [message.to],
    subject: message.subject,
    text: message.text,
  };
  if (message.html && message.html.trim().length > 0) {
    body.html = message.html;
  }
  if (customHeaders) {
    body.headers = customHeaders;
  }
  return body;
}

/**
 * A Resend provider.
 *
 * The key is handed in rather than read from the environment, so this file
 * never touches `process.env` and can be tested with a key that is obviously
 * not real.
 */
export function createResendProvider({
  apiKey,
  endpoint = RESEND_ENDPOINT,
  timeoutMs,
  fetchImpl = fetch,
}: {
  apiKey: string;
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): MailProvider {
  const key = apiKey.trim();
  if (key.length === 0) throw new TypeError("A Resend API key is required.");
  if (!isResendApiKey(key)) {
    throw new TypeError("The Resend API key is not shaped like one.");
  }
  return {
    kind: "resend",
    async send(message: OutboundMail): Promise<MailDeliveryReceipt> {
      if (!isPlausibleMailAddress(message.to)) {
        throw new MailProviderError("MAIL_PROVIDER_REJECTED", "The mail provider rejected the recipient address.", false);
      }
      if (!isPlausibleMailAddress(message.from)) {
        throw new MailProviderError("MAIL_PROVIDER_REJECTED", "The mail provider rejected the sender address.", false);
      }
      const requestHeaders: Record<string, string> = { authorization: `Bearer ${key}` };
      if (message.idempotencyKey && message.idempotencyKey.trim().length > 0) {
        requestHeaders["Idempotency-Key"] = message.idempotencyKey.trim().slice(0, 256);
      }
      const response = await postMailJson({
        url: endpoint,
        headers: requestHeaders,
        body: buildResendBody(message),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        fetchImpl,
      });
      try {
        assertMailAccepted({ kind: "resend", status: response.status, json: response.json, text: response.text });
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
      return { provider: "resend", messageId: readProviderMessageId(response.json) };
    },
  };
}
