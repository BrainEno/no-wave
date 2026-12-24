import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import { MAX_QUERY_LENGTH, authenticatedActorId, authenticatedUser, authenticatedWriteActor, authenticatedWriteUser, decodeUserId, optionalViewerId, parseInteger, parseLocale, readJsonObject, requestHasBody, sendBadInput, sendBodyNotAllowed, sendJson, sendJsonBodyError, sendServiceError, sendUnauthenticated, sendUnavailable } from "../http.ts";
import { normalizeProfileWriteBody, normalizeRoleWriteBody } from "../bodies.ts";
import { heldTargetIds, maskHeldProfile } from "../moderation-holds.ts";
import { directoryReadOptions } from "../directory-read.ts";
import {
  FOLLOW_GRAPH_LIMIT_DEFAULT,
  FOLLOW_GRAPH_LIMIT_MAX,
  isInteractionRelation,
} from "../../../domain/interactions.ts";

/** Current-user, profile, session and follow-graph endpoints
 * (`me`, `me.profile`, `me.session`, `users*`). */
const IDENTITY_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  "me": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, identity } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      const data = identity
        ? await identity.describeAccount(actorId)
        : { id: actorId, email: null, emailVerifiedAt: null };
      // `isEditor` rides along because the front desk needs it before it renders
      // a single editorial control: a screen that shows the buttons and then
      // answers 403 on click is a worse answer than one that never offered them.
      // It is the assembled fact (role column plus the bootstrap list), not the
      // raw role, so the browser never has to know how editors are minted.
      sendJson(response, 200, { data: { ...data, isEditor: await services.isEditor({ actorId }) } });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * Ask for the verification mail to be sent (or sent again).
   *
   * Authenticated and addressed to the account's own address: an unauthenticated
   * version would let anyone aim mail at any address in the database.
   */
  /**
   * Hand the editor role to another account, or take it back.
   *
   * ADR 0016: the public taxonomy and the featured shelf are editorial, so "who is
   * an editor" is the platform's first permission question. The caller must already
   * be one, and nobody may edit their own role — a single-editor instance whose
   * editor demotes itself has no way back in.
   */
  "users.role": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const userId = decodeUserId(routeParams.userId);
    const locale = parseLocale(url);
    if (!userId || !locale) {
      sendBadInput(response, "Invalid user ID or locale query parameter.");
      return;
    }
    // The credential comes before the body (ADR 0058).
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) {
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const normalized = normalizeRoleWriteBody(bodyResult.value);
    if (!normalized.input) {
      sendBadInput(response, normalized.error ?? "Invalid role input.");
      return;
    }
    try {
      await services.assignUserRole({ actorId, userId, role: normalized.input.role });
      const profile = await services.getAuthorProfile({ userId, locale, viewerId: actorId });
      if (!profile) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The author profile was not found." } });
        return;
      }
      sendJson(response, 200, { data: profile });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "me.email-verification": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, identity } = ctx;
    if (!services || !identity) {
      sendUnavailable(response);
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      const ip = ctx.clientAddress;
      const data = await identity.requestEmailVerification(actorId, ip);
      sendJson(response, 202, { data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "me.profile": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (request.method === "GET") {
      if (!services) {
        sendUnavailable(response);
        return;
      }
      const locale = parseLocale(url);
      if (!locale) {
        sendBadInput(response, "Invalid locale.");
        return;
      }
      try {
        const actorId = await authenticatedActorId(request, services, env);
        if (!actorId) {
          sendUnauthenticated(response);
          return;
        }
        const profile = await services.getAuthorProfile({ userId: actorId, locale, viewerId: actorId });
        if (!profile) {
          sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The author profile was not found." } });
        } else {
          // The signed-in profile is an authenticated projection, and a hold
          // masks it too: the account keeps its identity, the content goes
          // (ADR 0026 §4, Profile row).
          const held = await heldTargetIds(services, "profile");
          sendJson(response, 200, { data: maskHeldProfile(profile, held) });
        }
      } catch (error: unknown) {
        sendServiceError(response, error);
      }
      return;
    }
    if (!services) {
      sendUnavailable(response);
      return;
    }
    // The credential comes before the body (ADR 0058).
    const userId = await authenticatedWriteActor(request, response, services, env);
    if (!userId) {
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const normalized = normalizeProfileWriteBody(bodyResult.value);
    if (!normalized.input) {
      sendBadInput(response, normalized.error ?? "Invalid profile input.");
      return;
    }
    try {
      await services.upsertAuthorProfile({ ...normalized.input, userId });
      const profile = await services.getAuthorProfile({ userId, locale: "zh-CN", viewerId: userId });
      if (!profile) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The author profile was not found." } });
      } else {
        sendJson(response, 200, { data: profile });
      }
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * `POST /api/v1/me/deactivation` — switch the signed-in account off
   * (ADR 0070 §7).
   *
   * Switching off ends **every** session of the account in the same
   * operation, so the visitor is signed out everywhere; the response says how
   * many sessions that was. Nothing is deleted: the messages, the
   * conversations and the other people's records stay exactly where they are.
   *
   * There is no "undo" on this endpoint, and that is deliberate: deactivation
   * ended the sessions, so the only proof left is the password, and the
   * password is what `POST /api/v1/auth/reactivate` asks for.
   */
  "me.deactivation": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, identity } = ctx;
    if (!services || !identity) {
      sendUnavailable(response);
      return;
    }
    try {
      const user = await authenticatedUser(request, services, env);
      if (!user) {
        sendUnauthenticated(response);
        return;
      }
      const ip = ctx.clientAddress;
      const data = await identity.deactivate({ userId: user.id, ip });
      sendJson(response, 200, { data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "me.session": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    try {
      const user = await authenticatedUser(request, services, env);
      if (!user) {
        sendUnauthenticated(response);
        return;
      }
      // The token id, not the session: logout ends the credential that was
      // presented and leaves the visitor's other devices signed in.
      await services.revokeSession({
        sessionId: user.accessTokenId,
        expiresAt: new Date(user.sessionExpiresAt * 1000),
      });
      sendJson(response, 200, { data: true });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * `PUT /api/v1/me/password` — change the password of the signed-in account.
   *
   * Two credentials travel in the body and only one of them is new: the
   * current password is the proof that the session changing it is the owner's,
   * so a stolen session alone cannot take the account over or lock the owner
   * out. The session that made the request survives (the identity service
   * spares it); every other session of the account is signed out.
   *
   * The body ceiling is the identity one rather than the general JSON limit:
   * two passwords are a few hundred bytes, and there is no reason to accept
   * more before authentication has been established.
   */
  /**
   * `GET /api/v1/me/sessions` — the devices this account is signed in on.
   *
   * Authenticated, and nothing but the account's own sessions: no user id, no
   * other account's devices, and no device metadata, because none is stored.
   *
   * `DELETE` on the same path ends every *other* device: the lost-phone answer
   * that does not require changing the password, sparing the session that asks.
   */
  "me.sessions": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, identity } = ctx;
    if (!services || !identity) {
      sendUnavailable(response);
      return;
    }
    try {
      const user = await authenticatedUser(request, services, env);
      if (!user) {
        sendUnauthenticated(response);
        return;
      }
      const ip = ctx.clientAddress;
      const data = request.method === "DELETE"
        ? await identity.endOtherSessions({ userId: user.id, sessionId: user.sessionId, ip })
        : await identity.listSessions({ userId: user.id, sessionId: user.sessionId, ip });
      sendJson(response, 200, { data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * `DELETE /api/v1/me/sessions/:sessionId` — end one device.
   *
   * No body: the session is named by the path, and a body would only be
   * another place to disagree with it. A session that is not one of this
   * account's live ones answers 404 — the same answer for "belongs to somebody
   * else", so the endpoint cannot be used to find out which ids exist.
   */
  "me.sessions.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, identity, routeParams } = ctx;
    if (!services || !identity) {
      sendUnavailable(response);
      return;
    }
    // The credential comes before the body (ADR 0058): a caller with no
    // session is told so, whatever it sent.
    const user = await authenticatedWriteUser(request, response, services, env);
    if (!user) {
      return;
    }
    if (requestHasBody(request)) {
      sendBodyNotAllowed(response, request);
      return;
    }
    try {
      const ip = ctx.clientAddress;
      const data = await identity.endSession({
        userId: user.id,
        sessionId: String(routeParams.sessionId ?? ""),
        ip,
      });
      sendJson(response, 200, { data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "me.password": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, identity } = ctx;
    if (!services || !identity) {
      sendUnavailable(response);
      return;
    }
    // The credential comes before the body (ADR 0058): a caller with no
    // session is told so, and the two passwords it sent are never read.
    const user = await authenticatedWriteUser(request, response, services, env);
    if (!user) {
      return;
    }
    const bodyResult = await readJsonObject(request, 4096);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    try {
      const ip = ctx.clientAddress;
      const data = await identity.changePassword({
        userId: user.id,
        sessionId: user.sessionId,
        body: bodyResult.value,
        ip,
      });
      sendJson(response, 200, { data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * `PUT /api/v1/me/email` — move the signed-in account to another address.
   *
   * The current password travels with it: whoever controls the address controls
   * the account's recovery, so this must not be possible with a session alone.
   * The address is then unverified, because what is on file is proof of the old
   * one — but nothing is gated on verification and no mail is sent, so this
   * works on an instance where mail is switched off.
   */
  "me.email": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, identity } = ctx;
    if (!services || !identity) {
      sendUnavailable(response);
      return;
    }
    // The credential comes before the body (ADR 0058).
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) {
      return;
    }
    const bodyResult = await readJsonObject(request, 4096);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    try {
      const ip = ctx.clientAddress;
      const data = await identity.changeEmail({ userId: actorId, body: bodyResult.value, ip });
      sendJson(response, 200, { data });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "users": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const query = url.searchParams.get("query");
    const locale = parseLocale(url);
    const limit = parseInteger(url.searchParams, "limit", 20, 1, 100);
    if (query === null || query.length > MAX_QUERY_LENGTH || !locale || limit === null) {
      sendBadInput(response, "Invalid query, locale, or limit query parameter.");
      return;
    }
    try {
      const viewerId = await optionalViewerId(request, services, env);
      const read = directoryReadOptions(response);
      const users = await services.searchUsers({ query, locale, limit, viewerId, signal: read.signal });
      read.checkpoint();
      // The identity search is a profile projection: a held profile is masked
      // here as well (ADR 0026 §4, Profile row).
      const held = await heldTargetIds(services, "profile");
      sendJson(response, 200, { data: users.map((entry) => maskHeldProfile(entry, held)) });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "users.relationships": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const userId = decodeUserId(routeParams.userId);
    const relation = routeParams.relation;
    const locale = parseLocale(url);
    // The page size is the follow graph's own limit, the same one the
    // account's own graph uses (`/api/v1/me/following`). One number, so the
    // two answers cannot disagree about how long a page is.
    const limit = parseInteger(url.searchParams, "limit", FOLLOW_GRAPH_LIMIT_DEFAULT, 1, FOLLOW_GRAPH_LIMIT_MAX);
    // The relation is a name, not a hint. A name outside the vocabulary is
    // refused rather than answered as the *other* relation — an unknown
    // relation that fell through to `following` would look like an answer
    // about somebody's followers.
    if (!isInteractionRelation(relation)) {
      sendBadInput(response, "Invalid follow relation.");
      return;
    }
    if (!userId || !locale || limit === null) {
      sendBadInput(response, "Invalid user ID, locale, or limit query parameter.");
      return;
    }
    try {
      const viewerId = await optionalViewerId(request, services, env);
      const read = directoryReadOptions(response);
      const users = relation === "followers"
        ? await services.listFollowers({ userId, locale, limit, viewerId, signal: read.signal })
        : await services.listFollowing({ userId, locale, limit, viewerId, signal: read.signal });
      read.checkpoint();
      // A follow list is a profile projection too.
      const held = await heldTargetIds(services, "profile");
      ctx.socialObservability?.observeGraphQuery("ok");
      sendJson(response, 200, { data: users.map((entry) => maskHeldProfile(entry, held)) });
    } catch (error: unknown) {
      ctx.socialObservability?.observeGraphQuery("error");
      sendServiceError(response, error);
    }
  },
  "users.follow": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const targetUserId = decodeUserId(routeParams.userId);
    const locale = parseLocale(url);
    if (!targetUserId || !locale) {
      sendBadInput(response, "Invalid target user ID or locale.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      const followAction = request.method === "POST" ? "follow" : "unfollow";
      if (followAction === "follow") {
        await services.followUser({ actorId, targetUserId });
      } else {
        await services.unfollowUser({ actorId, targetUserId });
      }
      const profile = await services.getAuthorProfile({ userId: targetUserId, locale, viewerId: actorId });
      if (!profile) {
        ctx.socialObservability?.observeFollowMutation({ action: followAction, outcome: "error" });
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The author was not found." } });
      } else {
        ctx.socialObservability?.observeFollowMutation({ action: followAction, outcome: "ok" });
        sendJson(response, 200, { data: profile });
      }
    } catch (error: unknown) {
      const followAction = request.method === "POST" ? "follow" : "unfollow";
      ctx.socialObservability?.observeFollowMutation({ action: followAction, outcome: "error" });
      sendServiceError(response, error);
    }
  },
});

export const IDENTITY_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(IDENTITY_ROUTE_HANDLERS));

export async function handleIdentityRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = IDENTITY_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
