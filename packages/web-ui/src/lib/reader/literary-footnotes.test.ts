import assert from "node:assert/strict";
import test from "node:test";
import type { ArticleContentBlock } from "../content.ts";
import {
  buildFootnoteNumberMap,
  extractEligibleFootnoteTexts,
  extractLiteraryFootnotes,
  parseFootnoteSegments,
  rewriteTextFootnotesToMarkdown,
  sanitizeFootnoteHref,
  tokenizeTextWithFootnotes,
} from "./literary-footnotes.ts";

test("extractLiteraryFootnotes leaves ordinary articles without definitions untouched", () => {
  const blocks: ArticleContentBlock[] = [
    { id: "p1", type: "paragraph", text: "普通文学段落，不含任何脚注。" },
    { id: "p2", type: "quote", text: "引文段落。" },
  ];
  const result = extractLiteraryFootnotes(blocks);
  assert.equal(result.bodyBlocks.length, 2);
  assert.equal(result.footnotes.length, 0);
  assert.equal(result.diagnostics.length, 0);
});

test("extractLiteraryFootnotes resolves both Markdown [^key] and CJK [注N] syntax in reading order", () => {
  const blocks: ArticleContentBlock[] = [
    { id: "p1", type: "paragraph", text: "本雅明在《拱廊计划》[^arcades]中谈到漫游者，亦可参见旧译本[注1]。" },
    { id: "p2", type: "paragraph", text: "后文再次提及同一文献[^arcades]。" },
    { id: "d1", type: "paragraph", text: "[注1]：见 1998 年北京译本第 42 页。" },
    { id: "d2", type: "paragraph", text: "[^arcades]: Walter Benjamin, [The Arcades Project](https://example.org/arcades)." },
  ];

  const result = extractLiteraryFootnotes(blocks);
  assert.equal(result.bodyBlocks.length, 2, "definition paragraphs should be removed from bodyBlocks");
  assert.equal(result.footnotes.length, 2);

  // Reading order: [^arcades] appears before [注1]
  assert.equal(result.footnotes[0]?.number, 1);
  assert.equal(result.footnotes[0]?.key, "arcades");
  assert.deepEqual(result.footnotes[0]?.refIds, ["fn-ref-1-1", "fn-ref-1-2"]);
  assert.deepEqual(result.footnotes[0]?.referencedInBlockIds, ["p1", "p2"]);

  assert.equal(result.footnotes[1]?.number, 2);
  assert.equal(result.footnotes[1]?.key, "zh-1");
  assert.deepEqual(result.footnotes[1]?.refIds, ["fn-ref-2-1"]);
  assert.equal(result.sidenotesByBlockId.p1?.length, 2);
  assert.equal(result.sidenotesByBlockId.p2?.length, 1);
  assert.equal(result.diagnostics.length, 0);
});

test("reports orphan references, unused definitions, and duplicate definitions cleanly", () => {
  const blocks: ArticleContentBlock[] = [
    { id: "p1", type: "paragraph", text: "此处引用了不存在的注[^missing]和存在的注[^ok]。" },
    { id: "c1", type: "code", language: "ts", code: "const x = '[^ignored-in-code]';" },
    { id: "d1", type: "paragraph", text: "[^ok]: 有效注释。" },
    { id: "d2", type: "paragraph", text: "[^ok]: 重复注释。" },
    { id: "d3", type: "paragraph", text: "[^unused]: 未被引用的注释。" },
  ];

  const result = extractLiteraryFootnotes(blocks);
  assert.equal(result.footnotes.length, 2);
  assert.ok(result.diagnostics.some((d) => d.code === "orphan_reference" && d.key === "missing"));
  assert.ok(result.diagnostics.some((d) => d.code === "duplicate_definition" && d.key === "ok"));
  assert.ok(result.diagnostics.some((d) => d.code === "unused_definition" && d.key === "unused"));
  assert.ok(!result.diagnostics.some((d) => d.key === "ignored-in-code"));
});

test("neutralizes hostile URL schemes inside footnote bodies", () => {
  assert.equal(sanitizeFootnoteHref("https://example.org/work"), "https://example.org/work");
  assert.equal(sanitizeFootnoteHref("javascript:alert(1)"), null);
  assert.equal(sanitizeFootnoteHref("data:text/html,<script>x</script>"), null);

  const segments = parseFootnoteSegments(
    "参见 [恶意链接](javascript:alert(1)) 与 [安全链接](https://example.org/book) 以及 https://example.org/raw。",
  );
  const links = segments.filter((s) => s.kind === "link");
  assert.equal(links.length, 2);
  assert.equal(links[0]?.href, "https://example.org/book");
  assert.equal(links[1]?.href, "https://example.org/raw");
  assert.ok(segments.some((s) => s.kind === "text" && s.value === "恶意链接"));
});

test("tokenizeTextWithFootnotes emits sequential ref anchor IDs", () => {
  const map = new Map([["a", 1], ["zh-2", 2]]);
  const counters = new Map<number, number>();
  const tokens = tokenizeTextWithFootnotes("甲[^a]乙[注2]丙[^a]", map, counters);
  const refs = tokens.filter((t) => t.kind === "ref");
  assert.equal(refs.length, 3);
  assert.equal(refs[0]?.refAnchorId, "fn-ref-1-1");
  assert.equal(refs[1]?.refAnchorId, "fn-ref-2-1");
  assert.equal(refs[2]?.refAnchorId, "fn-ref-1-2");
});

test("resolves footnotes across every Content Contract v1 block type including rich InlineRuns and itemInlines", () => {
  const blocks: ArticleContentBlock[] = [
    {
      id: "h1",
      type: "heading",
      level: 2,
      text: "第一章：拱廊[^h-note]",
      inlines: [
        { text: "第一章：", marks: ["bold"] },
        { text: "拱廊[^h-note]", marks: ["italic"] },
      ],
    },
    {
      id: "p1",
      type: "paragraph",
      text: "正文含加粗[注1]、行内代码[^in-code]与链接[^in-link]以及再次引用[^h-note]。",
      inlines: [
        { text: "正文含加粗[注1]、", marks: ["bold"] },
        { text: "行内代码[^in-code]", marks: ["code"] },
        { text: "与" },
        { text: "链接[^in-link]", href: "https://example.org/ref" },
        { text: "以及再次引用[^h-note]。" },
      ],
    },
    {
      id: "q1",
      type: "quote",
      text: "引文注释[^q-note]。",
      inlines: [{ text: "引文注释[^q-note]。", marks: ["italic"] }],
      attribution: "无名氏",
    },
    {
      id: "l-ol",
      type: "list",
      ordered: true,
      items: ["有序项一[註2]", "有序项二[^h-note]"],
      itemInlines: [
        [{ text: "有序项一[註2]", marks: ["bold"] }],
        [{ text: "有序项二[^h-note]" }],
      ],
    },
    {
      id: "l-ul",
      type: "list",
      ordered: false,
      items: ["无序项[注1]"],
    },
    {
      id: "img1",
      type: "image",
      src: "https://example.org/pic.jpg",
      alt: "图一",
      caption: "图注说明[^img-note]",
    },
    { id: "d1", type: "paragraph", text: "[^h-note]: 标题与多处复用的注释。" },
    { id: "d2", type: "paragraph", text: "[注1]：中文注一。" },
    { id: "d3", type: "paragraph", text: "[^q-note]: 引文来源。" },
    { id: "d4", type: "paragraph", text: "[註2]：繁体中文注二。" },
    { id: "d5", type: "paragraph", text: "[^img-note]: 图像档案来源。" },
    { id: "d6", type: "paragraph", text: "[^in-code]: 代码中的字面量不应被引用。" },
    { id: "d7", type: "paragraph", text: "[^in-link]: 链接文本内不应嵌套脚注链接。" },
  ];

  const result = extractLiteraryFootnotes(blocks);
  assert.equal(result.bodyBlocks.length, 6);

  // Verify code-marked and link-marked inline runs are excluded from eligible texts
  const p1Eligible = extractEligibleFootnoteTexts(blocks[1]!);
  assert.ok(!p1Eligible.some((t) => t.includes("[^in-code]")));
  assert.ok(!p1Eligible.some((t) => t.includes("[^in-link]")));

  // Canonical reading order: h-note(1), zh-1(2), q-note(3), zh-2(4), img-note(5)
  const referenced = result.footnotes.filter((f) => f.refIds.length > 0);
  assert.deepEqual(
    referenced.map((f) => [f.number, f.key, f.refIds]),
    [
      [1, "h-note", ["fn-ref-1-1", "fn-ref-1-2", "fn-ref-1-3"]],
      [2, "zh-1", ["fn-ref-2-1", "fn-ref-2-2"]],
      [3, "q-note", ["fn-ref-3-1"]],
      [4, "zh-2", ["fn-ref-4-1"]],
      [5, "img-note", ["fn-ref-5-1"]],
    ],
  );

  // Zero duplicate ref IDs across all footnotes
  const allRefIds = referenced.flatMap((f) => f.refIds);
  assert.equal(new Set(allRefIds).size, allRefIds.length);

  // in-code and in-link definitions are flagged as unused_definition rather than referenced
  assert.ok(result.diagnostics.some((d) => d.code === "unused_definition" && d.key === "in-code"));
  assert.ok(result.diagnostics.some((d) => d.code === "unused_definition" && d.key === "in-link"));

  // Referenced-only map excludes unused definitions and rewrites CJK/named markers to canonical [^N]
  const refOnlyMap = buildFootnoteNumberMap(result.footnotes, { referencedOnly: true });
  assert.equal(refOnlyMap.size, 5);
  assert.equal(refOnlyMap.has("in-code"), false);
  assert.equal(
    rewriteTextFootnotesToMarkdown("先引[^h-note]再引[注1]和[註2]", refOnlyMap),
    "先引[^1]再引[^2]和[^4]",
  );
});
