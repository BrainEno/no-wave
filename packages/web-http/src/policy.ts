import { isRecord } from "./http.ts";

export const ACCESS_TOKEN_COOKIE = "nw_access";
export const REFRESH_TOKEN_COOKIE = "nw_refresh";

/**
 * Session *marker*, not a credential (`nw_session`).
 *
 * The two token cookies are deliberately scoped below `/` — the access token to
 * `/api/authoring`, the refresh token to `/api` — so a page render never sees
 * them and cannot leak them into a log, a cache or an error page. The cost of
 * that scoping is that a private page render cannot tell a signed-in visitor
 * from a signed-out one, and would have to redirect everyone.
 *
 * The marker closes exactly that gap and nothing more: it is scoped to `/`, is
 * readable by page JavaScript (it is *not* `HttpOnly`, so `SiteChrome` can read
 * it from `document.cookie`), and its value is the refresh expiry as unix
 * seconds. It grants no access — every byte of account data still comes from the
 * API behind the access token — and a forged or stale marker earns the forger an
 * empty shell that immediately redirects once the browser asks
 * `/api/authoring/session`. See ADR 0025.
 */
export const SESSION_MARKER_COOKIE = "nw_session";

export function setIdempotencyKeyHeader(headers: Headers, idempotencyKey?: string | null): void {
  if (idempotencyKey !== undefined && idempotencyKey !== null) {
    headers.set("idempotency-key", idempotencyKey);
  }
}

export type TokenSet = {
  accessToken: string;
  tokenType: "Bearer";
  accessExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
};

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function isTokenEnvelope(value: unknown): value is { data: TokenSet } {
  if (!isRecord(value) || !isRecord(value.data)) return false;
  const data = value.data;
  return typeof data.accessToken === "string" && data.accessToken.length > 30 &&
    data.tokenType === "Bearer" &&
    typeof data.refreshToken === "string" && /^[A-Za-z0-9_-]{43}$/.test(data.refreshToken) &&
    isTimestamp(data.accessExpiresAt) && isTimestamp(data.refreshExpiresAt);
}

export function tokenMaxAge(expiresAt: string, now = Date.now(), maximumSeconds = 30 * 24 * 60 * 60): number {
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.min(maximumSeconds, Math.floor((expiry - now) / 1000)));
}

const HOST_AUTHORITY_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::[1-9]\d{0,4})?$/i;

/**
 * Reject a mutation unless the browser-sent `Origin` is exactly the origin the
 * request was addressed to.
 *
 * `request.url` is not a trustworthy authority: Next.js builds it from the
 * hostname the server was started with, so `react-router dev --host 0.0.0.0` (and the
 * container `HOSTNAME=0.0.0.0` used by the Web image) produce
 * `http://0.0.0.0:3000/...` even though the browser used `localhost`,
 * `127.0.0.1` or a LAN address. Comparing against that value rejected every
 * same-origin mutation with `403 ORIGIN_REJECTED` for those hostnames.
 *
 * The `Host` header is what the browser actually addressed, so prefer it, and
 * fall back to `request.url` when it is absent or malformed. The comparison
 * stays an exact origin equality (scheme, host and port), so a foreign origin,
 * a different port or a scheme downgrade is still rejected. When TLS is
 * terminated at a trusted edge, `forwardedProto` supplies the browser-facing
 * scheme, as it already does for secure cookies. The edge must overwrite this
 * header rather than forwarding an untrusted client-supplied value.
 */
export function isSameOriginMutation(
  requestUrl: string,
  originHeader: string | null,
  hostHeader: string | null = null,
  forwardedProto: string | null = null,
): boolean {
  if (!originHeader) return false;
  try {
    const request = new URL(requestUrl);
    const origin = new URL(originHeader);
    if (originHeader !== origin.origin) return false;
    if (origin.protocol !== "http:" && origin.protocol !== "https:") return false;
    const authority = typeof hostHeader === "string" && HOST_AUTHORITY_PATTERN.test(hostHeader)
      ? hostHeader
      : request.host;
    const forwarded = forwardedProto?.split(",")[0]?.trim().toLowerCase();
    const protocol = forwarded === "http" || forwarded === "https" ? `${forwarded}:` : request.protocol;
    return origin.origin === `${protocol}//${authority}`;
  } catch {
    return false;
  }
}

/**
 * The same-origin check for a browser-facing request, read from the request
 * itself.
 *
 * Every mutation route calls this, and every one of them calls it the same
 * way, because the four inputs are one decision: the browser-sent `Origin`, the
 * authority the browser addressed, the scheme of that authority, and — when a
 * trusted edge terminated TLS — the scheme the browser actually used.
 *
 * The last input is the one that used to be forgotten. A request that reached
 * this process over plain HTTP behind a TLS-terminating edge has an
 * `http:` request URL and an `https:` browser origin, so a check that compared
 * only the first two refused **every** legitimate same-origin mutation with
 * `403 ORIGIN_REJECTED` — on the hosted shape, where the edge always terminates
 * TLS. Three routes consulted the forwarded scheme and the rest did not, which
 * made the failure look like a property of the route rather than of the
 * deployment.
 *
 * Consulting the forwarded scheme does not weaken the check. The browser's
 * `Origin` is the one input an attacker cannot forge, and it still has to match
 * the authority exactly; the forwarded scheme only decides which scheme that
 * exact authority is compared under.
 */
export function isSameOriginRequest(request: Request): boolean {
  return isSameOriginMutation(
    request.url,
    request.headers.get("origin"),
    request.headers.get("host"),
    request.headers.get("x-forwarded-proto"),
  );
}

export function safeRedirectPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") ||
      value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) return "/write";
  try {
    const parsed = new URL(value, "https://no-wave.invalid");
    if (parsed.origin !== "https://no-wave.invalid") return "/write";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/write";
  }
}
