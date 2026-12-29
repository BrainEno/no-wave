import assert from "node:assert/strict";
import test from "node:test";
import { validateEpubArchive } from "./epub-validator.ts";
import {
  buildSeriesWindow,
  compileSeriesToEpub,
  computeSeriesMetrics,
  deriveArticleSeriesManifest,
  loadSeriesProgress,
  sortSeriesChapters,
  toggleChapterCompleted,
  validateSeriesSequence,
  type LiterarySeriesManifest,
  type StorageLike,
} from "./series-engine.ts";
import type { ArticleView } from "../content.ts";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function makeManifest(overrides: Partial<LiterarySeriesManifest> = {}): LiterarySeriesManifest {
  return {
    id: "ser-harbor-chronicles",
    slug: "harbor-chronicles",
    title: "冬港纪事",
    subtitle: "三部曲连载",
    description: "关于北方海港、旧船坞与冬季书信的跨年长篇连载。",
    status: "ongoing",
    locale: "zh-CN",
    author: {
      username: "lin-yan",
      displayName: "林砚",
      bio: "独立写作者。",
    },
    chapters: [
      {
        slug: "harbor-ch-2",
        title: "雾灯与回声",
        chapterNumber: 2,
        publishedAt: "2026-01-12T00:00:00Z",
        locale: "zh-CN",
        workType: "fiction",
        wordCount: 2400,
        paragraphs: ["第二章正文第一段。", "第二章正文第二段。"],
      },
      {
        slug: "harbor-ch-1",
        title: "防波堤上的来信",
        chapterNumber: 1,
        publishedAt: "2026-01-05T00:00:00Z",
        locale: "zh-CN",
        workType: "fiction",
        wordCount: 1800,
        paragraphs: ["第一章正文第一段。", "第一章正文第二段。"],
        footnotes: [{ id: "1", text: "防波堤建于1954年。" }],
      },
      {
        slug: "harbor-ch-3",
        title: "潮汐表终点",
        chapterNumber: 3,
        publishedAt: "2026-01-20T00:00:00Z",
        locale: "zh-CN",
        workType: "fiction",
        wordCount: 3000,
        paragraphs: ["第三章正文。"],
      },
    ],
    ...overrides,
  };
}

test("sortSeriesChapters and validateSeriesSequence verify contiguous chapter numbering", () => {
  const manifest = makeManifest();
  const ordered = sortSeriesChapters(manifest.chapters);
  assert.deepEqual(
    ordered.map((c) => c.chapterNumber),
    [1, 2, 3],
  );

  const audit = validateSeriesSequence(manifest);
  assert.equal(audit.valid, true);
  assert.deepEqual(audit.missingNumbers, []);
  assert.equal(audit.diagnostics.length, 0);
});

test("validateSeriesSequence flags gaps, duplicates, and non-positive chapter numbers", () => {
  const broken = makeManifest({
    chapters: [
      {
        slug: "ch-1",
        title: "One",
        chapterNumber: 1,
        locale: "en",
        workType: "essay",
        wordCount: 500,
      },
      {
        slug: "ch-1-dup",
        title: "Dup",
        chapterNumber: 1,
        locale: "en",
        workType: "essay",
        wordCount: 500,
      },
      {
        slug: "ch-4",
        title: "Four",
        chapterNumber: 4,
        locale: "en",
        workType: "essay",
        wordCount: 500,
      },
      {
        slug: "ch-zero",
        title: "Zero",
        chapterNumber: 0,
        locale: "en",
        workType: "essay",
        wordCount: 500,
      },
    ],
  });

  const audit = validateSeriesSequence(broken);
  assert.equal(audit.valid, false);
  assert.deepEqual(audit.missingNumbers, [2, 3]);
  assert.ok(audit.diagnostics.some((d) => d.code === "DUPLICATE_CHAPTER_NUMBER"));
  assert.ok(audit.diagnostics.some((d) => d.code === "NON_POSITIVE_CHAPTER"));
  assert.ok(audit.diagnostics.some((d) => d.code === "GAP_IN_SEQUENCE"));
});

test("computeSeriesMetrics computes cumulative reading time, remaining time, and prev/next pointers", () => {
  const manifest = makeManifest();
  const metrics = computeSeriesMetrics(manifest, "harbor-ch-2", ["harbor-ch-1"]);

  assert.equal(metrics.totalChapters, 3);
  assert.equal(metrics.totalWords, 7200);
  assert.equal(metrics.completedCount, 1);
  assert.equal(metrics.completionPercent, 33);
  assert.equal(metrics.previousChapter?.slug, "harbor-ch-1");
  assert.equal(metrics.currentChapter?.slug, "harbor-ch-2");
  assert.equal(metrics.nextChapter?.slug, "harbor-ch-3");
  assert.equal(metrics.resumeChapter?.slug, "harbor-ch-2");
  assert.ok(metrics.remainingReadingMinutes > 0);
  assert.ok(metrics.remainingReadingMinutes < metrics.totalReadingMinutes);
});

test("local series progress persists and toggles chapter completion cleanly", () => {
  const storage = createMemoryStorage();
  const p1 = toggleChapterCompleted("harbor-chronicles", "harbor-ch-1", storage, "2026-01-21T00:00:00Z");
  assert.deepEqual(p1.completedSlugs, ["harbor-ch-1"]);

  const loaded = loadSeriesProgress("harbor-chronicles", storage);
  assert.deepEqual(loaded.completedSlugs, ["harbor-ch-1"]);
  assert.equal(loaded.lastVisitedSlug, "harbor-ch-1");

  const p2 = toggleChapterCompleted("harbor-chronicles", "harbor-ch-1", storage, "2026-01-21T01:00:00Z");
  assert.deepEqual(p2.completedSlugs, []);
});

test("buildSeriesWindow slices long chapter lists symmetrically around the active chapter", () => {
  const chapters = Array.from({ length: 15 }, (_, idx) => ({
    slug: `ch-${idx + 1}`,
    title: `Chapter ${idx + 1}`,
    chapterNumber: idx + 1,
    locale: "en" as const,
    workType: "fiction",
    wordCount: 1000,
  }));
  const manifest = makeManifest({ locale: "en", chapters });
  const win = buildSeriesWindow(manifest, "ch-8", 5);

  assert.deepEqual(
    win.items.map((c) => c.chapterNumber),
    [6, 7, 8, 9, 10],
  );
  assert.equal(win.truncatedBefore, 5);
  assert.equal(win.truncatedAfter, 5);
});

test("compileSeriesToEpub bundles all chapters into a spec-valid EPUB 3.3 archive", () => {
  const manifest = makeManifest();
  const compiled = compileSeriesToEpub(manifest);

  assert.equal(compiled.filename, "nowave-series-harbor-chronicles-zh.epub");
  assert.equal(compiled.chapterCount, 3);
  assert.equal(compiled.totalWords, 7200);

  const report = validateEpubArchive(compiled.archiveBytes);
  assert.equal(report.valid, true, `Expected valid EPUB, got: ${JSON.stringify(report.issues)}`);
  assert.equal(report.issues.filter((i) => i.severity === "error").length, 0);
});

function makeArticleView(overrides: Partial<ArticleView> & { slug: string; title: string }): ArticleView {
  return {
    slug: overrides.slug,
    title: overrides.title,
    description: overrides.description ?? "A literary chapter.",
    workType: overrides.workType ?? "novel",
    contentBlocks: overrides.contentBlocks ?? [
      { id: "p1", type: "paragraph", text: "冬夜港口的雾灯每隔四秒闪烁一次。" },
    ],
    publishedAt: overrides.publishedAt ?? "2026-01-10T00:00:00Z",
    author: overrides.author ?? {
      username: "lin-yan",
      displayName: "林砚",
      bio: "独立写作者。",
      locale: overrides.locale ?? "zh-CN",
      availableLocales: ["zh-CN", "en"],
    },
    categories: overrides.categories ?? [],
    tags: overrides.tags ?? [],
    locale: overrides.locale ?? "zh-CN",
    availableLocales: overrides.availableLocales ?? ["zh-CN", "en"],
    likeCount: overrides.likeCount ?? 0,
    ...(overrides.listPreview ? { listPreview: overrides.listPreview } : {}),
  };
}

test("deriveArticleSeriesManifest returns null for standalone articles or single-chapter signals", () => {
  const standalone = makeArticleView({ slug: "autumn-river", title: "秋江独行" });
  assert.equal(deriveArticleSeriesManifest(standalone, [standalone]), null);

  const singlePrefix = makeArticleView({ slug: "winter-01", title: "冬日来信：第一章" });
  assert.equal(deriveArticleSeriesManifest(singlePrefix, [singlePrefix]), null);
});

test("deriveArticleSeriesManifest derives ordered manifest from same-author peers and excludes other authors", () => {
  const ch2 = makeArticleView({
    slug: "winter-letters-02",
    title: "冬日来信：第二章 雪夜回声",
    publishedAt: "2026-01-15T00:00:00Z",
  });
  const ch1ListProjection = makeArticleView({
    slug: "winter-letters-01",
    title: "冬日来信：第一章 港口雾灯",
    publishedAt: "2026-01-08T00:00:00Z",
    contentBlocks: [],
    listPreview: { locale: "zh-CN", length: 2400, poemLines: [] },
  });
  const otherAuthorCollision = makeArticleView({
    slug: "other-winter-03",
    title: "冬日来信：第三章 陌生人",
    publishedAt: "2026-01-20T00:00:00Z",
    author: {
      username: "other-writer",
      displayName: "他者",
      bio: "",
      locale: "zh-CN",
      availableLocales: ["zh-CN"],
    },
  });

  const manifest = deriveArticleSeriesManifest(ch2, [ch2, ch1ListProjection, otherAuthorCollision]);
  assert.ok(manifest);
  assert.equal(manifest.title, "冬日来信");
  assert.equal(manifest.chapters.length, 2);
  assert.deepEqual(
    manifest.chapters.map((c) => [c.chapterNumber, c.slug]),
    [
      [1, "winter-letters-01"],
      [2, "winter-letters-02"],
    ],
  );
  assert.equal(manifest.chapters[0]?.wordCount, 2400);

  // Derived manifest compiles directly into a valid EPUB 3.3 archive.
  const epub = compileSeriesToEpub(manifest);
  const report = validateEpubArchive(epub.archiveBytes);
  assert.equal(report.valid, true, `Expected valid EPUB, got: ${JSON.stringify(report.issues)}`);
});
