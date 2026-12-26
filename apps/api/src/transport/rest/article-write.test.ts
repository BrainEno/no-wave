import assert from "node:assert/strict";
import test from "node:test";
import { normalizeArticleWriteBody } from "./bodies.ts";

/**
 * Article write bodies: what the transport accepts before the domain sees it.
 * The slug and the summary are both optional at this layer — creation derives
 * the slug from the title, and a blank summary is derived from the body — so
 * the contract is asserted here rather than inside a route handler.
 */
const editorState = (text: string, extra: Record<string, unknown> = {}) => ({
  root: {
    children: [
      {
        children: [{ detail: 0, format: 0, mode: "normal", style: "", text, type: "text", version: 1 }],
        direction: null,
        format: "",
        indent: 0,
        type: "paragraph",
        version: 1,
        ...extra,
      },
    ],
    direction: null,
    format: "",
    indent: 0,
    type: "root",
    version: 1,
  },
});

const createBody = (overrides: Record<string, unknown> = {}) => ({
  title: "无浪文学的第一篇文章",
  editorState: editorState("第一段正文。第二段正文。"),
  contentBlocksVersion: 1,
  ...overrides,
});

test("creation without a slug leaves the slug to be generated from the title", () => {
  const { input, error } = normalizeArticleWriteBody(createBody(), false);
  assert.equal(error, null);
  assert.equal(input === null, false);
  assert.equal(Object.hasOwn(input ?? {}, "slug"), false);
});

test("a supplied slug is kept (trimmed) so explicit addresses still work", () => {
  const { input } = normalizeArticleWriteBody(createBody({ slug: "  hand-written-slug  " }), false);
  assert.equal(input?.slug, "hand-written-slug");
  const { error } = normalizeArticleWriteBody(createBody({ slug: 42 }), false);
  assert.match(error ?? "", /slug must be a string/);
});

test("updates must name the slug of the article they address", () => {
  const { input, error } = normalizeArticleWriteBody(createBody({ publish: true }), true);
  assert.equal(input, null);
  assert.match(error ?? "", /slug must be supplied/);
  const updated = normalizeArticleWriteBody(createBody({ slug: "existing-slug", publish: true }), true);
  assert.equal(updated.input?.slug, "existing-slug");
});

test("an empty or whitespace summary is derived from the beginning of the body", () => {
  const blank = normalizeArticleWriteBody(createBody({ summary: "" }), false);
  assert.equal(blank.input?.summary, "第一段正文。第二段正文。");
  const whitespace = normalizeArticleWriteBody(createBody({ summary: "   " }), false);
  assert.equal(whitespace.input?.summary, "第一段正文。第二段正文。");
  const omitted = normalizeArticleWriteBody(createBody(), false);
  assert.equal(omitted.input?.summary, "第一段正文。第二段正文。");
});

test("a written summary is preserved verbatim", () => {
  const { input } = normalizeArticleWriteBody(createBody({ summary: "作者自己写的摘要。" }), false);
  assert.equal(input?.summary, "作者自己写的摘要。");
});

test("an element-level Lexical text format no longer fails the conversion", () => {
  const { input, error } = normalizeArticleWriteBody(
    createBody({ editorState: editorState("正文内容", { textFormat: 1, textStyle: "" }) }),
    false,
  );
  assert.equal(error, null);
  assert.equal(input === null, false);
});

test("an editor state without any text content reports empty content", () => {
  const { input, error } = normalizeArticleWriteBody(createBody({ editorState: editorState("") }), false);
  assert.equal(input, null);
  assert.match(error ?? "", /at least one block with text content/);
});


test("an update keeps the identifier of a block the author did not change", () => {
  const paragraph = (text: string) => ({
    children: [{ detail: 0, format: 0, mode: "normal", style: "", text, type: "text", version: 1 }],
    direction: null,
    format: "",
    indent: 0,
    type: "paragraph",
    version: 1,
  });
  const state = {
    root: {
      children: [paragraph("改过的第一段。"), paragraph("没有改动的第二段。")],
      direction: null,
      format: "",
      indent: 0,
      type: "root",
      version: 1,
    },
  };
  const body = {
    title: "标识保持",
    editorState: state,
    contentBlocksVersion: 1,
    slug: "existing",
    publish: false,
  };
  const previousBlocks = [
    { id: "intro", type: "paragraph", text: "原来的第一段。" },
    { id: "kept", type: "paragraph", text: "没有改动的第二段。" },
  ];
  const identifiers = (input: { contentBlocks?: string } | null): string[] =>
    (JSON.parse(input?.contentBlocks ?? "[]") as { id: string }[]).map((block) => block.id);

  // Without the stored document the server can only number the blocks it sees.
  const numbered = normalizeArticleWriteBody(body, true);
  assert.equal(numbered.error, null);
  assert.deepEqual(identifiers(numbered.input), ["lexical-block-1", "lexical-block-2"]);

  // With it, the block the author did not touch keeps the identifier the
  // stored document gave it, and only the edited block gets a new one.
  const reused = normalizeArticleWriteBody(body, true, { previousBlocks });
  assert.equal(reused.error, null);
  assert.deepEqual(identifiers(reused.input), ["lexical-block-1", "kept"]);
});

test("conditional updates preserve full bigint revisions and reject malformed versions", () => {
  const body = createBody({ slug: "existing", publish: true, expectedRevision: "9007199254740993" });
  assert.equal(normalizeArticleWriteBody(body, true).input?.expectedRevision, "9007199254740993");
  for (const expectedRevision of [null, 1, "", "01", "-1", "1.0", "1e3", " 1", "9223372036854775808"]) {
    const result = normalizeArticleWriteBody({ ...body, expectedRevision }, true);
    assert.equal(result.input, null, JSON.stringify(expectedRevision));
    assert.match(result.error!, /expectedRevision/);
  }
  assert.equal(normalizeArticleWriteBody(body, false).input, null, "create cannot accept an update precondition");
});

test("direct contentBlocks updates from mobile/REST clients also preserve stable block identifiers", () => {
  const previousBlocks = [
    { id: "intro", type: "paragraph", text: "原来的第一段。" },
    { id: "kept", type: "paragraph", text: "没有改动的第二段。" },
  ];
  const body = {
    title: "移动端更新",
    slug: "existing",
    publish: false,
    contentBlocksVersion: 1,
    contentBlocks: [
      { id: "mobile-fresh-1", type: "paragraph", text: "移动端改过的第一段。" },
      { id: "mobile-fresh-2", type: "paragraph", text: "没有改动的第二段。" },
    ],
  };

  const result = normalizeArticleWriteBody(body, true, { previousBlocks });
  assert.equal(result.error, null);
  const parsed = JSON.parse(result.input?.contentBlocks ?? "[]") as { id: string }[];
  assert.deepEqual(parsed.map((block) => block.id), ["mobile-fresh-1", "kept"]);
});
