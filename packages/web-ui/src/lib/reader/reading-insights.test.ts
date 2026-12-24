import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ShelfRecord } from "../reading-shelf.ts";
import {
  buildShelfBibtexCollection,
  buildShelfMarkdownDossier,
  buildShelfPlainBibliography,
  computeShelfInsights,
} from "./reading-insights.ts";

function makeRecord(overrides: Partial<ShelfRecord> & Pick<ShelfRecord, "slug" | "title">): ShelfRecord {
  return {
    version: 1,
    slug: overrides.slug,
    locale: overrides.locale ?? "zh-CN",
    title: overrides.title,
    author: overrides.author ?? "沈青",
    workType: overrides.workType ?? "novel",
    state: overrides.state ?? "later",
    savedAt: overrides.savedAt ?? Date.UTC(2026, 1, 1),
    updatedAt: overrides.updatedAt ?? Date.UTC(2026, 1, 2),
    revision: overrides.revision ?? "rev-1",
    tracking: overrides.tracking ?? null,
    position: overrides.position ?? null,
  };
}

function makePosition(blockId: string, percent: number) {
  return {
    blockId,
    quote: "excerpt",
    fingerprint: "deadbeef",
    length: 120,
    offset: 0,
    percent,
    sourceRevision: "rev-1",
  };
}

const SAMPLE_SHELF: readonly ShelfRecord[] = [
  makeRecord({
    slug: "winter-harbor",
    title: "冬港书简",
    author: "沈青",
    workType: "novel",
    state: "reading",
    updatedAt: Date.UTC(2026, 5, 10),
    position: makePosition("p3", 60),
  }),
  makeRecord({
    slug: "night-ferry",
    title: "夜渡",
    author: "沈青",
    workType: "poetry",
    state: "finished",
    updatedAt: Date.UTC(2026, 5, 8),
    position: makePosition("p9", 100),
  }),
  makeRecord({
    slug: "salt-and-glass",
    title: "Salt and Glass",
    author: "Clara Vance",
    locale: "en",
    workType: "other",
    state: "reading",
    updatedAt: Date.UTC(2026, 5, 9),
    position: makePosition("p2", 20),
  }),
  makeRecord({
    slug: "paper-lamp",
    title: "纸灯",
    author: "林默",
    workType: "novel",
    state: "later",
    updatedAt: Date.UTC(2026, 5, 1),
    position: null,
  }),
];

describe("reading-insights", () => {
  it("computes empty shelf metrics safely", () => {
    const empty = computeShelfInsights([]);
    assert.equal(empty.total, 0);
    assert.equal(empty.completionRate, 0);
    assert.equal(empty.activeAverageProgress, null);
    assert.equal(empty.topAuthor, null);
    assert.equal(empty.nextToResume, null);
  });

  it("computes completion rate, active progress, work types, top author, and next-to-resume", () => {
    const insights = computeShelfInsights(SAMPLE_SHELF);
    assert.equal(insights.total, 4);
    assert.equal(insights.finished, 1);
    assert.equal(insights.reading, 2);
    assert.equal(insights.later, 1);
    assert.equal(insights.completionRate, 25);
    assert.equal(insights.trackedCount, 3);
    assert.equal(insights.activeAverageProgress, 40);
    assert.deepEqual(insights.editions, { zhCN: 3, en: 1 });
    assert.deepEqual(insights.topAuthor, { author: "沈青", count: 2 });
    assert.equal(insights.nextToResume?.slug, "winter-harbor");
    assert.deepEqual(
      insights.byWorkType.map((item) => [item.workType, item.count, item.sharePercent]),
      [
        ["novel", 2, 50],
        ["poetry", 1, 25],
        ["other", 1, 25],
      ],
    );
  });

  it("falls back to most recent 'later' work when no works are actively being read", () => {
    const laterOnly = [
      makeRecord({ slug: "older", title: "Older", state: "later", updatedAt: 100 }),
      makeRecord({ slug: "newer", title: "Newer", state: "later", updatedAt: 200 }),
    ];
    assert.equal(computeShelfInsights(laterOnly).nextToResume?.slug, "newer");
  });

  it("builds structured Markdown reading dossiers for zh-CN and en", () => {
    const fixedDate = new Date("2026-12-24T00:00:00Z");
    const mdZh = buildShelfMarkdownDossier(SAMPLE_SHELF, "zh-CN", "https://nowave.example", fixedDate);
    const mdZhLines = mdZh.split("\n");
    assert.ok(mdZhLines.includes("# 无浪潮 · 个人书架文献档案"));
    assert.ok(mdZhLines.includes("## 正在阅读 (2)"));
    assert.ok(
      mdZhLines.some(
        (line) =>
          line === "- [冬港书简](https://nowave.example/articles/winter-harbor) — 沈青 [ZH · 60%]",
      ),
    );
    assert.ok(
      mdZhLines.some(
        (line) =>
          line === "- [Salt and Glass](https://nowave.example/en/articles/salt-and-glass) — Clara Vance [EN · 20%]",
      ),
    );

    const mdEn = buildShelfMarkdownDossier(SAMPLE_SHELF, "en", "https://nowave.example", fixedDate);
    const mdEnLines = mdEn.split("\n");
    assert.ok(mdEnLines.includes("# No Wave Reading Shelf Dossier"));
    assert.ok(mdEnLines.includes("## Currently Reading (2)"));
    assert.ok(mdEnLines.includes("## Finished (1)"));
  });

  it("builds combined BibTeX and numbered plain-text bibliographies", () => {
    const fixedDate = new Date("2026-12-24T00:00:00Z");
    const bib = buildShelfBibtexCollection(SAMPLE_SHELF.slice(0, 2), "https://nowave.example", fixedDate);
    assert.equal(bib.split("@online{").length - 1, 2);
    const urlLines = bib
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("url = "));
    assert.deepEqual(urlLines, [
      "url = {https://nowave.example/articles/winter-harbor},",
      "url = {https://nowave.example/articles/night-ferry},",
    ]);

    const plainZh = buildShelfPlainBibliography(SAMPLE_SHELF.slice(0, 2), "zh-CN", "https://nowave.example", fixedDate);
    assert.ok(plainZh.includes("[1] 沈青. 冬港书简[EB/OL]."));
    assert.ok(plainZh.includes("[2] 沈青. 夜渡[EB/OL]."));

    const plainEn = buildShelfPlainBibliography(SAMPLE_SHELF.slice(2, 3), "en", "https://nowave.example", fixedDate);
    assert.ok(plainEn.startsWith('[1] Vance, Clara. "Salt and Glass."'));
  });

  it("deduplicates BibTeX citation keys when zh-CN and en editions share the same slug", () => {
    const fixedDate = new Date("2026-12-24T00:00:00Z");
    const bilingualPair = [
      makeRecord({ slug: "winter-harbor", title: "冬港书简", locale: "zh-CN", author: "沈青" }),
      makeRecord({ slug: "winter-harbor", title: "Winter Harbor", locale: "en", author: "沈青" }),
    ];
    const bib = buildShelfBibtexCollection(bilingualPair, "https://nowave.example", fixedDate);
    assert.ok(bib.includes("@online{nowave2026-winter-harbor,"));
    assert.ok(bib.includes("@online{nowave2026-winter-harbor-2,"));
  });
});
