import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import { authenticatedActorId, authenticatedWriteActor, decodeUserId, parseInteger, readJsonObject, sendBadInput, sendJson, sendJsonBodyError, sendServiceError, sendUnauthenticated, sendUnavailable } from "../http.ts";
import { normalizeConversationCreateBody, normalizeConversationParticipantsBody, normalizeMessageWriteBody } from "../bodies.ts";
import { ConversationAccessError } from "../../../domain/errors.ts";
import { heldTargetIds, maskHeldMessages } from "../moderation-holds.ts";

/** Direct-message conversations and their messages. */
const CONVERSATION_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  "conversations": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) { sendUnavailable(response); return; }
    if (request.method === "POST") {
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) return;
      const bodyResult = await readJsonObject(request);
      if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
      const normalized = normalizeConversationCreateBody(bodyResult.value);
      if (!normalized.participantIds) { sendBadInput(response, normalized.error ?? "Invalid conversation input."); return; }
      // Opening a conversation is not idempotent, so the key is required here
      // rather than optional: a retry with no key is a second conversation, and
      // the older one quietly stops receiving anything.
      const idempotencyKey = request.headers["idempotency-key"];
      if (typeof idempotencyKey !== "string" || idempotencyKey.length === 0 ||
          idempotencyKey.length > 300 || idempotencyKey.trim() !== idempotencyKey) {
        sendBadInput(response, "A valid Idempotency-Key header is required.");
        return;
      }
      try {
        const conversation = await services.createConversation({ actorId, participantIds: normalized.participantIds, idempotencyKey });
        sendJson(response, 201, { data: conversation });
      } catch (error: unknown) { sendServiceError(response, error); }
      return;
    }
    const limit = parseInteger(url.searchParams, "limit", 50, 1, 100);
    if (limit === null) { sendBadInput(response, "Invalid limit query parameter."); return; }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const conversations = await services.listConversations({ actorId, limit });
      sendJson(response, 200, { data: conversations });
    } catch (error: unknown) { sendServiceError(response, error); }
  },
  "conversations.messages": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const conversationId = decodeUserId(routeParams.id);
    if (!conversationId) { sendBadInput(response, "Invalid conversation ID."); return; }
    if (request.method === "GET") {
      const limit = parseInteger(url.searchParams, "limit", 100, 1, 100);
      const beforeRaw = url.searchParams.get("before");
      const before = beforeRaw === null ? null : decodeUserId(beforeRaw);
      if (limit === null || (beforeRaw !== null && !before)) {
        sendBadInput(response, "Invalid limit or before cursor query parameter.");
        return;
      }
      try {
        const actorId = await authenticatedActorId(request, services, env);
        if (!actorId) { sendUnauthenticated(response); return; }
        const messages = await services.listConversationMessages({ conversationId, actorId, limit, before });
        // A held message loses its body and nothing else. The rest of the
        // conversation is untouched: a hold covers one message, not the
        // thread (ADR 0026 §4, Message row).
        const held = await heldTargetIds(services, "message");
        sendJson(response, 200, { data: maskHeldMessages(messages, held) });
      } catch (error: unknown) { sendServiceError(response, error); }
      return;
    }
    const senderId = await authenticatedWriteActor(request, response, services, env);
    if (!senderId) return;
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const normalized = normalizeMessageWriteBody(bodyResult.value);
    if (normalized.body === null) { sendBadInput(response, normalized.error ?? "Invalid message input."); return; }
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.length === 0 ||
        idempotencyKey.length > 300 || idempotencyKey.trim() !== idempotencyKey) {
      sendBadInput(response, "A valid Idempotency-Key header is required.");
      return;
    }
    try {
      const message = await services.persistMessage({ conversationId, senderId, body: normalized.body, idempotencyKey });
      sendJson(response, 201, { data: message });
    } catch (error: unknown) { sendServiceError(response, error); }
  },
  "conversations.participants": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const conversationId = decodeUserId(routeParams.id);
    if (!conversationId) { sendBadInput(response, "Invalid conversation ID."); return; }
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) return;
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const normalized = normalizeConversationParticipantsBody(bodyResult.value);
    if (!normalized.input) { sendBadInput(response, normalized.error ?? "Invalid participant update input."); return; }
    try {
      await services.updateConversationParticipants({ conversationId, actorId, ...normalized.input });
      const updated = await services.getConversation({ conversationId, actorId });
      if (!updated) sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The conversation was not found." } });
      else sendJson(response, 200, { data: updated });
    } catch (error: unknown) { sendServiceError(response, error); }
  },
  "conversations.read": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const conversationId = decodeUserId(routeParams.id);
    if (!conversationId) { sendBadInput(response, "Invalid conversation ID."); return; }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const result = await services.markConversationAsRead({ conversationId, actorId });
      sendJson(response, 200, { data: result });
    } catch (error: unknown) { sendServiceError(response, error); }
  },
  "conversations.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const conversationId = decodeUserId(routeParams.id);
    if (!conversationId) { sendBadInput(response, "Invalid conversation ID."); return; }
    if (request.method === "GET") {
      try {
        const actorId = await authenticatedActorId(request, services, env);
        if (!actorId) { sendUnauthenticated(response); return; }
        const conversation = await services.getConversation({ conversationId, actorId });
        // A conversation the caller is not a member of is indistinguishable from
        // one that does not exist: membership is the only way to learn one.
        if (!conversation) sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The conversation was not found." } });
        else sendJson(response, 200, { data: conversation });
      } catch (error: unknown) { sendServiceError(response, error); }
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const deleted = await services.deleteConversation({ conversationId, actorId });
      if (!deleted) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The conversation was not found." } });
        return;
      }
      sendJson(response, 200, { data: { deleted } });
    } catch (error: unknown) {
      // A conversation the caller may not delete is answered exactly like one
      // that does not exist. `GET` keeps this invariant — membership is the
      // only way to learn that a conversation exists — and `DELETE` used to
      // break it: 403 proved the row was there while 200 `false` proved it was
      // not, so the endpoint could be used to test for the existence of
      // somebody else's conversation (issue #439).
      if (error instanceof ConversationAccessError) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The conversation was not found." } });
        return;
      }
      sendServiceError(response, error);
    }
  },
});

export const CONVERSATION_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(CONVERSATION_ROUTE_HANDLERS));

export async function handleConversationRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = CONVERSATION_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
