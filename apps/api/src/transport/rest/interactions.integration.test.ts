import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";

import { createApiServer } from "../../server.ts";
import { createSqliteClient, runSqliteMigrations } from "../../persistence/sqlite.ts";
import { createSqliteStore } from "../../persistence/sqlite-store.ts";
import { createPostgresClient, createPostgresStore } from "../../persistence/postgres.ts";
import { runMigrations } from "../../persistence/migrate.ts";

/**
 * 我的互动 — the account's own side of 关注 and 评论 (ADR 0072).
 *
 * Three properties are under test, and they are the ones a reader can
 * observe:
 *
 *   1. **The account is the server's answer.** The endpoints take no id: a
 *      caller cannot ask for somebody else's graph or somebody else's
 *      comments by naming one. An anonymous caller is refused before the list
 *      is computed.
 *   2. **The three lists agree with each other.** Following somebody makes
 *      them appear in `me.following` and makes the follower appear in the
 *      other account's `me.followers`; commenting puts the comment in the
 *      author's `me.comments` and nowhere else.
 *   3. **A comment keeps its place.** The work's slug and status travel with
 *      the comment, so a client can say where the comment is and whether the
 *      work is still there — and a withdrawn work does not take the comment
 *      with it.
 *
 * Both providers are exercised against the same contract, because the two
 * engines are where a list like this quietly drifts: one orders by a text
 * timestamp, the other by a `timestamptz`.
 */
const env = {
  AUTH_JWT_SECRET: "test-only-secret-at-least-thirty-two-bytes",
  AUTH_JWT_ISSUER: "https://auth.example.test",
  AUTH_JWT_AUDIENCE: "no-wave-api",
};

function token(sub: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "application/vnd.no-wave.access+jwt" });
  const payload = encode({
    sub, iss: env.AUTH_JWT_ISSUER, aud: env.AUTH_JWT_AUDIENCE,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300,
    sid: `session-${sub}`, jti: `token-${sub}`,
  });
  const unsigned = `${header}.${payload}`;
  return `${unsigned}.${createHmac("sha256", env.AUTH_JWT_SECRET).update(unsigned).digest("base64url")}`;
}

const blocks = (text: string) => [{ id: "p1", type: "paragraph", text }];

for (const provider of ["sqlite", "postgres"] as const) {
  test(`the account's own follow graph and comments answer over REST (${provider})`, {
    skip: provider === "postgres" && !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL to run PostgreSQL integration tests.",
  }, async () => {
    const db = provider === "sqlite" ? createSqliteClient({ filename: ":memory:", enableWal: false }) : null;
    const sql = provider === "postgres" ? await createPostgresClient({ connectionString: process.env.TEST_DATABASE_URL, max: 4 }) : null;
    if (db) await runSqliteMigrations(db);
    if (sql) await runMigrations(sql);
    const store = db ? createSqliteStore(db) : createPostgresStore(sql!);
    const suffix = randomUUID().slice(0, 8);
    const reader = `interaction-reader-${suffix}`;
    const other = `interaction-other-${suffix}`;
    const slug = `interaction-work-${suffix}`;
    const auth = (actor: string) => ({ authorization: `Bearer ${token(actor)}` });
    const jsonHeaders = (actor: string) => ({ ...auth(actor), "content-type": "application/json" });

    // The work belongs to somebody else, so the reader's comment on it is a
    // comment on a work they do not own — the ordinary case.
    await store.createArticle({
      authorId: `interaction-owner-${suffix}`, slug, title: "互动的作品", summary: "",
      locale: "zh-CN", contentBlocks: blocks("正文。"), publish: true,
    });
    await store.upsertAuthorProfile({
      userId: reader, locale: "zh-CN", displayName: "读者", bio: "",
      avatarUrl: null, websiteUrl: null,
    });
    await store.upsertAuthorProfile({
      userId: other, locale: "zh-CN", displayName: "另一位读者", bio: "",
      avatarUrl: null, websiteUrl: null,
    });

    const server = createApiServer({ store, env, logger: () => {} });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}/api/v1`;
    async function call(path: string, init: RequestInit = {}, expectedStatus?: number) {
      const response = await fetch(base + path, init);
      const result = await response.json();
      if (expectedStatus !== undefined) {
        assert.equal(response.status, expectedStatus, `${init.method ?? "GET"} ${path}: ${JSON.stringify(result)}`);
      }
      return { status: response.status, body: result as Record<string, unknown> };
    }
    const rows = (body: Record<string, unknown>): Array<Record<string, unknown>> =>
      body.data as Array<Record<string, unknown>>;

    try {
      /* --- the credential is required before anything is answered -------- */
      const anonymousFollowing = await call("/me/following");
      assert.equal(anonymousFollowing.status, 401);
      const anonymousFollowers = await call("/me/followers");
      assert.equal(anonymousFollowers.status, 401);
      const anonymousComments = await call("/me/comments");
      assert.equal(anonymousComments.status, 401);

      /* --- the graph starts empty --------------------------------------- */
      const emptyFollowing = await call("/me/following", { headers: auth(reader) }, 200);
      assert.deepEqual(rows(emptyFollowing.body), []);
      const emptyFollowers = await call("/me/followers", { headers: auth(reader) }, 200);
      assert.deepEqual(rows(emptyFollowers.body), []);
      const emptyComments = await call("/me/comments", { headers: auth(reader) }, 200);
      assert.deepEqual(rows(emptyComments.body), []);

      /* --- following shows up on both sides ----------------------------- */
      const followed = await call(`/users/${other}/follow?locale=zh-CN`, {
        method: "POST", headers: auth(reader),
      }, 200);
      assert.equal((followed.body.data as Record<string, unknown>).isFollowing, true);

      const following = await call("/me/following", { headers: auth(reader) }, 200);
      const followingRows = rows(following.body);
      assert.equal(followingRows.length, 1);
      assert.equal(followingRows[0]?.userId, other);
      assert.equal(followingRows[0]?.isFollowing, true, "the account follows the accounts in its own following list");

      const otherFollowers = await call("/me/followers", { headers: auth(other) }, 200);
      const followerRows = rows(otherFollowers.body);
      assert.equal(followerRows.length, 1);
      assert.equal(followerRows[0]?.userId, reader);
      assert.equal(
        followerRows[0]?.isFollowing,
        false,
        "the follower's own state towards the account is a different fact",
      );

      // The follower's list is not the account's list: the two directions are
      // two different questions.
      const readerFollowers = await call("/me/followers", { headers: auth(reader) }, 200);
      assert.deepEqual(rows(readerFollowers.body), []);

      /* --- a comment lands in the author's own list --------------------- */
      const created = await call(`/articles/${slug}/comments?locale=zh-CN`, {
        method: "POST", headers: jsonHeaders(reader),
        body: JSON.stringify({ content: "第一条评论" }),
        headers: { ...jsonHeaders(reader), "idempotency-key": `interaction-${suffix}` },
      }, 201);
      const commentId = String((created.body.data as Record<string, unknown>).id);

      const mine = await call("/me/comments", { headers: auth(reader) }, 200);
      const myRows = rows(mine.body);
      assert.equal(myRows.length, 1);
      assert.equal(myRows[0]?.id, commentId);
      assert.equal(myRows[0]?.content, "第一条评论");
      assert.equal(myRows[0]?.articleSlug, slug);
      assert.equal(myRows[0]?.articleTitle, "互动的作品");
      assert.equal(myRows[0]?.articleStatus, "published");
      assert.equal(myRows[0]?.editedAt, null);

      // The list is the **account's**, not the work's: the work's owner does
      // not see the reader's comment in their own list.
      const ownerComments = await call("/me/comments", { headers: auth(`interaction-owner-${suffix}`) }, 200);
      assert.deepEqual(rows(ownerComments.body), []);

      /* --- the list is newest first, and the cursor walks it ------------- */
      const second = await call(`/articles/${slug}/comments?locale=zh-CN`, {
        method: "POST",
        headers: { ...jsonHeaders(reader), "idempotency-key": `interaction-second-${suffix}` },
        body: JSON.stringify({ content: "第二条评论" }),
      }, 201);
      const secondId = String((second.body.data as Record<string, unknown>).id);

      const page = await call("/me/comments?limit=1", { headers: auth(reader) }, 200);
      const pageRows = rows(page.body);
      assert.equal(pageRows.length, 1, "the limit bounds the page");
      assert.equal(pageRows[0]?.id, secondId, "the newest comment comes first");

      const cursor = Buffer.from(`${String(pageRows[0]?.createdAt)}|${secondId}`, "utf8").toString("base64url");
      const next = await call(`/me/comments?limit=1&cursor=${encodeURIComponent(cursor)}`, {
        headers: auth(reader),
      }, 200);
      const nextRows = rows(next.body);
      assert.equal(nextRows.length, 1);
      assert.equal(nextRows[0]?.id, commentId, "the cursor continues after the last row already seen");

      const past = await call(`/me/comments?limit=1&cursor=${encodeURIComponent(cursor)}&cursor=${encodeURIComponent(cursor)}`, {
        headers: auth(reader),
      });
      assert.equal(past.status, 400, "a repeated cursor parameter is refused rather than guessed at");

      const brokenCursor = await call("/me/comments?cursor=not-a-cursor", { headers: auth(reader) });
      assert.equal(brokenCursor.status, 400);

      /* --- the list survives the work being withdrawn -------------------- */
      await store.deleteArticle({
        articleId: (await store.getPublishedArticle({ slug, locale: "zh-CN" }))!.id,
        actorId: `interaction-owner-${suffix}`,
      });
      const afterDelete = await call("/me/comments", { headers: auth(reader) }, 200);
      const afterRows = rows(afterDelete.body);
      assert.equal(afterRows.length, 2, "a withdrawn work does not take the comments with it");
      assert.ok(
        afterRows.every((row) => row.articleStatus === "deleted"),
        "the list says the work is no longer there",
      );

      /* --- unfollowing is reflected on both sides ------------------------ */
      await call(`/users/${other}/follow?locale=zh-CN`, { method: "DELETE", headers: auth(reader) }, 200);
      const afterUnfollow = await call("/me/following", { headers: auth(reader) }, 200);
      assert.deepEqual(rows(afterUnfollow.body), []);
      const otherFollowersAfter = await call("/me/followers", { headers: auth(other) }, 200);
      assert.deepEqual(rows(otherFollowersAfter.body), []);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (sql) await sql.end({ timeout: 5 });
      if (db) db.close();
    }
  });
}
