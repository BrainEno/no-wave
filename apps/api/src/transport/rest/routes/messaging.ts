import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import {
  authenticatedActorId, authenticatedWriteActor, decodeUserId, readJsonObject,
  sendBadInput, sendJson, sendJsonBodyError, sendServiceError, sendUnauthenticated, sendUnavailable,
} from "../http.ts";
import { normalizeMessageBlockWriteBody, normalizeMessagePreferenceWriteBody } from "../bodies.ts";

/**
 * The safety relations around a conversation (ADR 0070 §2, §3).
 *
 * Blocks and receiving preferences are two answers to the same question — "who
 * may reach me?" — and they are enforced by the server on every message path,
 * not by hiding a button in the client. Both are per-account, so both need the
 * caller's own id and never anybody else's.
 */
const MESSAGING_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  /** The people the caller has blocked. */
  "blocks": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env } = ctx;
    if (!services) { sendUnavailable(response); return; }
    if (request.method === "GET") {
      try {
        const actorId = await authenticatedActorId(request, services, env);
        if (!actorId) { sendUnauthenticated(response); return; }
        const blocks = await services.listMessageBlocks({ actorId });
        sendJson(response, 200, { data: blocks });
      } catch (error: unknown) { sendServiceError(response, error); }
      return;
    }
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) return;
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const normalized = normalizeMessageBlockWriteBody(bodyResult.value);
    if (!normalized.userId) { sendBadInput(response, normalized.error ?? "Invalid block input."); return; }
    try {
      const block = await services.createMessageBlock({ actorId, blockedUserId: normalized.userId });
      sendJson(response, 201, { data: block });
    } catch (error: unknown) { sendServiceError(response, error); }
  },
  /** Lift a block. */
  "blocks.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const blockedUserId = decodeUserId(routeParams.userId);
    if (!blockedUserId) { sendBadInput(response, "Invalid user ID."); return; }
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) return;
    try {
      const removed = await services.deleteMessageBlock({ actorId, blockedUserId });
      if (!removed) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The block was not found." } });
        return;
      }
      sendJson(response, 200, { data: { deleted: true } });
    } catch (error: unknown) { sendServiceError(response, error); }
  },
  /**
   * The caller's receiving preference, globally or for one conversation.
   *
   * The answer is the *effective* preference: the per-conversation row wins
   * over the global one, and the default is `all`. A client therefore never
   * has to know which row exists to render the right control.
   */
  "message-preferences": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, url } = ctx;
    if (!services) { sendUnavailable(response); return; }
    if (request.method === "GET") {
      const raw = url.searchParams.get("conversationId");
      if (raw !== null && (raw.length === 0 || raw.length > 300 || raw.trim() !== raw)) {
        sendBadInput(response, "Invalid conversationId query parameter.");
        return;
      }
      try {
        const actorId = await authenticatedActorId(request, services, env);
        if (!actorId) { sendUnauthenticated(response); return; }
        const preference = await services.getMessageReceivingPreference({ actorId, conversationId: raw });
        sendJson(response, 200, { data: preference });
      } catch (error: unknown) { sendServiceError(response, error); }
      return;
    }
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) return;
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const normalized = normalizeMessagePreferenceWriteBody(bodyResult.value);
    if (!normalized.mode) { sendBadInput(response, normalized.error ?? "Invalid preference input."); return; }
    try {
      const preference = await services.setMessageReceivingPreference({
        actorId, conversationId: normalized.conversationId, mode: normalized.mode,
      });
      sendJson(response, 200, { data: preference });
    } catch (error: unknown) { sendServiceError(response, error); }
  },
});

export const MESSAGING_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(MESSAGING_ROUTE_HANDLERS));

export async function handleMessagingRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = MESSAGING_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
