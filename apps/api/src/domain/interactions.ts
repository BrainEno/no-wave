/**
 * The read side of the account's own interactions — 关注与评论的「我的」一面。
 *
 * Three capabilities meet here, and they meet in **one** place: the account
 * that owns them.
 *
 *   - **关注** — who this account follows, and who follows it. The write side
 *     (`POST`/`DELETE /api/v1/users/:userId/follow`) has existed for a long
 *     time, and the read side for *somebody else* exists too
 *     (`GET /api/v1/users/:userId/{relation}`). What did not exist is the
 *     account's own graph: a reader could follow people and could look at one
 *     person's followers, but could never ask "who do I follow?" without
 *     already knowing their ids.
 *   - **评论** — the comments this account wrote. They are readable in place,
 *     on the work they belong to, but a reader who wants to find one of their
 *     own comments — to correct it, or to withdraw it — had no list to find it
 *     in. The article they commented on may not even be one they still visit.
 *
 * The vocabulary lives here rather than in the transport because it is a
 * **domain** fact, not a routing detail: the same two words name the same two
 * relations everywhere they appear, and the transport, the application layer
 * and the Web all read them from this one place.
 *
 * The limits live here for the same reason: a list that is bounded in the
 * transport and unbounded in the store is a list that is bounded by accident.
 */

/**
 * The two directions of a follow relationship.
 *
 * `following` is the accounts **this** account follows; `followers` is the
 * accounts that follow **it**. The names are the ones the transport has
 * always used for `GET /api/v1/users/:userId/{relation}`, and the ones the
 * Web uses in its own URLs.
 */
export const INTERACTION_RELATIONS = Object.freeze(["followers", "following"] as const);

/** One direction of a follow relationship. */
export type InteractionRelation = (typeof INTERACTION_RELATIONS)[number];

/**
 * Is this a relation name?
 *
 * A name outside the vocabulary is refused rather than guessed: `followings`
 * and `friends` are not synonyms for anything here, and answering them with an
 * empty list would look like an answer.
 */
export function isInteractionRelation(value: unknown): value is InteractionRelation {
  return typeof value === "string" && (INTERACTION_RELATIONS as readonly string[]).includes(value);
}

/** How many accounts one follow-graph page holds when the caller does not say. */
export const FOLLOW_GRAPH_LIMIT_DEFAULT = 50;

/** The most one follow-graph page may hold. */
export const FOLLOW_GRAPH_LIMIT_MAX = 100;

/** How many of the account's own comments one page holds when the caller does not say. */
export const MY_COMMENTS_LIMIT_DEFAULT = 20;

/** The most of the account's own comments one page may hold. */
export const MY_COMMENTS_LIMIT_MAX = 100;

/**
 * The comment list is newest first, and the cursor names the same sort key
 * every other newest-first list in this API names: a millisecond timestamp
 * and an id to break ties.
 *
 * The cursor itself is **not** defined here. It is the shared one
 * (`domain/cursor.ts`), because a second definition of the same sort key is a
 * second thing to keep in step: a cursor built one way and read another way
 * fails in the database, and a caller's typo is not a server error.
 */
