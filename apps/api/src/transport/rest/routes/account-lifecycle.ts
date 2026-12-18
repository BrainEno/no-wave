/**
 * The account lifecycle audit route (ADR 0071 §5).
 *
 * One audience: the administrators of the instance. The moderation queue and
 * this read are opened by the same allowlist, because they are the same
 * authority — the people who operate the instance.
 *
 * The rows carry no address, no IP address and no token, so the answer is a
 * record of what happened to accounts rather than a directory of who exists.
 * It answers `no-store` like every other answer here.
 */
import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import {
  authenticatedActorId,
  parseInteger,
  sendBadInput,
  sendJson,
  sendServiceError,
  sendUnauthenticated,
  sendUnavailable,
} from "../http.ts";
import {
  ACCOUNT_LIFECYCLE_AUDIT_OFFSET_MAX,
  ACCOUNT_LIFECYCLE_AUDIT_PAGE_MAX,
} from "../../../application/account-lifecycle.ts";

const ACCOUNT_LIFECYCLE_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  /** The lifecycle audit, newest first. Administrators only. */
  "admin.account-lifecycle": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const limit = parseInteger(url.searchParams, "limit", 50, 1, ACCOUNT_LIFECYCLE_AUDIT_PAGE_MAX);
    const offset = parseInteger(url.searchParams, "offset", 0, 0, ACCOUNT_LIFECYCLE_AUDIT_OFFSET_MAX);
    if (limit === null || offset === null) {
      sendBadInput(response, "Invalid limit or offset query parameter.");
      return;
    }
    // The filter is an account id, not a search term: an operator narrows the
    // answer to one account, and an operator who mistypes it gets nothing
    // rather than somebody else's history.
    const subjectId = url.searchParams.get("subjectId");
    if (subjectId !== null && (subjectId.length === 0 || subjectId.length > 300 || subjectId.trim() !== subjectId)) {
      sendBadInput(response, "Invalid subjectId query parameter.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const entries = await services.readAccountLifecycleAudit({
        actorId,
        limit,
        offset,
        subjectId,
      });
      sendJson(response, 200, {
        data: entries.map((entry) => ({
          id: entry.id,
          subjectId: entry.subjectId,
          actorId: entry.actorId,
          action: entry.action,
          occurredAt: entry.occurredAt,
          receipt: {
            status: entry.receiptStatus,
            sentAt: entry.receiptSentAt,
            attempts: entry.receiptAttempts,
          },
        })),
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
});

export const ACCOUNT_LIFECYCLE_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(ACCOUNT_LIFECYCLE_ROUTE_HANDLERS));

export async function handleAccountLifecycleRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = ACCOUNT_LIFECYCLE_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
