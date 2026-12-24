import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import { SUPPORTED_LOCALES, authenticatedActorId, authenticatedWriteActor, decodeSlug, decodeUserId, optionalViewerId, parseInteger, parseLocale, parseArticlePagination, parsePagination, parseQuery, parseSort, readJsonObject, sendBadInput, sendJson, sendJsonBodyError, sendServiceError, sendUnauthenticated, sendUnavailable } from "../http.ts";
import { MAX_ARTICLE_OFFSET, describeArticlePageRefusal, maxArticleOffset } from "../../../domain/article.ts";
import { decodeCursor } from "../../../domain/cursor.ts";
import { normalizeArticleWriteBody, normalizeCommentWriteBody, normalizeFeaturedWriteBody, normalizeLikeWriteBody, type ArticleWriteBody } from "../bodies.ts";
import { serializeRestArticle, serializeRestComment, serializeRestComments } from "../serializers.ts";
import { MAX_FEATURED_ARTICLES } from "../../../domain/article.ts";
import { createArticleWithSlug } from "../../../application/article-create.ts";
import { articleReadOptions, parseArticleListView, sendRestArticleCollection } from "../article-collection.ts";
import { heldTargetIds, isTargetHeld, maskHeldComments } from "../moderation-holds.ts";
import { collectionReadBudgetFor } from "../collection-read-budget.ts";
import { settledReads } from "../../../application/settled-reads.ts";

/**
 * Author-only lists may opt into every supported edition. The existing default
 * and `locale=` contract stay single-locale; an invalid or ambiguous selection
 * never falls back to another language. The limit applies to each locale, so
 * opting in cannot evict previously visible zh-CN works from the desk.
 */
function authoringListLocales(url: URL): string[] | null {
  const all = url.searchParams.get("allLocales");
  if (all !== null) {
    if (all !== "true" || url.searchParams.has("locale")) return null;
    return [...SUPPORTED_LOCALES];
  }
  const locale = parseLocale(url);
  return locale ? [locale] : null;
}

/**
 * The edition a write addresses, read before the body itself is validated.
 *
 * The stored document has to be known before the Lexical state can be
 * converted, and the conversion has to happen after the session is known. An
 * unusable locale is refused by the normalizer a moment later; for the read it
 * only has to name the edition the write will land in, so it falls back to the
 * default the normalizer uses.
 */
function requestedEditionLocale(body: Record<string, unknown>): string {
  const locale = body.locale;
  return locale === "zh-TW" || locale === "en" || locale === "zh-CN" ? locale : "zh-CN";
}

/** Stable newest-first ordering, with distinct editions of the same id kept. */
function newestFirst<T extends { id: string; locale: string }>(entries: T[], timestamp: (entry: T) => string | null): T[] {
  return entries.sort((a, b) => (timestamp(b) ?? "").localeCompare(timestamp(a) ?? "") ||
    b.id.localeCompare(a.id) || a.locale.localeCompare(b.locale));
}

/** Article collection/detail writes, related/like/comment reads and the current
 * user's own article lists. */
const ARTICLE_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  "me.liked-articles": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const locale = parseLocale(url);
    const limit = parseInteger(url.searchParams, "limit", 50, 1, 100);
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
      collectionReadBudgetFor(response)?.checkpoint();
      const articles = await services.listLikedArticles({ actorId, locale, limit });
      await sendRestArticleCollection(response, services, articles, actorId);
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "me.articles": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const locales = authoringListLocales(url);
    const limit = parseInteger(url.searchParams, "limit", 50, 1, 100);
    if (!locales || limit === null) {
      sendBadInput(response, "Invalid locale, allLocales, or limit query parameter.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      // Authenticate once, then read every requested locale for that same actor.
      // If any read fails, fail the whole request rather than hiding that edition.
      collectionReadBudgetFor(response)?.checkpoint();
      const pages = await settledReads(locales.map((locale) => () => services.listMyArticles({ actorId, locale, limit })));
      const articles = locales.length === 1 ? pages[0] : newestFirst(pages.flat(), (article) => article.updatedAt);
      // A previous API silently ignored unknown query parameters. The marker
      // lets the desk distinguish that old, partial answer from a complete one.
      // This is the author's own list of their own works, so a hold on one of
      // them does not hide it from them (ADR 0026 §4, Article row).
      await sendRestArticleCollection(response, services, articles, actorId, {
        meta: locales.length === 1 ? undefined : { locales },
        holds: false,
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * The following feed: newest published work from every account the viewer
   * follows.
   *
   * It is the reason `users.follow` exists. Without it, following an author only
   * lets a reader walk into that profile and look — the update never comes to
   * them, so the graph is write-only.
   */
  "me.feed": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const locale = parseLocale(url);
    const pagination = parsePagination(url, 20, MAX_ARTICLE_OFFSET);
    if (!locale || !pagination) {
      sendBadInput(response, "Invalid locale, limit, or offset query parameter.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      collectionReadBudgetFor(response)?.checkpoint();
      const articles = await services.listFollowingArticles({ actorId, locale, ...pagination });
      await sendRestArticleCollection(response, services, articles, actorId);
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * The featured shelf: public to read, editorial to arrange.
   *
   * The whole list arrives in one write rather than as individual adds and moves,
   * so "editor A moved one thing up" and "editor B reordered three" cannot
   * interleave into a shelf neither of them asked for.
   */
  "featured": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const locale = parseLocale(url);
    if (!locale) {
      sendBadInput(response, "Invalid locale query parameter.");
      return;
    }
    if (request.method === "GET") {
      const pagination = parsePagination(url, 20, MAX_FEATURED_ARTICLES);
      const view = parseArticleListView(url);
      if (!pagination || !view) {
        sendBadInput(response, "Invalid limit, or offset query parameter.");
        return;
      }
      try {
        const viewerId = await optionalViewerId(request, services, env);
        const articles = await services.listFeaturedArticles({ locale, ...pagination, ...articleReadOptions(response, view) });
        await sendRestArticleCollection(response, services, articles, viewerId, { view });
      } catch (error: unknown) {
        sendServiceError(response, error);
      }
      return;
    }
    // The credential comes before the body (ADR 0058): an anonymous caller is
    // told it is anonymous and learns nothing about the featured shelf from the
    // shape of a document it is not allowed to write.
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) {
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const normalized = normalizeFeaturedWriteBody(bodyResult.value);
    if (!normalized.input) {
      sendBadInput(response, normalized.error ?? "Invalid featured input.");
      return;
    }
    try {
      const articles = await services.setFeaturedArticles({ actorId, articleIds: normalized.input.articleIds, locale });
      await sendRestArticleCollection(response, services, articles, actorId);
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "articles": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    if (request.method === "POST") {
      // The credential comes before the document (ADR 0058).
      const authorId = await authenticatedWriteActor(request, response, services, env);
      if (!authorId) {
        return;
      }
      const bodyResult = await readJsonObject(request);
      if (bodyResult.ok === false) {
        sendJsonBodyError(response, request, bodyResult);
        return;
      }
      const normalized = normalizeArticleWriteBody(bodyResult.value, false);
      if (!normalized.input) {
        sendBadInput(response, normalized.error ?? "Invalid article input.");
        return;
      }
      // zh-TW is not supported for new works (issue #417). Existing zh-TW works
      // keep their locale through the update route, which is not changed here.
      if (normalized.input.locale === "zh-TW") {
        sendBadInput(response, "locale must be zh-CN or en for new works; zh-TW is not supported.");
        return;
      }
      const rawIdempotencyKey = request.headers["idempotency-key"] ?? null;
      if (rawIdempotencyKey !== null && (typeof rawIdempotencyKey !== "string" || rawIdempotencyKey.length === 0 ||
          rawIdempotencyKey.length > 300 || rawIdempotencyKey.trim() !== rawIdempotencyKey)) {
        sendBadInput(response, "An Idempotency-Key header must be a non-empty trimmed string no longer than 300 characters.");
        return;
      }
      const idempotencyKey = typeof rawIdempotencyKey === "string" ? rawIdempotencyKey : null;
      try {
        const article = await createArticleWithSlug((input) => services.createArticle(input), normalized.input, authorId, idempotencyKey);
        sendJson(response, 201, { data: await serializeRestArticle(services, article, authorId) });
      } catch (error: unknown) {
        sendServiceError(response, error);
      }
      return;
    }
    const locale = parseLocale(url);
    const query = parseQuery(url);
    const sort = parseSort(url);
    const view = parseArticleListView(url);
    // The ceiling depends on the order: `latest` has a cursor for depth,
    // `popular` does not (see `maxArticleOffset`).
    const pagination = parseArticlePagination(url, 20, maxArticleOffset(sort ?? "latest"), sort ?? "latest");
    if (!locale || query === null || sort === null || !pagination || !view) {
      const requested = Number(url.searchParams.get("offset") ?? "0");
      sendBadInput(
        response,
        (sort === null ? null : describeArticlePageRefusal({
          sort,
          hasCursor: url.searchParams.has("cursor"),
          offset: requested,
        }))
          ?? "Invalid locale, query, sort, limit, offset, or cursor query parameter.",
      );
      return;
    }
    try {
      const viewerId = await optionalViewerId(request, services, env);
      const page = pagination.kind === "cursor"
        ? { limit: pagination.limit, cursor: pagination.cursor }
        : { limit: pagination.limit, offset: pagination.offset };
      const articles = await services.listPublishedArticles({ locale, query, sort, ...page, ...articleReadOptions(response, view) });
      await sendRestArticleCollection(response, services, articles, viewerId, { view });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "articles.related": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const slug = decodeSlug(routeParams.slug);
    const locale = parseLocale(url);
    const limit = parseInteger(url.searchParams, "limit", 6, 1, 50);
    const view = parseArticleListView(url);
    if (!slug || !locale || limit === null || !view) {
      sendBadInput(response, "Invalid article slug, locale, or limit query parameter.");
      return;
    }
    try {
      const viewerId = await optionalViewerId(request, services, env);
      const articles = await services.listRelatedArticles({ slug, locale, limit, ...articleReadOptions(response, view) });
      await sendRestArticleCollection(response, services, articles, viewerId, { view });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  /**
   * `POST /api/v1/articles/:slug/views` — one reader opened one work.
   *
   * Public and anonymous-friendly (ADR 0035): a beacon that required a session
   * would count only the people who signed in, which is the smallest and least
   * representative part of an audience. The session is optional and used for two
   * things only — keying the dedupe bucket per account, and refusing to count the
   * author's own proofreading.
   *
   * `200` covers "not counted": a second visit in the same day is an ordinary
   * answer, and a caller does not need a status code to interpret it.
   */
  "articles.views": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams, clientAddress } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const slug = decodeSlug(routeParams.slug);
    const locale = parseLocale(url);
    if (!slug || !locale) {
      sendBadInput(response, "Invalid article slug or locale.");
      return;
    }
    try {
      const actorId = await optionalViewerId(request, services, env);
      const result = await services.recordArticleView({ slug, locale, actorId, address: clientAddress });
      sendJson(response, 200, { data: result });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "articles.like": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const slug = decodeSlug(routeParams.slug);
    const locale = parseLocale(url);
    if (!slug || !locale) {
      sendBadInput(response, "Invalid article slug or locale.");
      return;
    }
    if (request.method === "GET") {
      try {
        const actorId = await optionalViewerId(request, services, env);
        const result = await services.getArticleLikeInfo({ slug, locale, actorId });
        sendJson(response, 200, { data: result });
      } catch (error: unknown) {
        sendServiceError(response, error);
      }
      return;
    }
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) {
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const normalized = normalizeLikeWriteBody(bodyResult.value);
    if (normalized.liked === null) {
      sendBadInput(response, normalized.error ?? "Invalid like input.");
      return;
    }
    try {
      const result = await services.setArticleLike({ slug, locale, actorId, liked: normalized.liked });
      sendJson(response, 200, { data: result });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "articles.comments": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const slug = decodeSlug(routeParams.slug);
    const locale = parseLocale(url);
    if (!slug || !locale) {
      sendBadInput(response, "Invalid article slug or locale.");
      return;
    }
    if (request.method === "GET") {
      const limit = parseInteger(url.searchParams, "limit", 50, 1, 100);
      if (limit === null) {
        sendBadInput(response, "Invalid comment limit.");
        return;
      }
      // `cursor` continues the thread after the last top-level comment already
      // shown. It is validated here because it is half of a sort key: an
      // unusable half can only fail in the database, and a client's typo is not
      // a server error.
      const rawCursor = url.searchParams.get("cursor");
      const cursor = rawCursor === null ? null : decodeCursor(rawCursor);
      if (rawCursor !== null && cursor === null) {
        sendBadInput(response, "Invalid comment cursor.");
        return;
      }
      try {
        const viewerId = await optionalViewerId(request, services, env);
        const comments = await services.listArticleComments(
          cursor === null ? { slug, locale, limit } : { slug, locale, limit, cursor },
        );
        // A held comment loses its body and keeps its place: the replies under
        // it still have a parent to reply to (ADR 0026 §4, Comment row).
        const held = await heldTargetIds(services, "comment");
        const masked = maskHeldComments(comments, held);
        sendJson(response, 200, { data: await serializeRestComments(services, masked, viewerId) });
      } catch (error: unknown) {
        sendServiceError(response, error);
      }
      return;
    }
    const actorId = await authenticatedWriteActor(request, response, services, env);
    if (!actorId) {
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(response, request, bodyResult);
      return;
    }
    const normalized = normalizeCommentWriteBody(bodyResult.value);
    if (!normalized.input) {
      sendBadInput(response, normalized.error ?? "Invalid comment input.");
      return;
    }
    const rawIdempotencyKey = request.headers["idempotency-key"];
    if (rawIdempotencyKey !== undefined &&
        (typeof rawIdempotencyKey !== "string" || rawIdempotencyKey.length === 0 ||
         rawIdempotencyKey.length > 300 || rawIdempotencyKey.trim() !== rawIdempotencyKey)) {
      sendBadInput(response, "Idempotency-Key must be a non-empty trimmed string no longer than 300 characters.");
      return;
    }
    const commentAction = normalized.input.parentCommentId ? "reply" : "create";
    try {
      const comment = await services.createArticleComment({
        slug, locale, actorId, ...normalized.input,
        ...(typeof rawIdempotencyKey === "string" ? { idempotencyKey: rawIdempotencyKey } : {}),
      });
      ctx.socialObservability?.observeCommentMutation({ action: commentAction, outcome: "ok" });
      sendJson(response, 201, { data: await serializeRestComment(services, comment, actorId) });
    } catch (error: unknown) {
      ctx.socialObservability?.observeCommentMutation({ action: commentAction, outcome: "error" });
      sendServiceError(response, error);
    }
  },
  "comments.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const commentId = decodeUserId(routeParams.id);
    if (!commentId) {
      sendBadInput(response, "Invalid comment ID.");
      return;
    }
    if (request.method === "PATCH") {
      // `locale` selects the edition to answer in, exactly as the thread read
      // does; the comment itself belongs to the work, not to one translation.
      const locale = parseLocale(url);
      if (!locale) {
        sendBadInput(response, "Invalid locale query parameter.");
        return;
      }
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) {
        return;
      }
      const bodyResult = await readJsonObject(request);
      if (bodyResult.ok === false) {
        sendJsonBodyError(response, request, bodyResult);
        return;
      }
      const normalized = normalizeCommentWriteBody(bodyResult.value);
      if (!normalized.input) {
        sendBadInput(response, normalized.error ?? "Invalid comment input.");
        return;
      }
      if (normalized.input.parentCommentId !== null) {
        // An edit replaces text. Moving a reply to another comment would rewrite
        // the thread it answered, and the create route is the only place a parent
        // is chosen.
        sendBadInput(response, "parentCommentId cannot be changed by an edit.");
        return;
      }
      try {
        const updated = await services.updateArticleComment({
          commentId, actorId, locale,
          content: normalized.input.content,
          contentBlocks: normalized.input.contentBlocks,
          contentBlocksVersion: normalized.input.contentBlocksVersion,
        });
        if (!updated) {
          ctx.socialObservability?.observeCommentMutation({ action: "edit", outcome: "error" });
          sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The comment was not found." } });
          return;
        }
        ctx.socialObservability?.observeCommentMutation({ action: "edit", outcome: "ok" });
        sendJson(response, 200, { data: await serializeRestComment(services, updated, actorId) });
      } catch (error: unknown) {
        ctx.socialObservability?.observeCommentMutation({ action: "edit", outcome: "error" });
        sendServiceError(response, error);
      }
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      const deleted = await services.deleteArticleComment({ commentId, actorId });
      if (!deleted) {
        // The same answer the edit path gives for a comment that is not there.
        ctx.socialObservability?.observeCommentMutation({ action: "delete", outcome: "error" });
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The comment was not found." } });
        return;
      }
      ctx.socialObservability?.observeCommentMutation({ action: "delete", outcome: "ok" });
      sendJson(response, 200, { data: { deleted } });
    } catch (error: unknown) {
      ctx.socialObservability?.observeCommentMutation({ action: "delete", outcome: "error" });
      sendServiceError(response, error);
    }
  },
  "articles.item": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (request.method === "DELETE") {
      if (!services) {
        sendUnavailable(response);
        return;
      }
      const articleId = decodeUserId(routeParams.article);
      if (!articleId) {
        sendBadInput(response, "Invalid article ID.");
        return;
      }
      try {
        const actorId = await authenticatedActorId(request, services, env);
        if (!actorId) {
          sendUnauthenticated(response);
          return;
        }
        // Soft delete: the row stays, the work leaves every list it was in.
        const result = await services.deleteArticle({ articleId, actorId });
        sendJson(response, 200, { data: result });
      } catch (error: unknown) {
        sendServiceError(response, error);
      }
      return;
    }
    if (request.method === "PUT") {
      if (!services) {
        sendUnavailable(response);
        return;
      }
      // The credential comes before the document (ADR 0058).
      const actorId = await authenticatedWriteActor(request, response, services, env);
      if (!actorId) {
        return;
      }
      const bodyResult = await readJsonObject(request);
      if (bodyResult.ok === false) {
        sendJsonBodyError(response, request, bodyResult);
        return;
      }
      const articleId = decodeUserId(routeParams.article);
      if (!articleId) {
        sendBadInput(response, "Invalid article ID.");
        return;
      }
      try {
        // The stored document's blocks: a block the author did not change keeps
        // the identifier it already has when the document is saved again. The
        // read is the author's own — another account's work is not this
        // caller's to inspect, and the write below refuses it either way.
        const stored = await services.getMyArticle({
          articleId,
          actorId,
          locale: requestedEditionLocale(bodyResult.value),
        });
        const normalized = normalizeArticleWriteBody(bodyResult.value, true, {
          previousBlocks: stored?.contentBlocks,
        });
        if (!normalized.input) {
          sendBadInput(response, normalized.error ?? "Invalid article input.");
          return;
        }
        const article = await services.updateArticle({ ...normalized.input, articleId, actorId });
        sendJson(response, 200, { data: await serializeRestArticle(services, article, actorId) });
      } catch (error: unknown) {
        sendServiceError(response, error);
      }
      return;
    }
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const slug = decodeSlug(routeParams.article);
    const locale = parseLocale(url);
    if (!slug || !locale) {
      sendBadInput(response, "Invalid article slug or locale.");
      return;
    }
    try {
      const viewerId = await optionalViewerId(request, services, env);
      const article = await services.getPublishedArticle({ slug, locale });
      // A held work is not found for a reader: the same answer it would give
      // for a slug that never existed (ADR 0026 T08).
      if (!article || await isTargetHeld(services, "article", article.id)) {
        sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The article was not found." } });
      } else {
        sendJson(response, 200, { data: await serializeRestArticle(services, article, viewerId) });
      }
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "me.deleted-articles": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const locales = authoringListLocales(url);
    const limit = parseInteger(url.searchParams, "limit", 50, 1, 100);
    if (!locales || limit === null) {
      sendBadInput(response, "Invalid locale, allLocales, or limit query parameter.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      // The recycle bin follows the same language selection as the active list.
      collectionReadBudgetFor(response)?.checkpoint();
      const pages = await settledReads(locales.map((locale) => () => services.listMyDeletedArticles({ actorId, locale, limit })));
      const articles = locales.length === 1 ? pages[0] : newestFirst(pages.flat(), (article) => article.deletedAt);
      await sendRestArticleCollection(response, services, articles, actorId, {
        meta: locales.length === 1 ? undefined : { locales },
        holds: false,
      });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
  "articles.restore": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, url, services, env, routeParams } = ctx;
    if (!services) {
      sendUnavailable(response);
      return;
    }
    const articleId = decodeUserId(routeParams.id);
    if (!articleId) {
      sendBadInput(response, "Invalid article ID.");
      return;
    }
    const locale = parseLocale(url);
    if (!locale) {
      sendBadInput(response, "Invalid locale query parameter.");
      return;
    }
    try {
      const actorId = await authenticatedActorId(request, services, env);
      if (!actorId) {
        sendUnauthenticated(response);
        return;
      }
      const article = await services.restoreArticle({ articleId, actorId, locale });
      sendJson(response, 200, { data: await serializeRestArticle(services, article, actorId) });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
});

export const ARTICLE_ROUTE_IDS: readonly string[] = Object.freeze(Object.keys(ARTICLE_ROUTE_HANDLERS));

export async function handleArticleRoutes(ctx: RestRouteContext): Promise<boolean> {
  const handler = ARTICLE_ROUTE_HANDLERS[ctx.routeId ?? ""];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
