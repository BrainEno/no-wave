import type { ApiProxyConfig } from "./api.ts";
import { errorResponse } from "./http.ts";
import { forwardAuthoringRequest } from "./forward.ts";
import { expectedActorFrom } from "./expected-actor.ts";

/**
 * 我的互动 — the browser-facing proxy for the account's own follow graph and
 * comments (ADR 0072).
 *
 * Three capabilities meet here, and they meet in **one** place: the account
 * that owns them.
 *
 *   - `GET /api/interactions/following` — the accounts this account follows.
 *   - `GET /api/interactions/followers` — the accounts that follow this one.
 *   - `GET /api/interactions/comments` — the comments this account wrote.
 *
 * The write side of following has existed for a long time
 * (`POST`/`DELETE /api/users/:userId/follow`), and so has the read side for
 * *somebody else* (`GET /api/v1/users/:userId/{relation}`). What did not exist
 * is the account's own graph, and the account's own comments — a reader could
 * follow people and could look at one person's followers, but could never ask
 * "who do I follow?" without already knowing their ids, and could never find
 * one of their own comments to correct it.
 *
 * **The account is never named by the browser.** These endpoints take no id:
 * the API derives the actor from the bearer token, so a client cannot ask for
 * somebody else's graph or somebody else's comments. That is the whole reason
 * these three exist as separate resources rather than as a parameter of the
 * public ones.
 *
 * Nothing in this file imports a framework.
 */

/**
 * The account a private screen pinned.
 *
 * A precondition, never a source of identity: the browser says which account
 * the page was opened for, and the proxy verifies it against `/me` **with the
 * same token** it is about to use. A mismatch is answered `409 ACCOUNT_CHANGED`
 * rather than with somebody else's data.
 */
export const INTERACTION_EXPECTED_ACTOR_HEADER = "x-expected-interaction-actor";

/** Locales the interaction lists are served in. */
export const INTERACTION_LOCALES: readonly string[] = Object.freeze(["zh-CN", "zh-TW", "en"]);

export const INTERACTION_DEFAULT_LOCALE = "zh-CN";

/** The two directions of a follow relationship, in the API's own vocabulary. */
export const INTERACTION_RELATIONS: readonly string[] = Object.freeze(["followers", "following"]);

/** The API's default and ceiling for one page of a follow graph. */
export const INTERACTION_GRAPH_DEFAULT_LIMIT = 50;
export const INTERACTION_GRAPH_MAX_LIMIT = 100;

/** The API's default and ceiling for one page of the account's own comments. */
export const INTERACTION_COMMENTS_DEFAULT_LIMIT = 20;
export const INTERACTION_COMMENTS_MAX_LIMIT = 100;

/**
 * The cursor is opaque to this proxy: the API produced it and only the API can
 * read it. All that is checked here is that it is a base64url token at all, so
 * a local mistake is a `400` next to the page instead of an upstream one.
 */
export const INTERACTION_CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;

function isInteractionLocale(locale: string): boolean {
  return INTERACTION_LOCALES.includes(locale);
}

/**
 * Parse a limit, or answer `null` when it is not a clean integer.
 *
 * The same rule the inbox and the feed use: a value the API would reject is
 * rejected where the page can explain it, and anything else in the query
 * string is dropped rather than forwarded.
 */
export function parseInteractionLimit(
  raw: string | null | undefined,
  fallback: number,
  max: number,
): number | null {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (!/^[1-9][0-9]{0,2}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) return null;
  return value;
}

/**
 * The upstream path of one direction of the account's follow graph.
 *
 * The two directions are **two literal paths**, not one path with a hole in
 * it. The API serves `GET /api/v1/me/following` and `GET /api/v1/me/followers`
 * as two routes, and the Web's contract gate compares the paths the Web names
 * against the route table the API publishes. A path written as
 * `api/v1/me/{relation}` matches neither of them: the gate would have to guess
 * what goes in the hole, and a gate that guesses is not a gate.
 */
export function interactionGraphPath(relation: string, locale: string, limit: number): string {
  const query = "?locale=" + encodeURIComponent(locale) + "&limit=" + String(limit);
  return relation === "followers"
    ? "api/v1/me/followers" + query
    : "api/v1/me/following" + query;
}

/**
 * The upstream path of the account's own comments.
 *
 * The cursor is omitted rather than sent empty when there is none: an empty
 * cursor is not an absent cursor, and the API refuses one.
 */
export function myCommentsPath(
  locale: string,
  limit: number,
  cursor: string | null,
): string {
  const query = new URLSearchParams({ locale, limit: String(limit) });
  if (cursor !== null) query.set("cursor", cursor);
  return "api/v1/me/comments?" + query.toString();
}

/**
 * `GET /api/interactions/following` and `GET /api/interactions/followers`.
 *
 * A read, so no Origin check: the account's own graph is private, and a
 * cross-origin reader cannot read it either — the cookie that identifies the
 * account is not sent to another origin. The session requirement is the API's
 * to enforce, and this proxy passes its `401` through unchanged: "you follow
 * nobody" and "you are not signed in" are different statements, and the reader
 * acts differently on each.
 */
export async function handleMyFollowGraphRequest(
  request: Request,
  params: { relation: string; locale?: string | null; limit?: string | null },
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported for reading a follow graph.", 405);
  }
  if (!INTERACTION_RELATIONS.includes(params.relation)) {
    return errorResponse("BAD_USER_INPUT", "Invalid follow relation.", 400);
  }
  const locale = params.locale?.trim() || INTERACTION_DEFAULT_LOCALE;
  if (!isInteractionLocale(locale)) {
    return errorResponse("BAD_USER_INPUT", "Invalid locale.", 400);
  }
  const limit = parseInteractionLimit(
    params.limit ?? null,
    INTERACTION_GRAPH_DEFAULT_LIMIT,
    INTERACTION_GRAPH_MAX_LIMIT,
  );
  if (limit === null) {
    return errorResponse("BAD_USER_INPUT", "Invalid limit query parameter.", 400);
  }
  const expected = expectedActorFrom(request, INTERACTION_EXPECTED_ACTOR_HEADER);
  if (expected.response) return expected.response;
  return forwardAuthoringRequest(
    request,
    interactionGraphPath(params.relation, locale, limit),
    "GET",
    config,
    undefined,
    undefined,
    expected.actorId,
  );
}

/**
 * `GET /api/interactions/comments` — the comments this account wrote.
 *
 * Newest first, with the same cursor shape every newest-first list in this
 * API uses. The work's slug and status travel with each row, so the page can
 * show where a comment is and whether the work is still there without a second
 * request per row.
 */
export async function handleMyCommentsRequest(
  request: Request,
  params: { locale?: string | null; limit?: string | null; cursor?: string | null },
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported for reading your comments.", 405);
  }
  const locale = params.locale?.trim() || INTERACTION_DEFAULT_LOCALE;
  if (!isInteractionLocale(locale)) {
    return errorResponse("BAD_USER_INPUT", "Invalid locale.", 400);
  }
  const limit = parseInteractionLimit(
    params.limit ?? null,
    INTERACTION_COMMENTS_DEFAULT_LIMIT,
    INTERACTION_COMMENTS_MAX_LIMIT,
  );
  if (limit === null) {
    return errorResponse("BAD_USER_INPUT", "Invalid limit query parameter.", 400);
  }
  // An empty cursor is not an absent cursor: the API refuses one, and the
  // page can say why.
  const rawCursor = params.cursor ?? null;
  if (rawCursor !== null && !INTERACTION_CURSOR_PATTERN.test(rawCursor)) {
    return errorResponse("BAD_USER_INPUT", "Invalid cursor.", 400);
  }
  const expected = expectedActorFrom(request, INTERACTION_EXPECTED_ACTOR_HEADER);
  if (expected.response) return expected.response;
  return forwardAuthoringRequest(
    request,
    myCommentsPath(locale, limit, rawCursor),
    "GET",
    config,
    undefined,
    undefined,
    expected.actorId,
  );
}
