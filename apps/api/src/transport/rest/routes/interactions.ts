import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import {
  authenticatedActorId,
  parseInteger,
  parseLocale,
  sendBadInput,
  sendJson,
  sendServiceError,
  sendUnauthenticated,
  sendUnavailable,
} from "../http.ts";
import { decodeCursor } from "../../../domain/cursor.ts";
import {
  FOLLOW_GRAPH_LIMIT_DEFAULT,
  FOLLOW_GRAPH_LIMIT_MAX,
  MY_COMMENTS_LIMIT_DEFAULT,
  MY_COMMENTS_LIMIT_MAX,
  type InteractionRelation,
} from "../../../domain/interactions.ts";
import { heldTargetIds, maskHeldComments, maskHeldProfile } from "../moderation-holds.ts";
import { directoryReadOptions } from "../directory-read.ts";

/**
 * 我的互动 — the account's own side of 关注 and 评论.
 *
 * Three capabilities meet in this module, and they meet in **one** place: the
 * account that owns them.
 *
 *   - `GET /api/v1/me/following` — the accounts this account follows.
 *   - `GET /api/v1/me/followers` — the accounts that follow this one.
 *   - `GET /api/v1/me/comments` — the comments this account wrote.
 *
 * The write side of following has existed for a long time
 * (`POST`/`DELETE /api/v1/users/:userId/follow`), and so has the read side
 * for *somebody else* (`GET /api/v1/users/:userId/{relation}`). What did not
 * exist is the account's own graph: a reader could follow people and could
 * look at one person's followers, but could never ask "who do I follow?"
 * without already knowing their ids. Likewise, a reader's comments were
 * readable in place, on the work they belonged to, but there was no list to
 * find one in — and the work they commented on may not be one they still
 * visit.
 *
 * **The account is the server's answer, never the caller's.** Every route here
 * takes the actor from the verified session, so a client cannot ask for
 * somebody else's graph or somebody else's comments by naming an id. That is
 * the same rule `me.feed` follows, and the same reason it exists: a reader's
 * own relationship graph is private to that reader.
 */
const INTERACTION_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  /**
   * `GET /api/v1/me/following` — the accounts this account follows.
   *
   * The profile projection carries the viewer's own `isFollowing`, which is
   * `true` for every row here: these are the accounts the viewer follows. A
   * client that wants to *act* on that — to unfollow — reads the same fact
   * from `POST`/`DELETE /api/v1/users/:userId/follow`, which is the only
   * place a follow is written.
   */
  "me.following": async (ctx: RestRouteContext): Promise<void> => {
    await answerFollowGraph(ctx, "following");
  },
  /**
   * `GET /api/v1/me/followers` — the accounts that follow this one.
   *
   * `isFollowing` is the viewer's state *towards* each follower, which is not
   * the same thing as "follows me": the answer says whether the viewer follows
   * them back.
   */
  "me.followers": async (ctx: RestRouteContext): Promise<void> => {
    await answerFollowGraph(ctx, "followers");
  },
  /**
   * `GET /api/v1/me/comments` — the comments this account wrote.
   *
   * Newest first, with the same cursor shape every newest-first list in this
   * API uses. The work's slug and status travel with each comment, so a
   * client can show where the comment is and whether the work is still there
   * without a second request per row.
   *
   * A **held** comment (ADR 0026 §4) keeps its place in the list and loses
   * its body: the list says the comment exists and does not say what it says.
   */
  "me.comments": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const locale = parseLocale(url);
    const limit = parseInteger(url.searchParams, "limit", MY_COMMENTS_LIMIT_DEFAULT, 1, MY_COMMENTS_LIMIT_MAX);
    if (!locale || limit === null) {
      sendBadInput(response, "Invalid locale or limit query parameter.");
      return;
    }
    // The cursor is validated here because it is half of a sort key: an
    // unusable half can only fail in the database, and a client's typo is not
    // a server error.
    const rawCursor = url.searchParams.get("cursor");
    const cursor = rawCursor === null ? null : decodeCursor(rawCursor);
    if (rawCursor !== null && cursor === null) {
      sendBadInput(response, "Invalid comment cursor.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      const comments = await services.listMyComments(
        cursor === null ? { actorId, locale, limit } : { actorId, locale, limit, cursor },
      );
      const held = await heldTargetIds(services, "comment");
      sendJson(response, 200, { data: maskHeldComments(comments, held) });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
});

/**
 * The shared answer for the two directions of the follow graph.
 *
 * Both directions read the same rows and project the same profile shape; only
 * the relation differs. Keeping them in one function means the two answers
 * cannot drift apart — a reader who sees two different shapes for "the people
 * I follow" and "the people who follow me" has no way to tell which one is
 * wrong.
 */
async function answerFollowGraph(
  ctx: RestRouteContext,
  relation: InteractionRelation,
): Promise<void> {
  const { request, response, url, services, env } = ctx;
  // The relation is named by the route, so it is one of the two the domain
  // defines — there is nothing to validate here. The *external* name, the one
  // a caller can spell, is checked where it is read: in the public route
  // (`/api/v1/users/:userId/{relation}`), which refuses a name outside the
  // vocabulary rather than answering it as the other relation.
  if (!services) {
    sendUnavailable(response);
    return;
  }
  const locale = parseLocale(url);
  const limit = parseInteger(url.searchParams, "limit", FOLLOW_GRAPH_LIMIT_DEFAULT, 1, FOLLOW_GRAPH_LIMIT_MAX);
  if (!locale || limit === null) {
    sendBadInput(response, "Invalid locale or limit query parameter.");
    return;
  }
  try {
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) {
      sendUnauthenticated(response);
      return;
    }
    const read = directoryReadOptions(response);
    const users = relation === "followers"
      ? await services.listFollowers({ userId: actorId, locale, limit, viewerId: actorId, signal: read.signal })
      : await services.listFollowing({ userId: actorId, locale, limit, viewerId: actorId, signal: read.signal });
    read.checkpoint();
    // A follow list is a profile projection, so a held profile is masked here
    // exactly as it is in the public directory (ADR 0026 §4, Profile row).
    const held = await heldTargetIds(services, "profile");
    ctx.socialObservability?.observeGraphQuery("ok");
    sendJson(response, 200, { data: users.map((entry) => maskHeldProfile(entry, held)) });
  } catch (error: unknown) {
    ctx.socialObservability?.observeGraphQuery("error");
    sendServiceError(response, error);
  }
}

export const INTERACTION_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(INTERACTION_ROUTE_HANDLERS));

export async function handleInteractionRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = INTERACTION_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
