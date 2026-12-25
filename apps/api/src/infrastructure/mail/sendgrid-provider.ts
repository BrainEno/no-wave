/**
 * SendGrid.
 *
 * SendGrid's free plan carries 100 letters a day, which is more than this
 * repository sends; the plan's details live in
 * `docs/operations/mail-providers.md`.
 *
 * The API is a single POST to `/v3/mail/send` with a Bearer key. Two details
 * of that request are worth stating, because both have bitten people:
 *
 *   - The `from` object needs **both** an address and a name. A name of `""`
 *     is not the same as no name at all, and SendGrid refuses the first.
 *   - The personalisations carry the recipient, and SendGrid will not accept a
 *     request whose personalisation list and the `to` list disagree. This
 *     provider therefore builds the personalisation **from** the recipient
 *     rather than accepting both from the caller.
 *   - SendGrid `/v3/mail/send` does NOT support a native HTTP `Idempotency-Key`
 *     deduplication header; `idempotencyKey` is passed in `custom_args` for
 *     event webhook correlation and operator traceability only.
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

/** Where SendGrid's send endpoint lives. */
export const SENDGRID_ENDPOINT = "https://api.sendgrid.com/v3/mail/send";

/**
 * A SendGrid key.
 *
 * SendGrid keys start with `SG.` and are long. The check is a shape check, not
 * a verification: a key that does not look like one is a configuration
 * mistake, and saying so here is friendlier than a 401 from the provider.
 */
export function isSendGridApiKey(value: string): boolean {
  return /^SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/.test(value.trim());
}

/** Build the body SendGrid expects for one letter. */
export function buildSendGridBody(message: OutboundMail): Record<string, unknown> {
  const customHeaders = sanitizeOutboundMailHeaders(message.headers);
  const content: Array<{ type: string; value: string }> = [
    { type: "text/plain", value: message.text },
  ];
  if (message.html && message.html.trim().length > 0) {
    content.push({ type: "text/html", value: message.html });
  }
  const body: Record<string, unknown> = {
    personalizations: [{ to: [{ email: message.to, name: message.fromName }] }],
    from: { email: message.from, name: message.fromName },
    subject: message.subject,
    content,
  };
  if (customHeaders) {
    body.headers = customHeaders;
  }
  if (message.idempotencyKey && message.idempotencyKey.trim().length > 0) {
    body.custom_args = { idempotency_key: message.idempotencyKey.trim().slice(0, 256) };
  }
  return body;
}

/**
 * A SendGrid provider.
 *
 * The key is read from the environment by the caller and handed in here, so
 * this file never touches `process.env` and can be tested with a key that is
 * obviously not real.
 */
export function createSendGridProvider({
  apiKey,
  endpoint = SENDGRID_ENDPOINT,
  timeoutMs,
  fetchImpl = fetch,
}: {
  apiKey: string;
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): MailProvider {
  const key = apiKey.trim();
  if (key.length === 0) throw new TypeError("A SendGrid API key is required.");
  if (!isSendGridApiKey(key)) {
    throw new TypeError("The SendGrid API key is not shaped like one.");
  }
  return {
    kind: "sendgrid",
    async send(message: OutboundMail): Promise<MailDeliveryReceipt> {
      if (!isPlausibleMailAddress(message.to)) {
        throw new MailProviderError("MAIL_PROVIDER_REJECTED", "The mail provider rejected the recipient address.", false);
      }
      if (!isPlausibleMailAddress(message.from)) {
        throw new MailProviderError("MAIL_PROVIDER_REJECTED", "The mail provider rejected the sender address.", false);
      }
      const response = await postMailJson({
        url: endpoint,
        headers: { authorization: `Bearer ${key}` },
        body: buildSendGridBody(message),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        fetchImpl,
      });
      try {
        assertMailAccepted({ kind: "sendgrid", status: response.status, json: response.json, text: response.text });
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
      return { provider: "sendgrid", messageId: readProviderMessageId(response.json) };
    },
  };
}
