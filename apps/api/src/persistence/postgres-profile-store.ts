/**
 * PostgreSQL persistence slice: Author profiles, roles, search and follow relationships.
 *
 * Composed by postgres.ts. Row mapping and shared SQL helpers live in
 * postgres-shared.ts so every slice reads rows the same way.
 */
import { randomUUID } from "node:crypto";
import { validateArticleLocale } from "../domain/article.ts";
import { ProfileInputError, ProfileNotFoundError } from "../domain/errors.ts";
import { AUTHOR_OFFSET_MAX, AUTHOR_QUERY_MAX_LENGTH, normalizeStoredRole, validateProfileUrl, validateUserRole } from "../domain/profile.ts";
import { requiredText } from "../domain/validation.ts";
import { migrationEntityKey, type CapturedChange } from "./postgres-provider-migration-capture.ts";
import { searchContainsPattern, searchPrefixPattern, foldSearchTerm, postgresFolded, postgresFoldedSortKey } from "../domain/search-term.ts";
import { findAuthorProfile, findAuthorProfilesByIds, listRelatedProfiles, mapAuthorProfile, requestHash } from "./postgres-shared.ts";
import { createMigrationTransactionId } from "./provider-migration-journal.ts";
import type { PostgresStoreContext } from "./postgres-shared.ts";
import type { TypedPersistenceAdapterContract } from "../application/persistence-ports.ts";

export function createPostgresProfileStore(ctx: PostgresStoreContext) {
  const { sql, captureChanges } = ctx;
  return Object.freeze({
    async getAuthorProfile({ userId, locale = "zh-CN", viewerId = null }) {
      return findAuthorProfile(sql, { userId, locale, viewerId });
    },

    /** A page's author profiles in one statement; see the SQLite slice for why. */
    async getAuthorProfilesByIds({ userIds, locale = "zh-CN", viewerId = null }) {
      if (!Array.isArray(userIds)) throw new ProfileInputError("userIds must be an array.");
      return findAuthorProfilesByIds(sql, { userIds, locale, viewerId });
    },

    /**
     * The one permission question the platform asks: may this account curate?
     * A profile that does not exist answers `member` — absence of a record is
     * absence of privilege, never a reason to fail open.
     */
    async getUserRole({ userId }) {
      requiredText("userId", userId, 300);
      const rows = await sql.unsafe("SELECT role FROM user_profiles WHERE user_id = $1 LIMIT 1", [userId]);
      return normalizeStoredRole(rows[0]?.role);
    },

    async setUserRole({ actorId, userId, role }) {
      requiredText("actorId", actorId, 300);
      requiredText("userId", userId, 300);
      const validatedRole = validateUserRole(role);
      // ADR 0016, decision 3: nobody edits their own role. A single-editor
      // instance whose editor demotes themselves has no way back in.
      if (actorId === userId) throw new ProfileInputError("You cannot change your own role.");
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const existing = await tx.unsafe("SELECT user_id FROM user_profiles WHERE user_id = $1 LIMIT 1", [userId]);
        if (!existing[0]) throw new ProfileNotFoundError();
        await tx.unsafe("UPDATE user_profiles SET role = $2, updated_at = now() WHERE user_id = $1", [userId, validatedRole]);
        const rows = await tx.unsafe("SELECT * FROM user_profiles WHERE user_id = $1", [userId]);
        await captureChanges(tx, transactionId, [
          { entityType: "user_profiles", entityId: userId, operation: "upsert", payload: rows[0] },
        ]);
        return normalizeStoredRole(rows[0]?.role);
      });
    },

    /**
     * The public author directory and its search (ADR 0024).
     *
     * The SQLite provider carries the reasoning in full; this is the same query
     * in PostgreSQL: published-in-this-locale only, relevance first when there
     * is a term, reach first when there is not.
     *
     * A term is matched by a `LIKE` pattern over the *folded* name, which is
     * what the trigram index of migration 0042 can serve (#438). The pattern is
     * escaped, so a term that contains `%` or `_` is still a literal substring
     * — the same answer the SQLite provider's `instr` gives.
     */
    async searchAuthors({ query = "", locale = "zh-CN", limit = 20, offset = 0, signal }) {
      // A request that nobody is waiting for must not start a query, and a
      // request that is cancelled while the query runs must stop it: the
      // driver cancels the statement, so the database is not left scanning.
      signal?.throwIfAborted();
      validateArticleLocale(locale);
      if (typeof query !== "string" || query.length > AUTHOR_QUERY_MAX_LENGTH) {
        throw new ProfileInputError(`query must be a string no longer than ${AUTHOR_QUERY_MAX_LENGTH} characters.`);
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new ProfileInputError("limit must be an integer between 1 and 100.");
      }
      if (!Number.isInteger(offset) || offset < 0 || offset > AUTHOR_OFFSET_MAX) {
        throw new ProfileInputError(`offset must be an integer between 0 and ${AUTHOR_OFFSET_MAX}.`);
      }
      const term = foldSearchTerm(query.trim());
      const params: (string | number)[] = [locale, locale, locale];
      // Without a term this is the whole directory, ordered by reach. The reach
      // is counted in one pass over the follow table rather than one subquery
      // per profile: the directory is the one public read that has to look at
      // every author, so its cost must not be one lookup per author.
      //
      // The counts the response reports are still the page's own counts:
      // PostgreSQL evaluates the target list after the `LIMIT`, so the work
      // count of an author costs nothing until that author is on the page.
      let text = term ? "" : `WITH published AS (
           SELECT a.author_id
           FROM articles a JOIN article_translations t ON t.article_id = a.id
           WHERE a.status = 'published' AND t.locale = $3
           GROUP BY a.author_id
         ), followers AS (
           SELECT followed_id, count(*)::int AS follower_count FROM user_follows GROUP BY followed_id
         )
         SELECT p.user_id, translated.display_name, translated.bio, translated.locale,
              COALESCE(followers.follower_count, 0) AS follower_count,
              (SELECT count(*)::int FROM article_translations t JOIN articles a ON a.id = t.article_id
                WHERE a.author_id = p.user_id AND a.status = 'published' AND t.locale = $1) AS work_count
         FROM published AS pub
         JOIN user_profiles AS p ON p.user_id = pub.author_id
         JOIN LATERAL (
           SELECT t.display_name, t.bio, t.locale
           FROM user_profile_translations AS t
           WHERE t.user_id = p.user_id
           ORDER BY (t.locale = $2) DESC, (t.locale = 'zh-TW') DESC, t.locale
           LIMIT 1
         ) AS translated ON true
         LEFT JOIN followers ON followers.followed_id = p.user_id`;
      if (term) {
        // The matched profiles are found first, so the name index can serve the
        // term and the work check runs for the few profiles that matched
        // instead of for every profile on the site.
        text = `WITH matched AS (
           SELECT t.user_id
           FROM user_profile_translations AS t
           WHERE ${postgresFolded("t.display_name")} LIKE $4 ESCAPE E'\\\\'
             AND t.locale = (
               SELECT t2.locale FROM user_profile_translations AS t2
               WHERE t2.user_id = t.user_id
               ORDER BY (t2.locale = $2) DESC, (t2.locale = 'zh-TW') DESC, t2.locale
               LIMIT 1
             )
           UNION
           SELECT p.user_id FROM user_profiles AS p WHERE ${postgresFolded("p.user_id")} LIKE $4 ESCAPE E'\\\\'
         )
         SELECT p.user_id, translated.display_name, translated.bio, translated.locale,
              (SELECT count(*)::int FROM user_follows f WHERE f.followed_id = p.user_id) AS follower_count,
              (SELECT count(*)::int FROM article_translations t JOIN articles a ON a.id = t.article_id
                WHERE a.author_id = p.user_id AND a.status = 'published' AND t.locale = $1) AS work_count
         FROM matched AS m
         JOIN user_profiles AS p ON p.user_id = m.user_id
         JOIN LATERAL (
           SELECT t.display_name, t.bio, t.locale
           FROM user_profile_translations AS t
           WHERE t.user_id = p.user_id
           ORDER BY (t.locale = $2) DESC, (t.locale = 'zh-TW') DESC, t.locale
           LIMIT 1
         ) AS translated ON true
         WHERE EXISTS (
           SELECT 1 FROM articles a JOIN article_translations t ON t.article_id = a.id
           WHERE a.author_id = p.user_id AND a.status = 'published' AND t.locale = $3
         )`;
        params.push(searchContainsPattern(term));
      }
      // Relevance, then reach: an exact name first, then one that starts with
      // the term, then the author more readers already follow.
      //
      // The name is compared and ordered through the Unicode fold, and the
      // order key is compared by bytes — the same fold and the same order the
      // SQLite provider uses, so the two directories read alike.
      const foldedName = postgresFolded("translated.display_name");
      const order = term
        ? `ORDER BY (${foldedName} = $5) DESC, (${foldedName} LIKE $6) DESC, follower_count DESC, ${postgresFoldedSortKey("translated.display_name")}, p.user_id`
        : `ORDER BY follower_count DESC, ${postgresFoldedSortKey("translated.display_name")}, p.user_id`;
      if (term) params.push(term, searchPrefixPattern(term));
      text += ` ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
      params.push(limit, offset);
      const pending = sql.unsafe(text, params);
      if (signal) {
        if (!pending.signal) throw new Error("The PostgreSQL adapter cannot cancel directory reads safely.");
        // Returns the same pending query for chaining; awaiting it settles it.
        void pending.signal(signal);
      }
      const rows = await pending;
      signal?.throwIfAborted();
      return rows.map((row) => ({
        userId: row.user_id,
        displayName: row.display_name,
        bio: row.bio ?? "",
        locale: row.locale,
        followerCount: Number(row.follower_count ?? 0),
        workCount: Number(row.work_count ?? 0),
      }));
    },

    async searchUsers({ query, locale = "zh-CN", viewerId = null, limit = 20, signal }) {
      signal?.throwIfAborted();
      validateArticleLocale(locale);
      if (typeof query !== "string" || query.trim().length === 0 || query.length > 100) {
        throw new ProfileInputError("query must be non-empty and no longer than 100 characters.");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ProfileInputError("limit must be an integer between 1 and 100.");
      if (viewerId !== null) requiredText("viewerId", viewerId, 300);
      const term = foldSearchTerm(query.trim());
      // The same shape as the author search: the profiles that match are found
      // first, through the trigram index, and the profile is read afterwards.
      const pending = sql.unsafe(
        `WITH matched AS (
           SELECT t.user_id
           FROM user_profile_translations AS t
           WHERE ${postgresFolded("t.display_name")} LIKE $1 ESCAPE E'\\\\'
             AND t.locale = (
               SELECT t2.locale FROM user_profile_translations AS t2
               WHERE t2.user_id = t.user_id
               ORDER BY (t2.locale = $3) DESC, (t2.locale = 'zh-TW') DESC, t2.locale
               LIMIT 1
             )
           UNION
           SELECT p.user_id FROM user_profiles AS p WHERE ${postgresFolded("p.user_id")} LIKE $1 ESCAPE E'\\\\'
         )
         SELECT p.user_id, p.role, p.avatar_url, p.website_url, p.created_at,
                GREATEST(p.updated_at, translated.updated_at) AS updated_at,
                translated.display_name, translated.bio, translated.locale,
                (SELECT count(*)::int FROM user_follows f WHERE f.followed_id = p.user_id) AS follower_count,
                (SELECT count(*)::int FROM user_follows f WHERE f.follower_id = p.user_id) AS following_count,
                CASE WHEN $4::text IS NULL THEN false ELSE EXISTS(
                  SELECT 1 FROM user_follows f WHERE f.follower_id = $4 AND f.followed_id = p.user_id
                ) END AS is_following_viewer
         FROM matched AS m
         JOIN user_profiles AS p ON p.user_id = m.user_id
         JOIN LATERAL (
           SELECT t.display_name, t.bio, t.locale, t.updated_at
           FROM user_profile_translations AS t
           WHERE t.user_id = p.user_id
           ORDER BY (t.locale = $3) DESC, (t.locale = 'zh-TW') DESC, t.locale
           LIMIT 1
         ) AS translated ON true
         ORDER BY ${postgresFoldedSortKey("translated.display_name")}, p.user_id
         LIMIT $2`,
        [searchContainsPattern(term), limit, locale, viewerId],
      );
      if (signal) {
        if (!pending.signal) throw new Error("The PostgreSQL adapter cannot cancel directory reads safely.");
        void pending.signal(signal);
      }
      const rows = await pending;
      signal?.throwIfAborted();
      return rows.map(mapAuthorProfile);
    },

    async listFollowing({ userId, locale = "zh-CN", viewerId = null, limit = 50, signal }) {
      return listRelatedProfiles(sql, { relationship: "following", userId, locale, viewerId, limit, signal });
    },

    async listFollowers({ userId, locale = "zh-CN", viewerId = null, limit = 50, signal }) {
      return listRelatedProfiles(sql, { relationship: "followers", userId, locale, viewerId, limit, signal });
    },

    async followUser({ actorId, targetUserId }) {
      requiredText("actorId", actorId, 300);
      requiredText("targetUserId", targetUserId, 300);
      if (actorId === targetUserId) throw new ProfileInputError("You cannot follow your own account.");
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const changes: CapturedChange[] = [];
        const target = await tx.unsafe("SELECT user_id FROM user_profiles WHERE user_id = $1", [targetUserId]);
        if (target.length === 0) throw new ProfileNotFoundError();
        const inserted = await tx.unsafe(
          "INSERT INTO user_follows (follower_id, followed_id) VALUES ($1, $2) ON CONFLICT (follower_id, followed_id) DO NOTHING RETURNING follower_id",
          [actorId, targetUserId],
        );
        if (inserted.length === 1) {
          const followRows = await tx.unsafe("SELECT * FROM user_follows WHERE follower_id = $1 AND followed_id = $2", [actorId, targetUserId]);
          changes.push({ entityType: "user_follows", entityId: migrationEntityKey(actorId, targetUserId), operation: "upsert", payload: followRows[0] });
          const payload = { type: "user.followed", followerId: actorId };
          const eventKey = `engagement:v1:follow:${actorId}`;
          const notificationId = randomUUID();
          await tx.unsafe(
            "INSERT INTO notifications (id,user_id,event_key,payload,payload_hash) SELECT $1,$2,$3,$4::jsonb,$5 " +
            "WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id=$2 AND payload->>'type'='user.followed' AND payload->>'followerId'=$6) " +
            "ON CONFLICT (user_id,event_key) DO NOTHING",
            [notificationId, targetUserId, eventKey, payload, requestHash(payload), actorId],
          );
          const notificationRows = await tx.unsafe("SELECT * FROM notifications WHERE id=$1", [notificationId]);
          if (notificationRows[0]) changes.push({ entityType: "notifications", entityId: notificationRows[0].id, operation: "upsert", payload: notificationRows[0] });
        }
        await captureChanges(tx, transactionId, changes);
        return inserted.length === 1;
      });
    },

    async unfollowUser({ actorId, targetUserId }) {
      requiredText("actorId", actorId, 300);
      requiredText("targetUserId", targetUserId, 300);
      if (actorId === targetUserId) throw new ProfileInputError("You cannot unfollow your own account.");
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        const rows = await tx.unsafe(
          "DELETE FROM user_follows WHERE follower_id = $1 AND followed_id = $2 RETURNING follower_id",
          [actorId, targetUserId],
        );
        if (rows.length === 1) await captureChanges(tx, transactionId, [
          { entityType: "user_follows", entityId: migrationEntityKey(actorId, targetUserId), operation: "delete", payload: null },
        ]);
        return rows.length === 1;
      });
    },

    async upsertAuthorProfile({ userId, displayName, bio = "", avatarUrl = undefined, websiteUrl = undefined, locale = "zh-CN" }) {
      requiredText("userId", userId, 300);
      requiredText("displayName", displayName, 120);
      if (typeof bio !== "string" || bio.length > 5000) {
        throw new ProfileInputError("bio must be a string no longer than 5000 characters.");
      }
      validateArticleLocale(locale);
      const validatedAvatarUrl = validateProfileUrl("avatarUrl", avatarUrl, true);
      const validatedWebsiteUrl = validateProfileUrl("websiteUrl", websiteUrl, false);
      return sql.begin(async (tx) => {
        const transactionId = createMigrationTransactionId();
        await tx.unsafe(
          "INSERT INTO user_profiles (user_id, avatar_url, website_url) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET avatar_url = CASE WHEN $4 THEN $2 ELSE user_profiles.avatar_url END, website_url = CASE WHEN $5 THEN $3 ELSE user_profiles.website_url END, updated_at = now()",
          [userId, validatedAvatarUrl ?? null, validatedWebsiteUrl ?? null, avatarUrl !== undefined, websiteUrl !== undefined],
        );
        // Keep the materialised avatar reference in step (#163), derived from the
        // stored URL so it always matches what a reader will see.
        await tx.unsafe(
          `UPDATE user_profiles SET avatar_media_id = (
             SELECT m.id FROM media_assets m
             WHERE user_profiles.avatar_url IS NOT NULL
               AND lower(user_profiles.avatar_url) LIKE '%/media/' || lower(m.id::text) || '%'
             LIMIT 1
           ) WHERE user_id = $1`,
          [userId],
        );
        await tx.unsafe(
          "INSERT INTO user_profile_translations (user_id, locale, display_name, bio) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, locale) DO UPDATE SET display_name = EXCLUDED.display_name, bio = EXCLUDED.bio, updated_at = now()",
          [userId, locale, displayName, bio],
        );
        const rows = await tx.unsafe(
          "SELECT p.user_id, p.role, p.avatar_url, p.website_url, p.created_at, GREATEST(p.updated_at, t.updated_at) AS updated_at, t.display_name, t.bio, t.locale FROM user_profiles AS p JOIN user_profile_translations AS t ON t.user_id = p.user_id WHERE p.user_id = $1 AND t.locale = $2 LIMIT 1",
          [userId, locale],
        );
        if (!rows[0]) throw new Error("Profile row was not available after upsert.");
        const [profileRows, translationRows] = await Promise.all([
          tx.unsafe("SELECT * FROM user_profiles WHERE user_id = $1", [userId]),
          tx.unsafe("SELECT * FROM user_profile_translations WHERE user_id = $1 AND locale = $2", [userId, locale]),
        ]);
        await captureChanges(tx, transactionId, [
          { entityType: "user_profiles", entityId: userId, operation: "upsert", payload: profileRows[0] },
          { entityType: "user_profile_translations", entityId: migrationEntityKey(userId, locale), operation: "upsert", payload: translationRows[0] },
        ]);
        return mapAuthorProfile(rows[0]);
      });
    },

  }) satisfies Pick<TypedPersistenceAdapterContract, "getAuthorProfile" | "getAuthorProfilesByIds" | "getUserRole" | "setUserRole" | "searchAuthors" | "searchUsers" | "listFollowing" | "listFollowers" | "followUser" | "unfollowUser" | "upsertAuthorProfile">;
}
