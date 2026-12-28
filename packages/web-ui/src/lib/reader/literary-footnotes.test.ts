import assert from "node:assert/strict";
import test from "node:test";
import type { ArticleContentBlock } from "../content.ts";
import {
  extractLiteraryFootnotes,
  parseFootnoteSegments,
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
