import assert from "node:assert/strict";
import test from "node:test";
import type { ArticleView } from "../content.ts";
import { validateEpubArchive } from "../publishing/epub-validator.ts";
import {
  buildArticleEpubEdition,
  buildCleanLiteraryMarkdown,
  buildOfflineEditionFilename,
  buildWorkTitleFilename,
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

  assert.equal(edition.filename, "冬港手记：潮汐与灯塔.epub");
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

test("EPUB, HTML, and Markdown exports share canonical footnote numbering, inline links, backlinks, and zero orphan definitions", () => {
  const article = makeSampleArticle({
    contentBlocks: [
      { id: "h1", type: "heading", level: 2, text: "一、潮汐表[^tide]", anchor: "tide-table" },
      {
        id: "p1",
        type: "paragraph",
        text: "清晨五点，防波堤上的雾灯仍在闪烁[注1]，详见[^tide]。",
        inlines: [
          { text: "清晨五点，防波堤上的雾灯仍在闪烁[注1]，", marks: ["bold"] },
          { text: "详见[^tide]。" },
        ],
      },
      { id: "q1", type: "quote", text: "引文再证[注1]。", attribution: "老引水员" },
      { id: "l1", type: "list", ordered: false, items: ["清单项[^list-note]"] },
      { id: "c1", type: "code", language: "ts", code: "const marker = '[^tide]';" },
      { id: "fn-a", type: "paragraph", text: "[注1]：见《东海航道志》1987年修订本。" },
      { id: "fn-b", type: "paragraph", text: "[^tide]: 港口潮汐观测记录，见 https://example.org/tide。" },
      { id: "fn-c", type: "paragraph", text: "[^list-note]: 列表注释内容。" },
      { id: "fn-unused", type: "paragraph", text: "[^unused]: 未被引用的定义不应出现在导出中。" },
    ],
  });

  // 1. EPUB 3.3 verification
  const epub = buildArticleEpubEdition(article, { siteOrigin: "https://nowave.press" });
  assert.equal(epub.footnoteCount, 3, "unused definition must not be counted in EPUB");
  const report = validateEpubArchive(epub.archiveBytes);
  assert.equal(report.valid, true, `Expected valid EPUB, got issues: ${JSON.stringify(report.issues)}`);
  const chapterEntry = epub.pkg.files.find((e) => e.path.startsWith("OEBPS/ch-"));
  assert.ok(chapterEntry, "chapter XHTML should exist in EPUB package");
  const chapterXml = chapterEntry.content;
  assert.ok(chapterXml.includes('epub:type="noteref" id="fn-ref-1-1" href="#fn-1"'));
  assert.ok(chapterXml.includes('epub:type="noteref" id="fn-ref-1-2" href="#fn-1"'));
  assert.ok(chapterXml.includes('epub:type="noteref" id="fn-ref-2-1" href="#fn-2"'));
  assert.ok(chapterXml.includes('epub:type="noteref" id="fn-ref-2-2" href="#fn-2"'));
  assert.ok(chapterXml.includes('epub:type="noteref" id="fn-ref-3-1" href="#fn-3"'));
  assert.ok(chapterXml.includes('<li id="fn-1" epub:type="footnote">'));
  assert.ok(chapterXml.includes('href="#fn-ref-1-1"') && chapterXml.includes('href="#fn-ref-1-2"'));
  assert.ok(!chapterXml.includes("未被引用的定义不应出现在导出中"));

  // 2. HTML5 print-ready edition verification
  const html = buildPrintableHtmlEdition(article);
  assert.equal(html.footnoteCount, 3);
  assert.ok(html.content.includes("@page { size: A4;"));
  assert.ok(html.content.includes('id="fn-ref-1-1" href="#fn-1"'));
  assert.ok(html.content.includes('id="fn-ref-1-2" href="#fn-1"'));
  assert.ok(html.content.includes('id="fn-ref-2-1" href="#fn-2"'));
  assert.ok(html.content.includes('id="fn-ref-2-2" href="#fn-2"'));
  assert.ok(html.content.includes('id="fn-ref-3-1" href="#fn-3"'));
  assert.ok(html.content.includes('<li id="fn-1">'));
  assert.ok(html.content.includes('class="fn-back" href="#fn-ref-1-1"'));
  assert.ok(html.content.includes('class="fn-back" href="#fn-ref-1-2"'));
  assert.ok(html.content.includes('<pre><code>const marker = &#39;[^tide]&#39;;</code></pre>'));
  assert.ok(!html.content.includes("未被引用的定义不应出现在导出中"));

  // 3. Markdown edition verification (Obsidian / Logseq / Pandoc compatible)
  const md = buildCleanLiteraryMarkdown(article);
  assert.equal(md.footnoteCount, 3);
  assert.ok(md.content.includes("## 一、潮汐表[^1]"));
  assert.ok(md.content.includes("清晨五点，防波堤上的雾灯仍在闪烁[^2]，详见[^1]。"));
  assert.ok(md.content.includes("> 引文再证[^2]。"));
  assert.ok(md.content.includes("- 清单项[^3]"));
  assert.ok(md.content.includes("const marker = '[^tide]';"), "code block must stay literal");
  assert.ok(md.content.includes("[^1]: 港口潮汐观测记录，见 https://example.org/tide。"));
  assert.ok(md.content.includes("[^2]: 见《东海航道志》1987年修订本。"));
  assert.ok(md.content.includes("[^3]: 列表注释内容。"));
  assert.ok(!md.content.includes("[^unused]"), "unused definition must not be emitted in Markdown");
  assert.ok(!md.content.includes("[^4]:"), "no extra definition without inline reference");
});

test("buildArticleEpubEdition deduplicates poetry/prose opening standfirst, avoids duplicate cover author, and uses title filename", () => {
  const poem = makeSampleArticle({
    slug: "xia-yilun",
    title: "下一轮",
    workType: "poetry",
    description: "想想：一个轮子造出自己然后转自己。一副手铐制定了任务然后接下了其中一环……",
    contentBlocks: [
      {
        id: "p1",
        type: "paragraph",
        text: "想想：一个轮子造出自己\n然后转自己。一副手铐制定了任务\n然后接下了其中一环",
      },
    ],
  });
  const edition = buildArticleEpubEdition(poem, { siteOrigin: "https://nowave.press" });

  assert.equal(edition.filename, "下一轮.epub");
  const chapter = edition.pkg.files.find((f) => f.path === "OEBPS/ch-001.xhtml");
  assert.ok(chapter, "expected chapter XHTML");
  assert.ok(!chapter.content.includes('class="standfirst"'), "opening summary must not duplicate body");

  const cover = edition.pkg.files.find((f) => f.path === "OEBPS/cover.xhtml");
  assert.ok(cover, "expected cover XHTML");
  const authorOccurrences = cover.content.split(poem.author.displayName).length - 1;
  assert.equal(authorOccurrences, 1, "author display name must appear only once on cover");
});

test("buildWorkTitleFilename preserves CJK titles and guards Windows reserved names", () => {
  assert.equal(buildWorkTitleFilename("下一轮", "xia-yilun", "zh-CN", "epub"), "下一轮.epub");
  assert.equal(buildWorkTitleFilename("A/B:C?*", "safe-slug", "en", "epub"), "A-B-C.epub");
  assert.equal(buildWorkTitleFilename("CON", "safe-slug", "zh-CN", "epub"), "nowave-safe-slug-zh.epub");
  assert.equal(buildWorkTitleFilename("...", "safe-slug", "en", "epub"), "nowave-safe-slug-en.epub");
});
