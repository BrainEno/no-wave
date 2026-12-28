import assert from "node:assert/strict";
import test from "node:test";
import type { ArticleView } from "../content.ts";
import { validateEpubArchive } from "../publishing/epub-validator.ts";
import {
  buildArticleEpubEdition,
  buildCleanLiteraryMarkdown,
  buildOfflineEditionFilename,
  buildPrintableHtmlEdition,
  sanitizeOfflineUrl,
} from "./article-offline-edition.ts";

function makeSampleArticle(overrides: Partial<ArticleView> = {}): ArticleView {
  return {
    slug: "winter-harbor-notes",
    title: "冬港手记：潮汐与灯塔",
    description: "一段关于海港、记忆与漫长冬夜的散文札记。",
    workType: "other",
    locale: "zh-CN",
    publishedAt: "2026-01-18T08:30:00Z",
    author: {
      username: "lin-yan",
      displayName: "林砚",
      bio: "独立写作者，关注港口史与当代散文。",
      locale: "zh-CN",
      availableLocales: ["zh-CN", "en"],
    },
    categories: ["散文", "纪实"],
    tags: ["海港", "冬夜"],
    availableLocales: ["zh-CN", "en"],
    likeCount: 12,
    contentBlocks: [
      { id: "h1", type: "heading", level: 2, text: "一、潮汐表", anchor: "tide-table" },
      { id: "p1", type: "paragraph", text: "清晨五点，防波堤上的雾灯仍在闪烁[注1]。" },
      {
        id: "q1",
        type: "quote",
        text: "时间在港口不是线性的，而是随潮水往复。",
        attribution: "老引水员手记",
      },
      {
        id: "l1",
        type: "list",
        ordered: true,
        items: ["记录涨潮时间", "校对气压计"],
      },
      { id: "fn1", type: "paragraph", text: "[注1]：见《东海航道志》1987年修订本。" },
    ],
    ...overrides,
  };
}

test("buildArticleEpubEdition produces a spec-valid EPUB 3.3 archive with footnotes", () => {
  const article = makeSampleArticle();
  const edition = buildArticleEpubEdition(article, { siteOrigin: "https://nowave.press" });

  assert.equal(edition.filename, "nowave-winter-harbor-notes-zh.epub");
  assert.equal(edition.footnoteCount, 1);
  assert.ok(edition.wordCount > 0);
  assert.ok(edition.archiveBytes.byteLength > 500);

  const report = validateEpubArchive(edition.archiveBytes);
  assert.equal(report.valid, true, `Expected valid EPUB, got issues: ${JSON.stringify(report.issues)}`);
  assert.equal(report.issues.filter((issue) => issue.severity === "error").length, 0);
});

test("buildPrintableHtmlEdition escapes hostile markup and strips javascript: image URLs", () => {
  const article = makeSampleArticle({
    title: 'Test <script>alert("xss")</script> Work',
    workType: "poetry",
    locale: "en",
    contentBlocks: [
      { id: "p1", type: "paragraph", text: "Line one\nLine two with <b>bold</b>" },
      {
        id: "img1",
        type: "image",
        src: "javascript:alert(1)",
        alt: "Evil",
        caption: "Safe caption <img src=x onerror=alert(1)>",
      },
      {
        id: "img2",
        type: "image",
        src: "https://cdn.nowave.press/harbor.jpg",
        alt: "Harbor",
        caption: "Winter harbor",
      },
    ],
  });

  const bundle = buildPrintableHtmlEdition(article);
  assert.equal(bundle.filename, "nowave-winter-harbor-notes-en.html");
  assert.ok(bundle.content.includes('data-form="poetry"'));
  assert.ok(!bundle.content.includes("<script>alert"));
  assert.ok(!bundle.content.includes("javascript:alert(1)"));
  assert.ok(bundle.content.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
  assert.ok(bundle.content.includes("https://cdn.nowave.press/harbor.jpg"));
});

test("buildCleanLiteraryMarkdown emits valid YAML frontmatter, quotes, lists, and footnotes", () => {
  const article = makeSampleArticle({
    title: 'Notes on "Silence": Part 1',
    locale: "en",
  });
  const md = buildCleanLiteraryMarkdown(article, { siteOrigin: "https://nowave.press/" });

  assert.equal(md.filename, "nowave-winter-harbor-notes-en.md");
  assert.equal(md.footnoteCount, 1);
  assert.ok(md.content.startsWith("---\n"));
  assert.ok(md.content.includes('title: "Notes on \\"Silence\\": Part 1"'));
  assert.ok(md.content.includes('source_url: "https://nowave.press/en/works/winter-harbor-notes"'));
  assert.ok(md.content.includes("## 一、潮汐表"));
  assert.ok(md.content.includes("> — 老引水员手记"));
  assert.ok(md.content.includes("1. 记录涨潮时间"));
  assert.ok(md.content.includes("[^1]: 见《东海航道志》1987年修订本。"));
});

test("buildOfflineEditionFilename and sanitizeOfflineUrl harden edge inputs", () => {
  assert.equal(buildOfflineEditionFilename("...///", "zh-CN", "epub"), "nowave-work-zh.epub");
  assert.equal(buildOfflineEditionFilename("Hello World! 2026", "en", "md"), "nowave-hello-world-2026-en.md");
  assert.equal(sanitizeOfflineUrl("/media/cover.png"), "/media/cover.png");
  assert.equal(sanitizeOfflineUrl("//evil.example/a.png"), null);
  assert.equal(sanitizeOfflineUrl("data:text/html,<script>1</script>"), null);
  assert.equal(sanitizeOfflineUrl("https://nowave.press/pic.webp"), "https://nowave.press/pic.webp");
});
