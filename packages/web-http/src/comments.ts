import type { ApiProxyConfig } from "./api.ts";
import { readLimitedJson } from "./body.ts";
import { errorResponse } from "./http.ts";
import { forwardAuthoringRequest } from "./forward.ts";
import { isSameOriginRequest } from "./policy.ts";

/**
 * Article comments — the browser-facing proxy for a migrated public page's only
 * interactive, state-changing surface (ADR 0012, Phase 4a).
 *
 * `ArticleComments` is a shared client component: the App Router and the React
 * Router prototype render the same markup, so hydration works in both. What did
 * **not** exist in the prototype was the endpoint the component calls, which made
 * the comment section dead on arrival — a page can render perfectly and still be
 * broken after hydration. The behaviour below is therefore shared rather than
 * re-implemented per framework: slug/locale validation, the exact-Origin check on
 * mutations, a bounded body, cookie-attached forwarding and error sanitization
 * all live here, and each framework contributes only a route adapter.
 *
 * Nothing in this file imports a framework.
 */

/** Article slugs are lowercase kebab-case; the shape is checked before proxying. */
export const COMMENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Comment ids are UUIDs, because the API mints them.
 *
 * Unlike slugs the API accepts any bounded opaque id, so this check would reject
 * an id a direct API client could address. That is the point: every comment the
 * browser can edit was created by the API, so a value that is not a UUID cannot
 * name one, and refusing it here keeps junk out of the upstream request and out
 * of the rate-limit buckets that key on the route.
 */
export const COMMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Locales the comment thread is served in. */
export const COMMENT_LOCALES: readonly string[] = Object.freeze(["zh-CN", "zh-TW", "en"]);

export const COMMENT_DEFAULT_LOCALE = "zh-CN";

/** A comment body is short; 512 KiB is generous and still bounded. */
export const COMMENT_BODY_MAX_BYTES = 512 * 1024;

/** The thread is capped server-side so a popular article cannot balloon the payload. */
export const COMMENT_PAGE_LIMIT = 50;

export function isCommentLocale(locale: string): boolean {
  return COMMENT_LOCALES.includes(locale);
}

/** The API's own ceiling for one page of a thread. */
export const COMMENT_PAGE_LIMIT_MAX = 100;

/**
 * The cursor is opaque to this proxy: the API produced it and only the API can
 * read it. All that is checked here is that it is a base64url token at all, so a
 * local mistake is a `400` next to the page instead of an upstream one.
 */
const COMMENT_CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;

/**
 * A thread's address, with an optional cursor continuing an earlier page.
 *
 * `limit` counts top-level comments and each arrives with its reply tree, so the
 * cursor names the last root already shown. It is built by whoever produced the
 * page, which is what keeps the response a plain array.
 */
export function commentsRequestPath(
  slug: string,
  locale: string,
  options: { limit?: number; cursor?: string | null } = {},
): string {
  const query = new URLSearchParams({
    locale,
    limit: String(options.limit ?? COMMENT_PAGE_LIMIT),
  });
  if (options.cursor !== null && options.cursor !== undefined) query.set("cursor", options.cursor);
  return "api/v1/articles/" + encodeURIComponent(slug) + "/comments?" + query.toString();
}

/**
 * Proxy `GET`/`POST /api/articles/:slug/comments`.
 *
 * The order of the checks is the App Router's order and is not cosmetic: the
 * Origin check precedes validation on mutations, so a cross-origin request never
 * learns whether the slug it guessed was valid.
 */
export async function handleArticleCommentsRequest(
  request: Request,
  params: { slug: string; locale?: string | null },
  config: ApiProxyConfig = {},
): Promise<Response> {
  const method = request.method === "GET" ? "GET" : request.method === "POST" ? "POST" : null;
  if (method === null) {
    return errorResponse("METHOD_NOT_ALLOWED", "Only GET and POST are supported for comments.", 405);
  }

  if (method === "POST") {
    const sameOrigin = isSameOriginRequest(request);
    if (!sameOrigin) {
      return errorResponse("ORIGIN_REJECTED", "The request origin was rejected.", 403);
    }
  }

  const locale = params.locale?.trim() || COMMENT_DEFAULT_LOCALE;
  if (!COMMENT_SLUG_PATTERN.test(params.slug) || !isCommentLocale(locale)) {
    return errorResponse("BAD_USER_INPUT", "Invalid article slug or locale.", 400);
  }

  if (method === "GET") {
    // `limit` and `cursor` are re-validated rather than passed through, for the
    // same reason the inbox and the media library do it: a value the API would
    // reject should be rejected where the page can explain it. Anything else in
    // the query string is dropped — this proxy forwards two parameters.
    const query = new URL(request.url).searchParams;
    const rawCursor = query.get("cursor");
    if (rawCursor !== null && !COMMENT_CURSOR_PATTERN.test(rawCursor)) {
      return errorResponse("BAD_USER_INPUT", "Invalid cursor.", 400);
    }
    const rawLimit = query.get("limit");
    let limit = COMMENT_PAGE_LIMIT;
    if (rawLimit !== null) {
      const parsed = /^[1-9][0-9]{0,2}$/.test(rawLimit) ? Number(rawLimit) : Number.NaN;
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > COMMENT_PAGE_LIMIT_MAX) {
        return errorResponse(
          "BAD_USER_INPUT",
          `limit must be a whole number between 1 and ${COMMENT_PAGE_LIMIT_MAX}.`,
          400,
        );
      }
      limit = parsed;
    }
    return forwardAuthoringRequest(request, commentsRequestPath(params.slug, locale, { limit, cursor: rawCursor }), "GET", config);
  }
  const path = commentsRequestPath(params.slug, locale);

  const body = await readLimitedJson(request, COMMENT_BODY_MAX_BYTES);
  if (!body.ok) return body.response;
  return forwardAuthoringRequest(request, path, "POST", config, body.text);
}

/**
 * Proxy `PATCH /api/comments/:id` — correcting a comment's own words (ADR 0031).
 *
 * A separate handler rather than another method on the thread path: the thread is
 * addressed by slug (public, cacheable-read shape) and a comment by id, and one
 * function that accepts both would have to decide which of two routes a request
 * is aiming at from its path. Authorization is still the cookie: the API decides
 * whether the caller is the comment's author, and this layer only refuses
 * requests that cannot be one of ours.
 */
export async function handleCommentUpdateRequest(
  request: Request,
  params: { id: string; locale?: string | null },
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method !== "PATCH") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only PATCH is supported for a comment.", 405);
  }
  const sameOrigin = isSameOriginRequest(request);
  if (!sameOrigin) {
    return errorResponse("ORIGIN_REJECTED", "The request origin was rejected.", 403);
  }
  const locale = params.locale?.trim() || COMMENT_DEFAULT_LOCALE;
  if (!COMMENT_ID_PATTERN.test(params.id) || !isCommentLocale(locale)) {
    return errorResponse("BAD_USER_INPUT", "Invalid comment id or locale.", 400);
  }
  const body = await readLimitedJson(request, COMMENT_BODY_MAX_BYTES);
  if (!body.ok) return body.response;
  return forwardAuthoringRequest(
    request,
    "api/v1/comments/" + encodeURIComponent(params.id) + "?locale=" + encodeURIComponent(locale),
    "PATCH",
    config,
    body.text,
  );
}

/**
 * Proxy `DELETE /api/comments/:id` — withdrawing a comment (ADR 0072).
 *
 * The API has answered `DELETE /api/v1/comments/:id` for a long time, and no
 * Web surface called it: a reader could correct a comment but never take it
 * back. The API refuses somebody else's comment with the same answer it gives
 * for a comment that does not exist, so the withdrawal right is the authorship
 * and it is not a thing to probe with.
 *
 * The body is empty — the verb *is* the withdrawal — and sending one would
 * suggest the payload carries meaning the API does not read.
 */
export async function handleCommentDeleteRequest(
  request: Request,
  params: { id: string; locale?: string | null },
  config: ApiProxyConfig = {},
): Promise<Response> {
  if (request.method !== "DELETE") {
    return errorResponse("METHOD_NOT_ALLOWED", "Only DELETE is supported for a comment.", 405);
  }
  const sameOrigin = isSameOriginRequest(request);
  if (!sameOrigin) {
    return errorResponse("ORIGIN_REJECTED", "The request origin was rejected.", 403);
  }
  const locale = params.locale?.trim() || COMMENT_DEFAULT_LOCALE;
  if (!COMMENT_ID_PATTERN.test(params.id) || !isCommentLocale(locale)) {
    return errorResponse("BAD_USER_INPUT", "Invalid comment id or locale.", 400);
  }
  return forwardAuthoringRequest(
    request,
    "api/v1/comments/" + encodeURIComponent(params.id) + "?locale=" + encodeURIComponent(locale),
    "DELETE",
    config,
  );
}
