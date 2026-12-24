import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthoringWorkSnapshot } from "./editorial-readiness.ts";
import {
  computeCreatorPortfolioAnalytics,
  exportPortfolioCsv,
  exportPortfolioMarkdown,
} from "./publication-analytics.ts";

const sampleEditions: AuthoringWorkSnapshot[] = [
  {
    id: "w-1",
    slug: "harbor-letters",
    title: "海港书简",
    description: "关于冬季港口的书信体小说。",
    locale: "zh-CN",
    status: "published",
    workType: "novel",
    contentBlocks: [
      {
        id: "b1",
        type: "paragraph",
        text: "潮汐退去后，码头只剩湿润的石阶与微弱的灯影。".repeat(12),
      },
    ],
    publishedAt: "2026-03-15T10:00:00.000Z",
    updatedAt: "2026-03-16T10:00:00.000Z",
  },
  {
    id: "w-1",
    slug: "harbor-letters",
    title: "海港書簡",
    description: "關於冬季港口的書信體小說。",
    locale: "zh-TW",
    status: "published",
    workType: "novel",
    contentBlocks: [
      {
        id: "b2",
        type: "paragraph",
        text: "潮汐退去後，碼頭只剩濕潤的石階與微弱的燈影。".repeat(12),
      },
    ],
    publishedAt: "2026-03-15T10:00:00.000Z",
    updatedAt: "2026-03-16T10:00:00.000Z",
  },
  {
    id: "w-1",
    slug: "harbor-letters",
    title: "Harbor Letters",
    description: "An epistolary novella set along a winter harbor.",
    locale: "en",
    status: "draft",
    workType: "novel",
    contentBlocks: [
      {
        id: "b3",
        type: "paragraph",
        text: "After the tide recedes, only wet stone steps remain. ".repeat(
          15,
        ),
      },
    ],
    updatedAt: "2026-03-18T10:00:00.000Z",
  },
  {
    id: "w-2",
    slug: "frost-poem",
    title: "霜降短诗",
    description: "一首关于秋末霜降与铁轨的短诗。",
    locale: "zh-CN",
    status: "published",
    workType: "poetry",
    contentBlocks: [
      {
        id: "b4",
        type: "paragraph",
        text: "铁轨在凌晨凝结白霜\n列车带走整个十月",
      },
    ],
    publishedAt: "2026-02-12T10:00:00.000Z",
  },
  {
    id: "w-3",
    slug: "unfinished-essay",
    title: "=SUM(1,2) 笔记草稿",
    locale: "zh-CN",
    status: "draft",
    workType: "other",
    contentBlocks: [
      { id: "b5", type: "paragraph", text: "还在构思中的随笔开头。" },
    ],
    updatedAt: "2026-01-20T10:00:00.000Z",
  },
];

describe("publication-analytics", () => {
  it("computes multi-locale KPIs, parity rows, work-type shares, and streak", () => {
    const analytics = computeCreatorPortfolioAnalytics(sampleEditions, {
      now: new Date("2026-03-25T00:00:00.000Z"),
      velocityMonths: 6,
    });

    assert.equal(analytics.kpis.uniqueWorks, 3);
    assert.equal(analytics.kpis.publishedWorks, 2);
    assert.equal(analytics.kpis.draftWorks, 1);
    assert.equal(analytics.kpis.totalEditions, 5);
    assert.equal(analytics.kpis.publishedEditions, 3);
    assert.equal(analytics.kpis.draftEditions, 2);
    assert.equal(analytics.kpis.triLocaleCompleteWorks, 1);
    assert.equal(analytics.kpis.activeMonthStreak, 3);
    assert.ok(analytics.kpis.averageReadinessScore > 50);

    assert.equal(analytics.velocity.length, 6);
    const marchBucket = analytics.velocity.find(
      (item) => item.month === "2026-03",
    );
    assert.equal(marchBucket?.totalCount, 3);
    assert.equal(marchBucket?.relativeHeightPct, 100);

    const w1Parity = analytics.parityRows.find((row) => row.workId === "w-1");
    assert.deepEqual(w1Parity?.locales, {
      "zh-CN": "published",
      "zh-TW": "published",
      en: "draft",
    });
    assert.equal(w1Parity?.missingCount, 0);

    const w2Parity = analytics.parityRows.find((row) => row.workId === "w-2");
    assert.equal(w2Parity?.missingCount, 2);

    const novelRow = analytics.workTypeBreakdown.find(
      (row) => row.workType === "novel",
    );
    assert.equal(novelRow?.workCount, 1);
    assert.equal(novelRow?.sharePct, 33);
  });

  it("handles empty edition arrays cleanly", () => {
    const empty = computeCreatorPortfolioAnalytics([]);
    assert.equal(empty.kpis.uniqueWorks, 0);
    assert.equal(empty.kpis.averageReadinessScore, 0);
    assert.equal(empty.kpis.activeMonthStreak, 0);
    assert.deepEqual(empty.velocity, []);
    assert.deepEqual(empty.parityRows, []);
  });

  it("exports formula-safe CSV and structured Markdown reports", () => {
    const analytics = computeCreatorPortfolioAnalytics(sampleEditions);
    const csv = exportPortfolioCsv(analytics);
    assert.ok(
      csv.includes(
        "Work ID,Title,Slug,Type,zh-CN,zh-TW,en,Missing Locales,Updated At",
      ),
    );
    assert.ok(csv.includes('"\'=SUM(1,2) 笔记草稿"'));

    const md = exportPortfolioMarkdown(analytics, {
      authorName: "无浪潮测试作者",
      generatedAt: "2026-03-25",
    });
    assert.ok(md.includes("# 创作洞察与出版体检报告"));
    assert.ok(md.includes("作者：无浪潮测试作者"));
    assert.ok(md.includes("生成日期：2026-03-25"));
    assert.ok(
      md.includes(
        "| 海港书简 | harbor-letters | published | published | draft | 0 |",
      ),
    );
  });

  it("escapes backslashes, pipes, and newlines in Markdown tables and neutralizes whitespace-prefixed CSV formulas", () => {
    const trickyEditions: AuthoringWorkSnapshot[] = [
      {
        id: "w-escape",
        slug: "escape-test",
        title: "路径 C:\\notes\\a | 竖线\n换行",
        locale: "zh-CN",
        status: "published",
        workType: "other",
        contentBlocks: [{ id: "b1", type: "paragraph", text: "正文测试。" }],
        publishedAt: "2026-03-20T10:00:00+08:00",
      },
      {
        id: "  =1+1",
        slug: "formula-test",
        title: "  +CMD('calc')",
        locale: "zh-CN",
        status: "draft",
        workType: "other",
        contentBlocks: [{ id: "b2", type: "paragraph", text: "正文测试。" }],
        updatedAt: "2026-03-20T03:00:00.000Z",
      },
    ];

    const analytics = computeCreatorPortfolioAnalytics(trickyEditions);
    // 03:00Z is 1 hour after 10:00+08:00 (02:00Z), so the 03:00Z work must sort first
    assert.equal(analytics.parityRows[0]?.workId, "  =1+1");
    assert.equal(analytics.parityRows[1]?.workId, "w-escape");

    const md = exportPortfolioMarkdown(analytics, {
      generatedAt: "2026-03-25",
    });
    assert.ok(
      md.includes(
        "| 路径 C:\\\\notes\\\\a \\| 竖线 换行 | escape-test | published | missing | missing | 2 |",
      ),
    );

    const csv = exportPortfolioCsv(analytics);
    assert.ok(csv.includes("'  =1+1"));
    assert.ok(csv.includes("'+CMD('calc')"));
  });

  it("deduplicates duplicate (workId, locale) inputs and computes cross-year streaks safely", () => {
    const dupAndCrossYear: AuthoringWorkSnapshot[] = [
      {
        id: "w-dup",
        slug: "dup",
        title: "旧草稿",
        locale: "zh-CN",
        status: "draft",
        workType: "other",
        contentBlocks: [{ id: "b1", type: "paragraph", text: "旧内容" }],
        updatedAt: "2025-12-01T00:00:00.000Z",
      },
      {
        id: "w-dup",
        slug: "dup",
        title: "新发布",
        locale: "zh-CN",
        status: "published",
        workType: "other",
        contentBlocks: [{ id: "b2", type: "paragraph", text: "新内容更完整" }],
        publishedAt: "2025-12-15T00:00:00.000Z",
      },
      {
        id: "w-jan",
        slug: "jan-work",
        title: "一月新作",
        locale: "zh-CN",
        status: "published",
        workType: "poetry",
        contentBlocks: [{ id: "b3", type: "paragraph", text: "冬雪" }],
        publishedAt: "2026-01-05T00:00:00.000Z",
      },
      {
        id: "w-bad-ts",
        slug: "bad-ts",
        title: "无效时间戳",
        locale: "zh-CN",
        status: "draft",
        workType: "other",
        contentBlocks: [{ id: "b4", type: "paragraph", text: "无时间" }],
        updatedAt: "not-a-valid-date",
      },
    ];

    const analytics = computeCreatorPortfolioAnalytics(dupAndCrossYear);
    assert.equal(analytics.kpis.uniqueWorks, 3);
    assert.equal(analytics.kpis.totalEditions, 3);
    assert.equal(analytics.kpis.publishedEditions, 2);
    assert.equal(analytics.kpis.activeMonthStreak, 2);
  });
});
