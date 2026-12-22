/**
 * The HTTP every mail provider speaks, in one place.
 *
 * Three providers, three slightly different request shapes — and one shared
 * set of rules about what a **failure** means, because that is the part that
 * must not differ between them:
 *
 *   - A letter that was **accepted** is accepted. There is no half-accepted.
 *   - A **rate limit** or a **server-side** failure is worth another attempt.
 *   - A **rejected key** or a **malformed request** is not: retrying it only
 *     delays the operator finding out that the configuration is wrong.
 *   - A **timeout** is uncertain, and an uncertain letter must not be sent
 *     twice, so it is a failure the caller is told about rather than a
 *     silent success.
 *
 * Nothing here reads the recipient, the body or the key into an error message.
 * A provider's error body is copied verbatim only when it is short and free of
 * anything that could identify the recipient; otherwise a fixed sentence is
 * used. The recipient's address is a mailbox, and a mailbox in an error log is
 * the kind of detail that turns a log store into a mailing list.
 */

import { MailProviderError } from "../../application/mail-provider.ts";

/** How long one provider request may take before it is abandoned. */
export const MAIL_HTTP_TIMEOUT_MS = 5_000;

/** The most of a provider's answer this layer reads. */
export const MAIL_HTTP_MAX_RESPONSE_BYTES = 8_192;

/** The most of a provider's answer this layer keeps in an error. */
export const MAIL_HTTP_MAX_ERROR_TEXT = 400;

/** The headers a provider's answer may carry that this layer reads. */
export type MailHttpResponse = {
  status: number;
  /** The parsed body, when it is a JSON object. */
  json: Record<string, unknown> | null;
  /** The body as text, truncated. */
  text: string;
};

/**
 * Send one JSON request and read the answer.
 *
 * `fetchImpl` is injected so the providers can be tested without a network,
 * and so a deployment can supply its own transport later.
 */
export async function postMailJson({
  url,
  headers,
  body,
  timeoutMs = MAIL_HTTP_TIMEOUT_MS,
  fetchImpl = fetch,
}: {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<MailHttpResponse> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error: unknown) {
    // A refused connection, a DNS miss and a timeout all land here. The
    // message says which kind, without saying anything about the letter.
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new MailProviderError(
      timedOut ? "MAIL_PROVIDER_TIMEOUT" : "MAIL_PROVIDER_UNREACHABLE",
      timedOut ? "The mail provider did not answer in time." : "The mail provider could not be reached.",
      true,
    );
  }
  const text = await readBoundedText(response);
  return { status: response.status, json: parseJson(text), text };
}

/**
 * Read the body, but not more than a bound.
 *
 * A provider that answers with a megabyte of HTML — an error page from a
 * proxy — must not become a megabyte in the worker's memory. The stream is
 * cancelled as soon as the bound is passed.
 */
async function readBoundedText(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.byteLength;
    if (size > MAIL_HTTP_MAX_RESPONSE_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(next.value);
  }
  const text = Buffer.concat(chunks, size).toString("utf8");
  return text.length > MAIL_HTTP_MAX_RESPONSE_BYTES ? text.slice(0, MAIL_HTTP_MAX_RESPONSE_BYTES) : text;
}

/** Parse a body as a JSON object, or `null` when it is not one. */
export function parseJson(text: string): Record<string, unknown> | null {
  if (text.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Turn a provider's answer into either a receipt or an error.
 *
 * The status decides whether another attempt is worth making, and the body is
 * only read for a detail the operator can act on.
 */
export function assertMailAccepted({
  kind,
  status,
  json,
  text,
}: {
  kind: string;
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}): void {
  if (status >= 200 && status < 300) return;
  if (status === 429) {
    throw new MailProviderError("MAIL_PROVIDER_RATE_LIMITED", "The mail provider is rate limiting this account.", true);
  }
  if (status === 401 || status === 403) {
    throw new MailProviderError("MAIL_PROVIDER_UNAUTHORIZED", "The mail provider refused the configured credentials.", false);
  }
  if (status === 413) {
    throw new MailProviderError("MAIL_PROVIDER_TOO_LARGE", "The mail provider refused the letter as too large.", false);
  }
  if (status >= 400 && status < 500) {
    throw new MailProviderError("MAIL_PROVIDER_REJECTED", "The mail provider rejected the letter.", false);
  }
  if (status >= 500) {
    throw new MailProviderError("MAIL_PROVIDER_SERVER_ERROR", "The mail provider failed to accept the letter.", true);
  }
  throw new MailProviderError(
    "MAIL_PROVIDER_UNEXPECTED_STATUS",
    `The mail provider answered with an unexpected status (${status}).`,
    false,
  );
}

/**
 * The provider's own id for the accepted letter, when it gives one.
 *
 * Every provider names it differently, and none of them promises to name it at
 * all, so the reader tries the shapes it knows and gives up quietly.
 */
export function readProviderMessageId(json: Record<string, unknown> | null): string | null {
  if (!json) return null;
  for (const key of ["id", "message_id", "messageId"]) {
    const value = json[key];
    if (typeof value === "string" && value.length > 0 && value.length <= 200) return value;
  }
  const message = json.message;
  if (typeof message === "object" && message !== null) {
    const id = (message as Record<string, unknown>).id;
    if (typeof id === "string" && id.length > 0 && id.length <= 200) return id;
  }
  return null;
}

/**
 * A short, safe detail from a provider's error body.
 *
 * The detail is only kept when it is short and free of anything that looks
 * like an address or a link; otherwise it is dropped. A provider that echoes
 * the recipient back must not get the recipient into a log.
 */
export function readProviderErrorDetail(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAIL_HTTP_MAX_ERROR_TEXT) return null;
  if (trimmed.includes("@") || trimmed.includes("http://") || trimmed.includes("https://")) return null;
  return trimmed;
}

/**
 * Is this address one a provider will accept?
 *
 * The check is deliberately shallow — enough to catch a typo before it becomes
 * a provider's 400 — and it does not try to be a full RFC 5322 parser. The
 * API's own address normalisation is the authority on what an address is; this
 * is only here so a configuration mistake is caught locally.
 *
 * A control character anywhere is a refusal, not something to trim away: a
 * newline in an address is how a value becomes a second header, and trimming
 * it would turn a malformed value into a valid one instead of naming it.
 */
export function isPlausibleMailAddress(value: string): boolean {
  if (typeof value !== "string") return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 320) return false;
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return false;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (local.length > 64) return false;
  if (!domain.includes(".")) return false;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return false;
  if (/[\s<>,;"()[\]\\]/.test(trimmed)) return false;
  return /^[^@]+@[^@]+\.[^@]+$/.test(trimmed);
}
