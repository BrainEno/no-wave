import type { RestRouteContext } from "./context.ts";
import { sendServiceError } from "../http.ts";
import { resolveReadRateLimitPolicy } from "../../../application/rate-limit.ts";

/**
 * The read rate-limit middleware, dispatched as a group so a throttled
 * directory read is rejected before any route body touches persistence.
 *
 * It is the read counterpart of `write-rate-limit.ts` and it uses the same
 * durable bucket store, the same `RATE_LIMITED` answer and the same
 * `Retry-After` header. What differs is the subject: a write is charged to the
 * account that made it, a directory read is charged to the address it came
 * from, because the four directory reads are public and the caller does not
 * need an account to make them.
 *
 * The address is the one the transport already resolved (`ctx.clientAddress`):
 * the signed BFF address when the bridge is configured, otherwise the socket
 * peer or the configured trusted-proxy hop. `X-Forwarded-For` is never read
 * here — a header the client can write must not be able to pick its own
 * bucket.
 *
 * The admission lease is taken before this group runs, so a burst is shed with
 * a `503 COLLECTION_BUSY` and no database write at all, and this budget is what
 * bounds the *sustained* rate afterwards. Both halves are needed: the pool
 * bounds how much runs at once, the budget bounds how much one address can ask
 * for over a minute.
 */
export async function enforceReadRateLimit(ctx: RestRouteContext): Promise<boolean> {
  const { request, response, routeId, rateLimiter } = ctx;

  const policy = resolveReadRateLimitPolicy(request.method ?? "GET", routeId);
  if (policy && rateLimiter) {
    try {
      await rateLimiter.checkRead({ policy, ip: ctx.clientAddress });
    } catch (error: unknown) {
      sendServiceError(response, error);
      return true;
    }
  }

  return false;
}
