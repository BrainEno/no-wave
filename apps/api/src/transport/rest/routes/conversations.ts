import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import { authenticatedActorId, authenticatedWriteActor, decodeUserId, parseInteger, readJsonObject, sendBadInput, sendJson, sendJsonBodyError, sendServiceError, sendUnauthenticated, sendUnavailable } from "../http.ts";
import { normalizeConversationCreateBody, normalizeConversationParticipantsBody, normalizeMessageWriteBody } from "../bodies.ts";
import { ConversationAccessError } from "../../../domain/errors.ts";
import { messageRevokeWindowSeconds } from "../../../domain/message-semantics.ts";
import { heldTargetIds, maskHeldMessages } from "../moderation-holds.ts";

/**
 * One message, as the API answers it.
 *
 * The database stores the tombstone text `[withdrawn]` where a message was
 * withdrawn, because `messages.body` carries a `CHECK (length(body) > 0)` and
 * SQLite cannot drop a constraint. The API does not pass that text on: a
 * withdrawn message is read as an **empty body plus `revokedAt`**, so a client
 * never has to recognise a magic string to know that the message is gone
 * (ADR 0070 §6).
 *
 * The delivery counts are the author's, and the store already hides them from
 * everybody else, so they are passed through untouched.
 */
function serializeRestMessage(message: {
  id: string; conversationId: string; senderId: string; body: string;
  createdAt: string; duplicate?: boolean;
  replyToMessageId?: string | null; quotedMessageId?: string | null;
  revokedAt?: string | null; delivery?: unknown;
}): Record<string, unknown> {
  const withdrawn = typeof message.revokedAt === "string" && message.revokedAt.length > 0;
  return {
    id: message.id,
    conversationId: message.conversationId,
    senderId: message.senderId,
    body: withdrawn ? "" : message.body,
    createdAt: message.createdAt,
    ...(message.duplicate === undefined ? {} : { duplicate: message.duplicate }),
    replyToMessageId: message.replyToMessageId ?? null,
    quotedMessageId: message.quotedMessageId ?? null,
    revokedAt: message.revokedAt ?? null,
    ...(message.delivery === undefined || message.delivery === null ? {} : { delivery: message.delivery }),
  };
}

/** A page of messages, in the shape the API answers with. */
function serializeRestMessages(messages: readonly Parameters<typeof serializeRestMessage>[0][]): Record<string, unknown>[] {
  return messages.map(serializeRestMessage);
}

/**
 * One conversation, in the shape the API answers with.
 *
 * The nested `lastMessage` is a message like any other, so it goes through
 * the same serializer: a withdrawn message reads as an empty body plus
 * `revokedAt` here too, instead of leaking the stored `[withdrawn]`
 * tombstone text. Without this the conversation list and the conversation
 * detail would show a body that the message list refuses to show, and a
 * client could not tell a withdrawn message from a real one (ADR 0070 §6).
 */
function serializeRestConversation(conversation: {
  id: string; createdBy?: string | null; participantIds?: readonly string[];
  createdAt?: string; lastActivityAt?: string; unreadCount?: number;
  lastMessage?: Parameters<typeof serializeRestMessage>[0] | null;
}): Record<string, unknown> {
  return {
    id: conversation.id,
    createdBy: conversation.createdBy ?? null,
    participantIds: [...(conversation.participantIds ?? [])],
    createdAt: conversation.createdAt,
    lastActivityAt: conversation.lastActivityAt,
    unreadCount: conversation.unreadCount ?? 0,
    lastMessage: conversation.lastMessage ? serializeRestMessage(conversation.lastMessage) : null,
  };
}

/** A list of conversations, in the shape the API answers with. */
function serializeRestConversations(
  conversations: readonly Parameters<typeof serializeRestConversation>[0][],
): Record<string, unknown>[] {
  return conversations.map(serializeRestConversation);
}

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
        // A conversation that could not be created (the participants are not
        // there, or the address is blocked) has no shape to answer with.
        if (!conversation) {
          ctx.socialObservability?.observeConversationCreated("error");
          sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The conversation was not found." } });
          return;
        }
        ctx.socialObservability?.observeConversationCreated("ok");
        sendJson(response, 201, { data: serializeRestConversation(conversation) });
      } catch (error: unknown) {
        ctx.socialObservability?.observeConversationCreated("error");
        sendServiceError(response, error);
      }
      return;
    }
    const limit = parseInteger(url.searchParams, "limit", 50, 1, 100);
    if (limit === null) { sendBadInput(response, "Invalid limit query parameter."); return; }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) { sendUnauthenticated(response); return; }
      const conversations = await services.listConversations({ actorId, limit });
      sendJson(response, 200, { data: serializeRestConversations(conversations) });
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
        sendJson(response, 200, { data: serializeRestMessages(maskHeldMessages(messages, held)) });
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
      const message = await services.persistMessage({
        conversationId, senderId, body: normalized.body, idempotencyKey,
        replyToMessageId: normalized.replyToMessageId,
        quotedMessageId: normalized.quotedMessageId,
      });
      ctx.socialObservability?.observeMessageSent({
        outcome: "ok",
        hasReply: Boolean(normalized.replyToMessageId || normalized.quotedMessageId),
      });
      sendJson(response, 201, { data: serializeRestMessage(message) });
    } catch (error: unknown) {
      ctx.socialObservability?.observeMessageSent({ outcome: "error" });
      sendServiceError(response, error);
    }
  },
  /**
   * Withdraw one of the caller's own messages (ADR 0070 §6).
   *
   * The message row survives and the body becomes a tombstone; the response is
   * the withdrawn message, with an empty body and the withdrawal marker. A
   * message that is not the caller's answers `404`, exactly like a message
   * that does not exist — the withdrawal right is the authorship, and it is
   * not a thing to probe with.
   */
  "conversations.messages.revoke": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams } = ctx;
    if (!services) { sendUnavailable(response); return; }
    const conversationId = decodeUserId(routeParams.id);
    const messageId = decodeUserId(routeParams.messageId);
    if (!conversationId || !messageId) { sendBadInput(response, "Invalid conversation or message ID."); return; }
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) return;
    try {
      const message = await services.revokeMessage({
        messageId, actorId, conversationId,
        now: new Date().toISOString(),
        windowSeconds: messageRevokeWindowSeconds(env),
      });
      if (!message) {
        ctx.socialObservability?.observeMessageRevoked("error");
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The message was not found." } });
        return;
      }
      ctx.socialObservability?.observeMessageRevoked("ok");
      sendJson(response, 200, { data: serializeRestMessage(message) });
    } catch (error: unknown) {
      ctx.socialObservability?.observeMessageRevoked("error");
      sendServiceError(response, error);
    }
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
      else sendJson(response, 200, { data: serializeRestConversation(updated) });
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
      ctx.socialObservability?.observeConversationRead("ok");
      sendJson(response, 200, { data: result });
    } catch (error: unknown) {
      ctx.socialObservability?.observeConversationRead("error");
      sendServiceError(response, error);
    }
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
        else sendJson(response, 200, { data: serializeRestConversation(conversation) });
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
      // only way to learn that a conversation exists — and `DELETE` keeps it
      // too: 403 proved the row was there while 200 `false` proved it was
      // not, so the endpoint could be used to test for the existence of
      // somebody else's conversation (issue #439).
      //
      // ADR 0070 §1 changed *what* the delete does, not who may do it: it now
      // hides the conversation from the caller's own view and leaves every
      // record in place. Any participant may do it; somebody who is not a
      // participant still gets `404`.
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
