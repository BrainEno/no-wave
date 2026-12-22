import { apiUrl, resolveUpstreamTimeoutMs, type ApiProxyConfig } from "./api.ts";
import { errorResponse, isRecord, jsonResponse } from "./http.ts";
import { upstreamTransportFor } from "./upstream.ts";
import { upstreamFailureResponse } from "./upstream-errors.ts";
import { upstreamJsonPayload } from "./upstream-response.ts";

/**
 * `GET /api/mail` — what the deployment can do about account mail.
 *
 * The browser needs this **before** it has an account: the sign-in page and
 * the recovery page both have to decide whether to show a form at all, and a
 * visitor who has never signed in has no session to ask with.
 *
 * It is a read of a fact about the deployment, not about a person, so it needs
 * no session and no Origin check — the same reasoning as the public article
 * routes. The answer names the provider and whether a letter would be sent;
 * it never carries a key, a host or an address, which is why it is safe to
 * relay unchanged.
 *
 * The proxy's job is to turn the API's answer into something the UI can rely
 * on. An upstream that is unreachable, or an answer that does not have the
 * expected shape, becomes a **definite** "mail is not ready" rather than a
 * guess: the UI must never tell a visitor "check your mailbox" when it could
 * not find out whether there is one.
 */

/** What the API answers with. */
export type MailCapability = {
  enabled: boolean;
  provider: "smtp" | "sendgrid" | "resend" | "brevo" | null;
  ready: boolean;
  reason: "MAIL_DISABLED" | "MAIL_PROVIDER_UNSET" | "MAIL_PROVIDER_INCOMPLETE" | null;
};

const PROVIDERS = new Set(["smtp", "sendgrid", "resend", "brevo"]);
const REASONS = new Set(["MAIL_DISABLED", "MAIL_PROVIDER_UNSET", "MAIL_PROVIDER_INCOMPLETE"]);

/**
 * Read the capability out of an upstream payload.
 *
 * `null` means "this is not a capability" — the answer is unusable, and the
 * caller must treat that as "not ready" rather than as a partially trusted
 * truth.
 */
export function readMailCapability(payload: unknown): MailCapability | null {
  if (!isRecord(payload)) return null;
  const data = isRecord(payload.data) ? payload.data : payload;
  if (typeof data.enabled !== "boolean" || typeof data.ready !== "boolean") return null;
  const provider = typeof data.provider === "string" && PROVIDERS.has(data.provider)
    ? (data.provider as MailCapability["provider"])
    : null;
  const reason = typeof data.reason === "string" && REASONS.has(data.reason)
    ? (data.reason as MailCapability["reason"])
    : null;
  return { enabled: data.enabled, provider, ready: data.ready, reason };
}

/**
 * The capability for a deployment that cannot answer.
 *
 * Mail off is the honest answer for a deployment whose API is unreachable:
 * the forms cannot work, so saying so is better than promising a letter.
 */
export function unavailableMailCapability(): MailCapability {
  return { enabled: false, provider: null, ready: false, reason: "MAIL_DISABLED" };
}

/**
 * `GET /api/mail` — the deployment's account-mail capability.
 */
export async function handleMailCapabilityRequest(
  request: Request,
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported for the mail capability.", 405);
  }
  const base = config.apiBaseUrl;
  if (!base) {
    // No API origin configured: there is no deployment to ask, so there is no
    // mail either. The UI shows the same notice it shows for a switched-off
    // deployment, which is true from the visitor's point of view.
    return jsonResponse({ data: unavailableMailCapability() }, 200);
  }
  const timeoutMs = resolveUpstreamTimeoutMs(config.upstreamTimeoutMs);
  const url = apiUrl(base, "api/v1/mail");
  let upstream: Awaited<ReturnType<ReturnType<typeof upstreamTransportFor>["request"]>>;
  try {
    upstream = await upstreamTransportFor(config).request(
      url,
      { method: "GET", headers: { accept: "application/json" } },
      { kind: "mail", timeoutMs, signal: request.signal, responseType: "json" },
    );
  } catch (error) {
    // The API could not be reached, so the capability is unknown. The answer
    // below is deliberately the conservative one.
    const failure = upstreamFailureResponse(error);
    if (failure.status >= 500) return jsonResponse({ data: unavailableMailCapability() }, 200);
    return failure;
  }
  if (upstream.status < 200 || upstream.status > 299) {
    if (upstream.status >= 500) return jsonResponse({ data: unavailableMailCapability() }, 200);
    return errorResponse("MAIL_CAPABILITY_UNAVAILABLE", "The mail capability could not be read.", upstream.status);
  }
  let payload: unknown;
  try {
    payload = upstreamJsonPayload(upstream);
  } catch {
    return jsonResponse({ data: unavailableMailCapability() }, 200);
  }
  const capability = readMailCapability(payload);
  if (!capability) return jsonResponse({ data: unavailableMailCapability() }, 200);
  return jsonResponse({ data: capability }, 200);
}
