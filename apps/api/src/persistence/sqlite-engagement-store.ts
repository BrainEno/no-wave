import { createHash, randomUUID } from "node:crypto";
import { createMigrationTransactionId } from "./provider-migration-journal.ts";
import { createSqliteProviderMigrationCapture, migrationEntityKey, type CapturedChange } from "./sqlite-provider-migration-capture.ts";
import { ArticleAuthorizationError, ArticleInputError, ArticleNotFoundError, IdempotencyConflictError } from "../domain/errors.ts";
import { validateArticleLocale, validateArticleSlug } from "../domain/article.ts";
import {
  CommentDepthError, MAX_COMMENT_REPLY_DEPTH, MAX_COMMENT_TREE_DEPTH,
  validateStoredCommentContent,
} from "../domain/comment-content.ts";
import { isUuid, requiredText } from "../domain/validation.ts";
import { MY_COMMENTS_LIMIT_DEFAULT, MY_COMMENTS_LIMIT_MAX } from "../domain/interactions.ts";
import type { TypedPersistenceAdapterContract } from "../application/persistence-ports.ts";
import { isoDate } from "./sqlite.ts";
import type { SqliteRow, SqliteRunner } from "./sqlite.ts";

type MappedComment = {
  id: string;
  articleId: string;
  authorId: string;
  parentCommentId: string | null;
  content: string;
  contentBlocks: unknown;
  contentBlocksVersion: number;
  createdAt: string;
  updatedAt: string;
  editedAt: string | null;
  locale: string;
  replies: MappedComment[];
};

export function createSqliteEngagementStore(db: SqliteRunner) {
  if (!db || typeof db.prepare !== "function" || typeof db.exec !== "function") {
    throw new TypeError("A node:sqlite DatabaseSync connection is required.");
  }
  const run = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...params);
  const get = (sql: string, ...params: unknown[]) => db.prepare(sql).get(...params);
  const all = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params);
  const migrationCapture = createSqliteProviderMigrationCapture(db);
  const one = (sql: string, ...params: unknown[]): SqliteRow => {
    const row = get(sql, ...params);
    if (row === undefined) throw new Error("A query that must return a row returned nothing.");
    return row;
  };
  const transaction = <T,>(work: (transactionId: string) => T): T => {
    const transactionId = createMigrationTransactionId();
    db.exec("BEGIN IMMEDIATE");
    try { const value = work(transactionId); db.exec("COMMIT"); return value; }
    catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  };
  const requestHash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const validateActor = (actorId: unknown): string => requiredText("actorId", actorId, 300);
  function publishedArticle(slug: string, locale: string): SqliteRow {
    validateArticleSlug(slug);
    validateArticleLocale(locale);
    const row = get("SELECT a.id, a.author_id, a.slug FROM articles a JOIN article_translations t ON t.article_id = a.id WHERE a.slug = ? AND a.status = 'published' AND t.locale = ? LIMIT 1", slug, locale);
    if (!row) throw new ArticleNotFoundError("The published article was not found in this locale.");
    return row;
  }
  function likeInfo({ slug, locale = "zh-CN", actorId = null }: { slug: string; locale?: string; actorId?: string | null }) {
    validateArticleSlug(slug);
    validateArticleLocale(locale);
    if (actorId !== null) validateActor(actorId);
    const row = get("SELECT a.id AS article_id, a.slug, count(l.user_id) AS like_count, CASE WHEN ? IS NULL THEN 0 ELSE EXISTS(SELECT 1 FROM article_likes own_like WHERE own_like.article_id = a.id AND own_like.user_id = ?) END AS liked_by_viewer FROM articles a JOIN article_translations t ON t.article_id = a.id LEFT JOIN article_likes l ON l.article_id = a.id WHERE a.slug = ? AND a.status = 'published' AND t.locale = ? GROUP BY a.id, a.slug", actorId, actorId, slug, locale);
    return row ? { articleId: row.article_id, slug: row.slug, likeCount: Number(row.like_count), likedByViewer: Boolean(row.liked_by_viewer) } : null;
  }
  function mapComment(row: SqliteRow): MappedComment {
    return {
      id: row.id, articleId: row.article_id, authorId: row.author_id,
      parentCommentId: row.parent_comment_id ?? null, content: row.content,
      contentBlocks: row.content_blocks == null ? null : JSON.parse(row.content_blocks),
      contentBlocksVersion: Number(row.content_blocks_version ?? 0),
      createdAt: isoDate(row.created_at), updatedAt: isoDate(row.updated_at),
      editedAt: row.edited_at == null ? null : isoDate(row.edited_at),
      locale: row.locale, replies: [],
    };
  }
  /**
   * How far below the root a comment sits: 0 for a top-level comment (#246).
   *
   * The chain is walked upwards from the comment, which is the only direction
   * that terminates: a thread can have many replies and one parent. The write
   * path asks this about the *parent* before inserting, because a cap enforced
   * afterwards is a cap the reader has already been told about.
   */
  function commentDepth(commentId: string): number {
    const row = get(`WITH RECURSIVE chain(id, parent_comment_id, depth) AS (
        SELECT id, parent_comment_id, 0 FROM article_comments WHERE id = ?
        UNION ALL
        SELECT c.id, c.parent_comment_id, chain.depth + 1
          FROM article_comments AS c JOIN chain ON c.id = chain.parent_comment_id
      ) SELECT MAX(depth) AS depth FROM chain`, commentId);
    return Number(row?.depth ?? 0);
  }

  function notify(userId: string, eventKey: string, payload: unknown): SqliteRow | undefined {
    const id = randomUUID();
    const inserted = run("INSERT INTO notifications (id, user_id, event_key, payload, payload_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, event_key) DO NOTHING", id, userId, eventKey, JSON.stringify(payload), requestHash(payload));
    return inserted.changes === 1 ? get("SELECT * FROM notifications WHERE id = ?", id) : undefined;
  }
  function insertLikeNotification(article: SqliteRow, slug: string, locale: string, actorId: string) {
    if (article.author_id === actorId) return;
    // Recognize legacy randomized keys by business identity without changing
    // any stored notification, payload, created time or read watermark.
    if (get("SELECT id FROM notifications WHERE user_id=? AND json_extract(payload,'$.type')='article.liked' AND json_extract(payload,'$.articleId')=? AND json_extract(payload,'$.actorId')=? LIMIT 1", article.author_id, article.id, actorId)) return;
    const payload = { type: "article.liked", articleId: article.id, slug, actorId, locale };
    return notify(article.author_id, "engagement:v1:like:" + article.id + ":" + actorId, payload);
  }

  return Object.freeze({
    getArticleLikeInfo(args) { return likeInfo(args); },
    toggleArticleLike({ slug, locale = "zh-CN", actorId }) {
      validateActor(actorId);
      return transaction((transactionId) => {
        const article = publishedArticle(slug, locale);
        const existing = get("SELECT 1 AS present FROM article_likes WHERE article_id = ? AND user_id = ?", article.id, actorId);
        const changes: CapturedChange[] = [];
        if (existing) {
          run("DELETE FROM article_likes WHERE article_id = ? AND user_id = ?", article.id, actorId);
          changes.push({ entityType: "article_likes", entityId: migrationEntityKey(article.id, actorId), operation: "delete", payload: null });
        } else {
          const inserted = run("INSERT INTO article_likes (article_id, user_id) VALUES (?, ?) ON CONFLICT (article_id, user_id) DO NOTHING", article.id, actorId);
          if (inserted.changes === 1) {
            const like = one("SELECT * FROM article_likes WHERE article_id = ? AND user_id = ?", article.id, actorId);
            changes.push({ entityType: "article_likes", entityId: migrationEntityKey(article.id, actorId), operation: "upsert", payload: like });
            const notification = insertLikeNotification(article, slug, locale, actorId);
            if (notification) changes.push({ entityType: "notifications", entityId: notification.id, operation: "upsert", payload: notification });
          }
        }
        migrationCapture.captureInTransaction(db, transactionId, changes);
        return likeInfo({ slug, locale, actorId });
      });
    },
    setArticleLike({ slug, locale = "zh-CN", actorId, liked }) {
      validateArticleSlug(slug); validateArticleLocale(locale); validateActor(actorId);
      if (typeof liked !== "boolean") throw new ArticleInputError("liked must be a boolean.");
      return transaction((transactionId) => {
        const article = publishedArticle(slug, locale);
        const existing = get("SELECT 1 AS present FROM article_likes WHERE article_id = ? AND user_id = ?", article.id, actorId);
        const changes: CapturedChange[] = [];
        if (liked && !existing) {
          const inserted = run("INSERT INTO article_likes (article_id, user_id) VALUES (?, ?) ON CONFLICT (article_id, user_id) DO NOTHING", article.id, actorId);
          if (inserted.changes === 1) {
            const like = one("SELECT * FROM article_likes WHERE article_id = ? AND user_id = ?", article.id, actorId);
            changes.push({ entityType: "article_likes", entityId: migrationEntityKey(article.id, actorId), operation: "upsert", payload: like });
            const notification = insertLikeNotification(article, slug, locale, actorId);
            if (notification) changes.push({ entityType: "notifications", entityId: notification.id, operation: "upsert", payload: notification });
          }
        } else if (!liked && existing) {
          run("DELETE FROM article_likes WHERE article_id = ? AND user_id = ?", article.id, actorId);
          changes.push({ entityType: "article_likes", entityId: migrationEntityKey(article.id, actorId), operation: "delete", payload: null });
        }
        migrationCapture.captureInTransaction(db, transactionId, changes);
        return likeInfo({ slug, locale, actorId });
      });
    },
    /**
     * The thread's first page, or the page after a cursor (ADR 0034).
     *
     * `limit` counts top-level comments; each arrives with its whole reply tree,
     * so a page boundary never cuts a conversation in half. The cursor is the
     * `(created_at, id)` of the last root already shown, and the next page starts
     * strictly after it. Both halves are passed as nullable parameters and tested
     * with `IS NULL`, so one statement serves both the first page and every later
     * one — a second, nearly identical CTE is a second place for the two engines
     * to drift apart.
     *
     * `created_at` is stored at millisecond precision (the schema default is
     * `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`, and PostgreSQL migration 0031
     * enforces the same), so the text comparison below is also the chronological
     * one and nothing inside the boundary millisecond is skipped.
     */
    listArticleComments({ slug, locale = "zh-CN", limit = 50, cursor = null }) {
      validateArticleSlug(slug); validateArticleLocale(locale);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ArticleInputError("limit must be an integer between 1 and 100.");
      const at = cursor === null || cursor === undefined ? null : cursor.at;
      const afterId = cursor === null || cursor === undefined ? null : cursor.id;
      if ((at !== null && typeof at !== "string") || (afterId !== null && typeof afterId !== "string")) {
        throw new ArticleInputError("cursor must be {at, id} or null.");
      }
      const rows = all("WITH RECURSIVE page AS (SELECT ? AS at, ? AS id), target_article AS (SELECT a.id FROM articles a JOIN article_translations t ON t.article_id = a.id WHERE a.slug = ? AND a.status = 'published' AND t.locale = ?), root_comments AS (SELECT c.id, c.article_id, c.author_id, c.parent_comment_id, c.content, c.content_blocks, c.content_blocks_version, c.created_at, c.updated_at, c.edited_at, 0 AS depth FROM article_comments c JOIN target_article a ON a.id = c.article_id WHERE c.parent_comment_id IS NULL AND ((SELECT at FROM page) IS NULL OR c.created_at > (SELECT at FROM page) OR (c.created_at = (SELECT at FROM page) AND c.id > (SELECT id FROM page))) ORDER BY c.created_at ASC, c.id ASC LIMIT ?), comment_tree AS (SELECT * FROM root_comments UNION ALL SELECT child.id, child.article_id, child.author_id, child.parent_comment_id, child.content, child.content_blocks, child.content_blocks_version, child.created_at, child.updated_at, child.edited_at, parent.depth + 1 FROM article_comments child JOIN comment_tree parent ON child.parent_comment_id = parent.id WHERE parent.depth < ?) SELECT id, article_id, author_id, parent_comment_id, content, content_blocks, content_blocks_version, created_at, updated_at, edited_at, depth FROM comment_tree ORDER BY created_at ASC, id ASC", at, afterId, slug, locale, limit, MAX_COMMENT_TREE_DEPTH);
      const nodes = new Map<string, MappedComment>();
      for (const row of rows) nodes.set(row.id, mapComment({ ...row, locale }));
      const roots: MappedComment[] = [];
      for (const node of nodes.values()) {
        const parent = node.parentCommentId === null ? undefined : nodes.get(node.parentCommentId);
        if (parent) parent.replies.push(node);
        else roots.push(node);
      }
      return roots;
    },
    /**
     * The account's own comments, newest first.
     *
     * The list is **not** filtered by locale. A comment belongs to the account
     * that wrote it, not to one edition of the work; the locale only chooses
     * the title shown next to it, and the title falls back to whatever edition
     * the work does have so a reader is never left with a blank line where a
     * work's name should be.
     *
     * The cursor is the same sort key every newest-first list in this API uses:
     * `(created_at, id)` of the last row already shown. It is compared with
     * `<` and `<=` in the newest-first direction — the opposite of the comment
     * thread's ascending walk, because this list starts at the newest.
     */
    listMyComments({ actorId, locale = "zh-CN", limit = MY_COMMENTS_LIMIT_DEFAULT, cursor = null }) {
      validateActor(actorId);
      validateArticleLocale(locale);
      if (!Number.isInteger(limit) || limit < 1 || limit > MY_COMMENTS_LIMIT_MAX) {
        throw new ArticleInputError(`limit must be an integer between 1 and ${MY_COMMENTS_LIMIT_MAX}.`);
      }
      const at = cursor === null || cursor === undefined ? null : cursor.at;
      const afterId = cursor === null || cursor === undefined ? null : cursor.id;
      if ((at !== null && typeof at !== "string") || (afterId !== null && typeof afterId !== "string")) {
        throw new ArticleInputError("cursor must be {at, id} or null.");
      }
      const rows = all(
        `SELECT c.id, c.article_id, c.parent_comment_id, c.content, c.created_at, c.edited_at,
                a.slug AS article_slug,
                CASE WHEN a.deleted_at IS NOT NULL THEN 'deleted' ELSE a.status END AS article_status,
                COALESCE(preferred.title, fallback.title, '') AS article_title
           FROM article_comments c
           JOIN articles a ON a.id = c.article_id
           LEFT JOIN article_translations preferred
             ON preferred.article_id = a.id AND preferred.locale = ?
           LEFT JOIN article_translations fallback
             ON fallback.article_id = a.id
            AND fallback.locale = (SELECT MIN(t2.locale) FROM article_translations t2 WHERE t2.article_id = a.id)
          WHERE c.author_id = ?
            AND ((? IS NULL) OR c.created_at < ? OR (c.created_at = ? AND c.id < ?))
          ORDER BY c.created_at DESC, c.id DESC
          LIMIT ?`,
        locale, actorId, at, at, at, afterId, limit,
      );
      return rows.map((row) => ({
        id: row.id,
        articleId: row.article_id,
        articleSlug: row.article_slug,
        articleTitle: row.article_title,
        articleStatus: row.article_status,
        parentCommentId: row.parent_comment_id ?? null,
        content: row.content,
        createdAt: isoDate(row.created_at),
        editedAt: row.edited_at == null ? null : isoDate(row.edited_at),
        locale,
      }));
    },
    createArticleComment({ slug, locale = "zh-CN", actorId, content, contentBlocks = null, contentBlocksVersion = 0, parentCommentId = null, idempotencyKey = null }) {
      validateActor(actorId); validateArticleSlug(slug); validateArticleLocale(locale);
      const normalizedContent = validateStoredCommentContent({ content, contentBlocks, contentBlocksVersion });
      if (parentCommentId !== null && !isUuid(parentCommentId)) throw new ArticleInputError("parentCommentId must be a valid comment ID.");
      if (idempotencyKey !== null && (typeof idempotencyKey !== "string" || idempotencyKey.length === 0 ||
          idempotencyKey.length > 300 || idempotencyKey.trim() !== idempotencyKey)) {
        throw new ArticleInputError("Idempotency-Key must be a non-empty trimmed string no longer than 300 characters.");
      }
      const idempotencyKeyHash = idempotencyKey === null ? null : requestHash({
        method: "POST", route: "/api/v1/articles/" + slug + "/comments", actorId, key: idempotencyKey,
      });
      const fingerprint = requestHash({
        slug, locale, actorId, content: normalizedContent.content,
        contentBlocks: normalizedContent.contentBlocks,
        contentBlocksVersion: normalizedContent.contentBlocksVersion, parentCommentId,
      });
      return transaction((transactionId) => {
        if (idempotencyKeyHash !== null) {
          const existing = get("SELECT * FROM article_comments WHERE author_id = ? AND idempotency_key_hash = ?", actorId, idempotencyKeyHash);
          if (existing) {
            if (existing.request_hash !== fingerprint) throw new IdempotencyConflictError();
            return mapComment({ ...existing, locale });
          }
        }
        const article = publishedArticle(slug, locale);
        let parentAuthorId = null;
        if (parentCommentId !== null) {
          const parent = get("SELECT author_id FROM article_comments WHERE id = ? AND article_id = ?", parentCommentId, article.id);
          if (!parent) throw new ArticleInputError("parentCommentId must reference a comment on this article.");
          // Refused here rather than hidden later: the read path used to stop at
          // a fixed level, so a deep reply was accepted and then never returned
          // (#246). A refusal the writer can act on is the honest answer.
          if (commentDepth(parentCommentId) + 1 > MAX_COMMENT_REPLY_DEPTH) {
            throw new CommentDepthError();
          }
          parentAuthorId = parent.author_id;
        }
        const id = randomUUID();
        run("INSERT INTO article_comments (id, article_id, author_id, parent_comment_id, content, content_blocks, content_blocks_version, idempotency_key_hash, request_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          id, article.id, actorId, parentCommentId, normalizedContent.content,
          normalizedContent.contentBlocks === null ? null : JSON.stringify(normalizedContent.contentBlocks),
          normalizedContent.contentBlocksVersion, idempotencyKeyHash, idempotencyKeyHash === null ? null : fingerprint);
        const row = one("SELECT * FROM article_comments WHERE id = ?", id);
        const changes: CapturedChange[] = [{ entityType: "article_comments", entityId: id, operation: "upsert", payload: row }];
        const recipients = new Map<string, string>();
        if (article.author_id !== actorId) recipients.set(article.author_id, "article.commented");
        if (parentAuthorId && parentAuthorId !== actorId) recipients.set(parentAuthorId, "article.comment_replied");
        for (const [userId, type] of recipients) {
          const payload = { type, articleId: article.id, slug, locale, commentId: id, commenterId: actorId, parentCommentId };
          const notification = notify(userId, type + ":" + id, payload);
          if (notification) changes.push({ entityType: "notifications", entityId: notification.id, operation: "upsert", payload: notification });
        }
        migrationCapture.captureInTransaction(db, transactionId, changes);
        return mapComment({ ...row, locale });
      });
    },
    /**
     * Correct a comment's own words (ADR 0031).
     *
     * Only the author may do this, and the answer for "not yours" is the same
     * error deletion raises — a different answer here would let a caller probe
     * which comment ids exist. `parent_comment_id`, `created_at` and the
     * idempotency record are untouched: an edit replaces text, it does not create
     * a new comment or move a reply out of its thread. `edited_at` is stamped
     * once per write so a reader can see the text changed, and the previous text
     * is not retained.
     */
    updateArticleComment({ commentId, actorId, content, locale = "zh-CN", contentBlocks = null, contentBlocksVersion = 0 }) {
      if (!isUuid(commentId)) throw new ArticleInputError("commentId must be a valid comment ID.");
      validateActor(actorId);
      validateArticleLocale(locale);
      const normalizedContent = validateStoredCommentContent({ content, contentBlocks, contentBlocksVersion });
      return transaction((transactionId) => {
        const row = get("SELECT author_id FROM article_comments WHERE id = ?", commentId);
        if (!row) return null;
        if (row.author_id !== actorId) throw new ArticleAuthorizationError("You can edit only your own comment.");
        run(
          "UPDATE article_comments SET content = ?, content_blocks = ?, content_blocks_version = ?, edited_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
          normalizedContent.content,
          normalizedContent.contentBlocks === null ? null : JSON.stringify(normalizedContent.contentBlocks),
          normalizedContent.contentBlocksVersion,
          commentId,
        );
        const updated = one("SELECT * FROM article_comments WHERE id = ?", commentId);
        migrationCapture.captureInTransaction(db, transactionId, [
          { entityType: "article_comments", entityId: commentId, operation: "upsert", payload: updated },
        ]);
        return mapComment({ ...updated, locale });
      });
    },
    deleteArticleComment({ commentId, actorId }) {
      if (!isUuid(commentId)) throw new ArticleInputError("commentId must be a valid comment ID.");
      validateActor(actorId);
      return transaction((transactionId) => {
        const row = get("SELECT author_id FROM article_comments WHERE id = ?", commentId);
        if (!row) return false;
        if (row.author_id !== actorId) throw new ArticleAuthorizationError("You can delete only your own comment.");
        const deleted = all(`WITH RECURSIVE descendants(id) AS (
          SELECT id FROM article_comments WHERE id = ?
          UNION ALL SELECT child.id FROM article_comments child JOIN descendants parent ON child.parent_comment_id = parent.id
        ) SELECT id FROM descendants`, commentId);
        run("DELETE FROM article_comments WHERE id = ?", commentId);
        migrationCapture.captureInTransaction(db, transactionId, deleted.map((item) => ({
          entityType: "article_comments", entityId: item.id, operation: "delete" as const, payload: null,
        })));
        return true;
      });
    },

    /**
     * Everyone who has commented on a work, once each.
     *
     * Deleting a work eventually deletes its comments, and those are other
     * people's words: this is the list the service layer tells what is about to
     * happen to them. Distinct because one reader who wrote ten comments still
     * has one inbox, and bounded because it is read inside the request that
     * performs the deletion.
     */
    listArticleCommentAuthorIds({ articleId, limit = 200 }) {
      if (!isUuid(articleId)) throw new ArticleInputError("articleId must be a valid article ID.");
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new ArticleInputError("limit must be an integer between 1 and 1000.");
      return all(
        "SELECT author_id AS authorId, min(created_at) AS firstAt FROM article_comments WHERE article_id = ? GROUP BY author_id ORDER BY firstAt ASC, authorId ASC LIMIT ?",
        articleId, limit,
      ).map((row) => String(row.authorId));
    },
  }) satisfies Pick<TypedPersistenceAdapterContract, "getArticleLikeInfo" | "toggleArticleLike" | "setArticleLike" | "listArticleComments" | "listMyComments" | "createArticleComment" | "updateArticleComment" | "deleteArticleComment" | "listArticleCommentAuthorIds">;
}
