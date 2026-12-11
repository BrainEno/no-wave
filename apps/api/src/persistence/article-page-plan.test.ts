import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";
import {
  createSqliteArticleStore,
  publishedArticlePageStatement,
} from "./sqlite-article-store.ts";

/**
 * The public page read's query plan.
 *
 * The page is ordered by `a.published_at DESC, a.id DESC`, and
 * `articles_published_idx` is exactly that order for published works. The
 * plan that served it before started from the translations and sorted every
 * row in the locale into a temporary B-tree — a sort as big as the table,
 * paid on **every** page, whether the reader asked for twenty works or one.
 *
 * The plan is asserted here because nothing else would notice: the rows come
 * out in the same order either way, the answers are byte-identical either
 * way, and the only symptom is that the page costs more than it should. A
 * test that checked the rows would pass on the slow plan forever.
 */

/**
 * The fixtures are written here rather than imported from the capacity
 * baseline: the baseline is a measurement tool, and the persistence layer
 * must not depend on it. What matters here is the *shape* of the data — a few
 * authors, many published works — and not the words in them.
 */
function work(index: number, authorId: string) {
  return {
    authorId,
    slug: `plan-work-${index}`,
    title: `作品 ${index}`,
    summary: `第 ${index} 篇用于查询计划回归的作品。`,
    locale: "zh-CN",
    workType: "other" as const,
    publish: true,
    contentBlocks: [
      {
        id: `p-intro-${index}`,
        type: "paragraph" as const,
        text: `这是第 ${index} 篇用于查询计划回归的作品。正文有真实的体积，好让读取不退化成空字符串。`,
      },
    ],
  };
}

test("the public page read is served by the published index, without a temporary sort", async () => {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  try {
    await runSqliteMigrations(db);
    const store = createSqliteArticleStore(db);
    for (let index = 0; index < 60; index += 1) {
      await store.createArticle(work(index, `plan-author-${index % 5}`));
    }

    // The plan of the statement the store runs. The statement comes from the
    // store itself — a test that kept its own copy of the SQL would keep
    // passing when the store's own SQL went back to the slow shape.
    const statement = publishedArticlePageStatement({
      locale: "zh-CN",
      needle: "",
      authorId: null,
      sort: "latest",
      limit: 20,
      offset: 0,
      keyset: null,
    });
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${statement.text}`)
      .all(...statement.values)
      .map((row) => String((row as { detail?: unknown }).detail ?? ""));

    assert.ok(
      plan.some((detail) => detail.includes("articles_published_idx")),
      `the published index must serve the page order, got: ${plan.join(" | ")}`,
    );
    // The whole table must not be sorted for the page.
    //
    // `USE TEMP B-TREE FOR LAST TERM OF ORDER BY` is a different thing: the
    // index orders `id` ascending while the page wants it descending, so
    // SQLite sorts only *within* the rows that share a `published_at`. That
    // is one row in production, and the plan is allowed to say so. The plan
    // this test forbids is the one that sorts every published row in the
    // locale, which is what the page used to pay for.
    assert.ok(
      !plan.some((detail) => detail.includes("TEMP B-TREE FOR ORDER BY")),
      `the page order must not sort the whole table, got: ${plan.join(" | ")}`,
    );

    // The rows are the same ones the slow plan returned.
    const page = await store.listPublishedArticles({
      locale: "zh-CN",
      query: "",
      sort: "latest",
      limit: 20,
      offset: 0,
    });
    assert.equal(page.length, 20);
    const publishedAt = page.map((article) => article.publishedAt);
    for (let index = 1; index < publishedAt.length; index += 1) {
      assert.ok(
        String(publishedAt[index - 1]) >= String(publishedAt[index]),
        "the page must stay in newest-first order",
      );
    }
  } finally {
    db.close();
  }
});

/**
 * The popular order cannot use that index, and must not pretend to.
 *
 * "Most saved" is ranked by a count computed per row, so the planner is left
 * to choose. The page read still has to work.
 */
test("the popular page read still answers, in its own order", async () => {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  try {
    await runSqliteMigrations(db);
    const store = createSqliteArticleStore(db);
    for (let index = 0; index < 12; index += 1) {
      await store.createArticle(work(index, `plan-author-${index % 3}`));
    }
    const page = await store.listPublishedArticles({
      locale: "zh-CN",
      query: "",
      sort: "popular",
      limit: 5,
      offset: 0,
    });
    assert.equal(page.length, 5);
    for (const article of page) assert.equal(article.locale, "zh-CN");
  } finally {
    db.close();
  }
});
