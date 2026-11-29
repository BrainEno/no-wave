import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createApiServer } from "../../server.ts";
import { signAccessToken } from "../../security/authentication.ts";
import { createSqliteClient, runSqliteMigrations } from "../../persistence/sqlite.ts";
import { createSqliteStore } from "../../persistence/sqlite-store.ts";
import { createPostgresClient, createPostgresStore } from "../../persistence/postgres.ts";
import { runMigrations } from "../../persistence/migrate.ts";

/**
 * The Lexical ingress at the HTTP boundary.
 *
 * Lexical state is a write-only ingress: the API converts it to the
 * application's own block document and never stores it. That makes the
 * ingress a door, and a door has to refuse what it cannot carry — a
 * malformed document, a node the contract cannot represent, a link to a
 * scheme the reader must never be able to follow — without letting anything
 * through on the way.
 *
 * The refusal itself is already proved where it is cheapest: the adapter's
 * own tests, and the content contract's. What is proved *here* is the part
 * only the boundary can show:
 *
 * - the answer is a `400` with a stable code, never a `500`;
 * - **nothing is written**: a refused article leaves no draft behind, and a
 *   refused comment leaves the thread and the comment's own text alone;
 * - the credential comes first (ADR 0058), so an anonymous caller learns
 *   nothing about the content contract from the shape of its own bad request;
 * - a document the contract *can* carry survives the round trip: it is
 *   written, read back, edited and read back again.
 */
const textNode = (text: string, extra: Record<string, unknown> = {}) => ({
  detail: 0,
  format: 0,
  mode: "normal",
  style: "",
  text,
  type: "text",
  version: 1,
  ...extra,
});

const paragraph = (...children: unknown[]) => ({
  children,
  direction: null,
  format: "",
  indent: 0,
  type: "paragraph",
  version: 1,
});

const root = (...children: unknown[]) => ({
  children,
  direction: null,
  format: "",
  indent: 0,
  type: "root",
  version: 1,
});

const editorState = (...children: unknown[]) => ({ root: root(...children) });

/** A document that is well formed, so a refusal can only come from the payload. */
const GOOD_EDITOR_STATE = editorState(paragraph(textNode("正文一段。")));

/**
 * The documents the ingress must refuse, and the reason it must give.
 *
 * The reasons are asserted, not just the status: a reader who gets a
 * `400` deserves to be told which part of their document the contract could
 * not carry, and an operator reading the logs deserves the same.
 */
const REFUSED_ARTICLE_BODIES: { name: string; body: Record<string, unknown>; message: RegExp }[] = [
  {
    name: "an editorState that is not an object",
    body: { editorState: "not a document" },
    message: /editorState must be a serialized Lexical EditorState object\./,
  },
  {
    name: "a document without a root",
    body: { editorState: {} },
    message: /editorState state\.root must be an object\./,
  },
  {
    name: "a document with no blocks",
    body: { editorState: editorState() },
    message: /editorState state\.root\.children must contain 1 to 200 blocks\./,
  },
  {
    name: "a block the contract cannot represent",
    body: { editorState: editorState({ ...root(), type: "table" }) },
    message: /unsupported block node type "table"/,
  },
  {
    name: "an inline line break",
    body: { editorState: editorState(paragraph(textNode("上"), { type: "linebreak", version: 1 }, textNode("下"))) },
    message: /unsupported inline node type "linebreak"/,
  },
  {
    name: "inline CSS the contract cannot keep",
    body: { editorState: editorState(paragraph(textNode("上色", { style: "color: red" }))) },
    message: /uses inline CSS that the article contract cannot preserve\./,
  },
  {
    name: "a link to a scheme the reader must not be able to follow",
    body: {
      editorState: editorState(paragraph({
        children: [textNode("点我")],
        direction: null,
        format: "",
        indent: 0,
        rel: null,
        target: null,
        title: null,
        type: "link",
        url: "javascript:alert(1)",
        version: 1,
      })),
    },
    message: /must be a site-relative path or a valid HTTP\(S\) URL without credentials\./,
  },
  {
    name: "a prototype-polluting field",
    body: { editorState: { root: { ...root(), ["__proto__"]: { polluted: true } } } },
    message: /contains unsupported field "__proto__"\./,
  },
  {
    name: "both a block document and an editor state",
    body: { contentBlocks: [{ id: "p1", type: "paragraph", text: "正文" }], editorState: GOOD_EDITOR_STATE },
    message: /Supply exactly one of contentBlocks or editorState\./,
  },
  {
    name: "neither a block document nor an editor state",
    body: {},
    message: /Supply exactly one of contentBlocks or editorState\./,
  },
  {
    name: "an editor state under the wrong contract version",
    body: { editorState: GOOD_EDITOR_STATE, contentBlocksVersion: 0 },
    message: /editorState requires contentBlocksVersion 1\./,
  },
  {
    // Over the document contract (1,000,000 serialized characters) and under
    // the transport's own body ceiling, so the *contract* is what refuses it.
    name: "a document larger than the contract allows",
    body: { editorState: editorState(paragraph(textNode("a".repeat(1_000_001)))) },
    message: /exceeds the serialized size limit\./,
  },
];

const testDatabase = process.env.TEST_DATABASE_URL;
let sql;
before(async () => {
  if (!testDatabase) return;
  sql = await createPostgresClient({ connectionString: testDatabase, max: 4 });
  await runMigrations(sql);
});
after(async () => { if (sql) await sql.end({ timeout: 5 }); });

for (const provider of ["sqlite", "postgres"] as const) {
  test(`the Lexical ingress refuses a malformed or hostile document and writes nothing (${provider})`, {
    skip: provider === "postgres" && !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL to run PostgreSQL integration tests.",
  }, async () => {
    const db = provider === "sqlite" ? createSqliteClient({ filename: ":memory:", enableWal: false }) : null;
    if (db) await runSqliteMigrations(db);
    const store = db ? createSqliteStore(db) : createPostgresStore(sql!);
    const suffix = randomUUID().slice(0, 8);
    const author = `ingress-author-${suffix}`;
    const slug = `ingress-work-${suffix}`;
    const env = {
      AUTH_JWT_SECRET: randomBytes(48).toString("base64"),
      AUTH_JWT_ISSUER: "https://auth.example.test",
      AUTH_JWT_AUDIENCE: "no-wave-api",
    };
    const headers = (subject: string) => {
      const now = Math.floor(Date.now() / 1000);
      return {
        authorization: `Bearer ${signAccessToken({ subject, tokenId: randomUUID(), sessionId: randomUUID(), issuedAt: now, expiresAt: now + 300, env })}`,
        "content-type": "application/json",
      };
    };

    await store.createArticle({
      authorId: `ingress-owner-${suffix}`,
      slug,
      title: "A work with a thread",
      summary: "",
      locale: "zh-CN",
      contentBlocks: [{ id: "p1", type: "paragraph", text: "可评论的正文。" }],
      publish: true,
    });

    // The generic write throttle has its own tests. Here it would answer `429`
    // before the content contract ever saw the request, which is exactly the
    // wrong thing for a test about what the contract does with a bad document.
    const server = createApiServer({
      store: {
        ...store,
        consumeRateLimit: async () => ({ allowed: true, resetAt: new Date(Date.now() + 60_000).toISOString() }),
      },
      env,
      logger: () => {},
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}/api/v1`;

    async function call(path: string, init: RequestInit = {}) {
      const response = await fetch(base + path, init);
      const body = await response.json().catch(() => ({}));
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      return { status: response.status, body: body as Record<string, unknown> };
    }

    const errorOf = (body: Record<string, unknown>) => {
      const error = body.error as Record<string, unknown> | undefined;
      return { code: String(error?.code ?? ""), message: String(error?.message ?? "") };
    };

    try {
      // ---- The article write route -------------------------------------
      for (const refused of REFUSED_ARTICLE_BODIES) {
        const response = await call("/articles", {
          method: "POST",
          headers: headers(author),
          body: JSON.stringify({ title: "不该存在的文章", locale: "zh-CN", workType: "other", ...refused.body }),
        });
        assert.equal(response.status, 400, `${refused.name}: ${JSON.stringify(response.body)}`);
        const error = errorOf(response.body);
        assert.equal(error.code, "BAD_USER_INPUT", refused.name);
        assert.match(error.message, refused.message, refused.name);
      }

      // A refused document leaves nothing behind: no draft, no slug, nothing
      // the author could later find and wonder about.
      const own = await call("/me/articles?locale=zh-CN", { headers: headers(author) });
      assert.equal(own.status, 200);
      assert.deepEqual(own.body.data, [], "a refused document wrote no article");

      // The credential comes before the body: an anonymous caller is told
      // that it is anonymous, and learns nothing about the content contract
      // from the shape of the document it sent.
      const anonymous = await call("/articles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "无凭据", locale: "zh-CN", editorState: "not a document" }),
      });
      assert.equal(anonymous.status, 401, `anonymous: ${JSON.stringify(anonymous.body)}`);
      assert.equal(errorOf(anonymous.body).code, "UNAUTHENTICATED");

      // ---- The comment write routes -----------------------------------
      const refusedComment = await call(`/articles/${slug}/comments?locale=zh-CN`, {
        method: "POST",
        headers: headers(author),
        body: JSON.stringify({ editorState: editorState(paragraph(textNode("上"), { type: "linebreak", version: 1 }, textNode("下"))), contentBlocksVersion: 1 }),
      });
      assert.equal(refusedComment.status, 400, JSON.stringify(refusedComment.body));
      assert.equal(errorOf(refusedComment.body).code, "BAD_USER_INPUT");
      assert.match(
        errorOf(refusedComment.body).message,
        /Comment content is invalid or contains unsupported rich-text content\./,
      );

      // The thread is still empty: a refused comment was not half-written.
      const emptyThread = await call(`/articles/${slug}/comments?locale=zh-CN`);
      assert.equal(emptyThread.status, 200);
      assert.deepEqual(emptyThread.body.data, [], "a refused comment wrote no comment");

      const anonymousComment = await call(`/articles/${slug}/comments?locale=zh-CN`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ editorState: "not a document" }),
      });
      assert.equal(anonymousComment.status, 401, JSON.stringify(anonymousComment.body));

      // A comment that *is* accepted, so the refused edit below has something
      // to leave alone.
      const created = await call(`/articles/${slug}/comments?locale=zh-CN`, {
        method: "POST",
        headers: headers(author),
        body: JSON.stringify({ editorState: editorState(paragraph(textNode("第一段。")), paragraph(textNode("第二段。"))), contentBlocksVersion: 1 }),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const comment = created.body.data as Record<string, unknown>;
      const commentId = String(comment.id);
      assert.equal(comment.content, "第一段。\n第二段。");

      const refusedEdit = await call(`/comments/${commentId}?locale=zh-CN`, {
        method: "PATCH",
        headers: headers(author),
        body: JSON.stringify({ editorState: editorState(paragraph(textNode("上"), { type: "linebreak", version: 1 }, textNode("下"))), contentBlocksVersion: 1 }),
      });
      assert.equal(refusedEdit.status, 400, JSON.stringify(refusedEdit.body));
      assert.equal(errorOf(refusedEdit.body).code, "BAD_USER_INPUT");

      // The comment the author wrote is still exactly that comment: a
      // refused edit does not stamp it as edited, empty it, or half-write it.
      const thread = await call(`/articles/${slug}/comments?locale=zh-CN`);
      const stored = (thread.body.data as Array<Record<string, unknown>>)[0]!;
      assert.equal(stored.content, "第一段。\n第二段。", "a refused edit left the comment's text alone");
      assert.equal(stored.editedAt, null, "a refused edit did not mark the comment as edited");
      assert.deepEqual(
        (stored.contentBlocks as Array<{ type: string; text: string }>).map((block) => block.text),
        ["第一段。", "第二段。"],
        "a refused edit left the comment's structure alone",
      );

      const anonymousEdit = await call(`/comments/${commentId}?locale=zh-CN`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ editorState: "not a document" }),
      });
      assert.equal(anonymousEdit.status, 401, JSON.stringify(anonymousEdit.body));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db?.close();
    }
  });

  test(`a document the contract can carry survives the whole round trip (${provider})`, {
    skip: provider === "postgres" && !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL to run PostgreSQL integration tests.",
  }, async () => {
    const db = provider === "sqlite" ? createSqliteClient({ filename: ":memory:", enableWal: false }) : null;
    if (db) await runSqliteMigrations(db);
    const store = db ? createSqliteStore(db) : createPostgresStore(sql!);
    const suffix = randomUUID().slice(0, 8);
    const author = `ingress-author-${suffix}`;
    const slug = `ingress-round-trip-${suffix}`;
    const env = {
      AUTH_JWT_SECRET: randomBytes(48).toString("base64"),
      AUTH_JWT_ISSUER: "https://auth.example.test",
      AUTH_JWT_AUDIENCE: "no-wave-api",
    };
    const headers = (subject: string) => {
      const now = Math.floor(Date.now() / 1000);
      return {
        authorization: `Bearer ${signAccessToken({ subject, tokenId: randomUUID(), sessionId: randomUUID(), issuedAt: now, expiresAt: now + 300, env })}`,
        "content-type": "application/json",
      };
    };

    const server = createApiServer({
      store: {
        ...store,
        consumeRateLimit: async () => ({ allowed: true, resetAt: new Date(Date.now() + 60_000).toISOString() }),
      },
      env,
      logger: () => {},
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}/api/v1`;

    async function call(path: string, init: RequestInit = {}) {
      const response = await fetch(base + path, init);
      const body = await response.json().catch(() => ({}));
      return { status: response.status, body: body as Record<string, unknown> };
    }

    const blocksOf = (body: Record<string, unknown>) =>
      ((body.data as Record<string, unknown>).contentBlocks as Array<{ type: string; text: string }>).map((block) => block.text);

    try {
      // Write: a heading, a paragraph and a marked run.
      const created = await call("/articles", {
        method: "POST",
        headers: headers(author),
        body: JSON.stringify({
          slug,
          title: "往返的一篇",
          locale: "zh-CN",
          workType: "other",
          publish: true,
          editorState: editorState(
            { ...paragraph(textNode("标题")), type: "heading", tag: "h2" },
            paragraph(textNode("正文"), textNode("加粗", { format: 1 })),
          ),
        }),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const article = created.body.data as Record<string, unknown>;
      const articleId = String(article.id);
      assert.deepEqual(blocksOf(created.body), ["标题", "正文加粗"]);

      // Read: what a reader gets back is the application-owned document, not
      // the Lexical state that was sent.
      const read = await call(`/articles/${slug}?locale=zh-CN`);
      assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.deepEqual(blocksOf(read.body), ["标题", "正文加粗"]);

      // Edit: the same route, a second document.
      const updated = await call(`/articles/${articleId}`, {
        method: "PUT",
        headers: headers(author),
        body: JSON.stringify({
          slug,
          title: "往返的一篇（改）",
          locale: "zh-CN",
          publish: true,
          editorState: editorState(paragraph(textNode("改过的正文。"))),
        }),
      });
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      assert.deepEqual(blocksOf(updated.body), ["改过的正文。"]);

      // Read again: the edit is what a reader sees now.
      const reread = await call(`/articles/${slug}?locale=zh-CN`);
      assert.equal(reread.status, 200, JSON.stringify(reread.body));
      assert.deepEqual(blocksOf(reread.body), ["改过的正文。"]);
      assert.equal((reread.body.data as Record<string, unknown>).title, "往返的一篇（改）");

      // A comment makes the same round trip on the comment contract.
      const comment = await call(`/articles/${slug}/comments?locale=zh-CN`, {
        method: "POST",
        headers: headers(author),
        body: JSON.stringify({
          editorState: editorState(paragraph(textNode("一段。")), paragraph(textNode("二段。"))),
          contentBlocksVersion: 1,
        }),
      });
      assert.equal(comment.status, 201, JSON.stringify(comment.body));
      const commentId = String((comment.body.data as Record<string, unknown>).id);

      const edited = await call(`/comments/${commentId}?locale=zh-CN`, {
        method: "PATCH",
        headers: headers(author),
        body: JSON.stringify({
          editorState: editorState(paragraph(textNode("改过的一段。"))),
          contentBlocksVersion: 1,
        }),
      });
      assert.equal(edited.status, 200, JSON.stringify(edited.body));
      assert.equal((edited.body.data as Record<string, unknown>).content, "改过的一段。");

      const thread = await call(`/articles/${slug}/comments?locale=zh-CN`);
      const stored = (thread.body.data as Array<Record<string, unknown>>)[0]!;
      assert.equal(stored.content, "改过的一段。");
      assert.notEqual(stored.editedAt, null, "an accepted edit is marked as edited");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db?.close();
    }
  });
}
