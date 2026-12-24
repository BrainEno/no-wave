import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthoringWorkSnapshot } from "./editorial-readiness.ts";
import {
  buildLiterarySeriesDossiers,
  exportSeriesDossierMarkdown,
  extractChapterNumber,
  extractSeriesSignal,
  parseChineseOrdinal,
} from "./series-dossier.ts";

describe("series-dossier", () => {
  it("parses Chinese and Arabic ordinals accurately", () => {
    assert.equal(parseChineseOrdinal("一"), 1);
    assert.equal(parseChineseOrdinal("十"), 10);
    assert.equal(parseChineseOrdinal("十二"), 12);
    assert.equal(parseChineseOrdinal("二十三"), 23);
    assert.equal(parseChineseOrdinal("三十"), 30);
    assert.equal(parseChineseOrdinal("42"), 42);
    assert.equal(parseChineseOrdinal(""), null);
  });

  it("extracts chapter numbers from Chinese, English, parenthetical, and slug forms", () => {
    assert.equal(
      extractChapterNumber("冬日来信：第三章 站台", "winter-letters-a"),
      3,
    );
    assert.equal(
      extractChapterNumber("冬日来信：第十二节 归途", "winter-letters-b"),
      12,
    );
    assert.equal(
      extractChapterNumber("Harbor Notes — Part 4", "harbor-notes"),
      4,
    );
    assert.equal(
      extractChapterNumber("City Sketches (二)", "city-sketches"),
      2,
    );
    assert.equal(extractChapterNumber("Untitled Draft", "autumn-log-07"), 7);
    assert.equal(
      extractChapterNumber("Standalone Essay", "standalone-essay"),
      null,
    );
  });

  it("extracts series signals from brackets, colons, dashes, and indexed slugs", () => {
    assert.deepEqual(
      extractSeriesSignal("【城市笔记】雨夜电车", "city-notes-1"),
      {
        seriesTitle: "城市笔记",
        chapterTitle: "雨夜电车",
        source: "title",
      },
    );
    assert.deepEqual(extractSeriesSignal("冬日来信：第一章 霜降", "winter-1"), {
      seriesTitle: "冬日来信",
      chapterTitle: "第一章 霜降",
      source: "title",
    });
    assert.deepEqual(
      extractSeriesSignal("Letters from North — Part 2", "north-2"),
      {
        seriesTitle: "Letters from North",
        chapterTitle: "Part 2",
        source: "title",
      },
    );
    assert.deepEqual(
      extractSeriesSignal("Untitled Chapter", "night-journal-03"),
      {
        seriesTitle: "night-journal",
        chapterTitle: "Untitled Chapter",
        source: "slug",
      },
    );
  });

  it("groups multi-chapter series, orders chapters, links prev/next, and exports Markdown", () => {
    const editions: AuthoringWorkSnapshot[] = [
      {
        id: "c2",
        slug: "winter-letters-2",
        title: "冬日来信：第二章 旧栈桥",
        locale: "zh-CN",
        status: "draft",
        contentBlocks: [
          { id: "p2", type: "paragraph", text: "第二章正文内容。".repeat(25) },
        ],
        updatedAt: "2026-03-10T00:00:00.000Z",
      },
      {
        id: "c1",
        slug: "winter-letters-1",
        title: "冬日来信：第一章 雾中车站",
        locale: "zh-CN",
        status: "published",
        contentBlocks: [
          { id: "p1", type: "paragraph", text: "第一章正文内容。".repeat(30) },
        ],
        publishedAt: "2026-03-01T00:00:00.000Z",
      },
      {
        id: "c3",
        slug: "winter-letters-3",
        title: "冬日来信：第三章 归航",
        locale: "zh-CN",
        status: "published",
        contentBlocks: [
          { id: "p3", type: "paragraph", text: "第三章正文内容。".repeat(20) },
        ],
        publishedAt: "2026-03-18T00:00:00.000Z",
      },
      {
        id: "solo",
        slug: "standalone",
        title: "单篇随笔：独木舟",
        locale: "zh-CN",
        status: "published",
        contentBlocks: [
          {
            id: "ps",
            type: "paragraph",
            text: "只有一篇，不应被归为连载系列。",
          },
        ],
      },
    ];

    const dossiers = buildLiterarySeriesDossiers(editions);
    assert.equal(dossiers.length, 1);
    const winter = dossiers[0]!;
    assert.equal(winter.seriesTitle, "冬日来信");
    assert.equal(winter.publishedCount, 2);
    assert.equal(winter.draftCount, 1);
    assert.deepEqual(
      winter.chapters.map((ch) => ch.slug),
      ["winter-letters-1", "winter-letters-2", "winter-letters-3"],
    );
    assert.equal(winter.chapters[0]?.prevSlug, null);
    assert.equal(winter.chapters[0]?.nextSlug, "winter-letters-2");
    assert.equal(winter.chapters[1]?.prevSlug, "winter-letters-1");
    assert.equal(winter.chapters[1]?.nextSlug, "winter-letters-3");
    assert.equal(winter.chapters[2]?.nextSlug, null);

    const markdown = exportSeriesDossierMarkdown(winter);
    assert.ok(markdown.includes("# 冬日来信"));
    assert.ok(markdown.includes("章节总数：3（已发表 2 / 草稿 1）"));
    assert.ok(markdown.includes("01. **第一章 雾中车站**"));
    assert.ok(markdown.includes("`/articles/winter-letters-3`"));
  });

  it("does not falsely group pure numeric date slugs and exports localized English article paths", () => {
    assert.equal(extractSeriesSignal("January Note", "2026-01"), null);
    assert.equal(extractSeriesSignal("February Note", "2026-02"), null);

    const enEditions: AuthoringWorkSnapshot[] = [
      {
        id: "e1",
        slug: "harbor-letters-1",
        title: "Harbor Letters — Part 1",
        locale: "en",
        status: "published",
        contentBlocks: [{ id: "p1", type: "paragraph", text: "Opening note." }],
      },
      {
        id: "e2",
        slug: "harbor-letters-2",
        title: "Harbor Letters — Part 2",
        locale: "en",
        status: "published",
        contentBlocks: [{ id: "p2", type: "paragraph", text: "Second note." }],
      },
    ];
    const dossiers = buildLiterarySeriesDossiers(enEditions);
    assert.equal(dossiers.length, 1);
    const md = exportSeriesDossierMarkdown(dossiers[0]!);
    assert.ok(md.includes("`/en/articles/harbor-letters-1`"));
    assert.ok(md.includes("`/en/articles/harbor-letters-2`"));
  });
});
