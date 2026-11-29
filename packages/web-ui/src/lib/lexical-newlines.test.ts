import assert from "node:assert/strict";
import test from "node:test";

import { paragraphOnlyEditorState, softBreaksAsNewlines } from "./lexical-newlines.ts";
import type { LexicalEditorStateJson } from "./lexical-article-state.ts";

/**
 * What a newline means in each editor.
 *
 * The API's rich-text contract accepts paragraph blocks and refuses an inline
 * line break, so a document that holds one is refused with HTTP 400. Both
 * editors used to send one: the comment composer because Lexical's
 * plain-text editor answers Enter with a line break, and the article editor
 * because Shift+Enter is a line break there. A reader who pressed Enter got
 * an error they could do nothing about.
 *
 * These tests hold the two answers: a comment turns every newline into a
 * paragraph, and an article keeps a soft break as a newline inside the
 * block's text.
 */

type Node = Record<string, unknown>;

function text(value: string, format = 0): Node {
  return { detail: 0, format, mode: "normal", style: "", text: value, type: "text", version: 1 };
}

function paragraph(...children: Node[]): Node {
  return { children, direction: null, format: "", indent: 0, type: "paragraph", version: 1 };
}

function lineBreak(): Node {
  return { type: "linebreak", version: 1 };
}

function tab(): Node {
  return { type: "tab", version: 1 };
}

function document(...children: Node[]): LexicalEditorStateJson {
  return { root: { children, direction: null, format: "", indent: 0, type: "root", version: 1 } };
}

/** The text of a document, one entry per block. */
function texts(state: LexicalEditorStateJson): string[] {
  return state.root.children.map((block) => {
    const children = Array.isArray(block.children) ? block.children : [];
    return children
      .map((child) => (child as Node).type === "text" ? String((child as Node).text) : "")
      .join("");
  });
}

test("a comment's line break becomes a paragraph break", () => {
  const normalized = paragraphOnlyEditorState(document(paragraph(text("第一段"), lineBreak(), text("第二段"))));
  assert.equal(normalized.root.children.length, 2, "one paragraph per line");
  assert.deepEqual(texts(normalized), ["第一段", "第二段"]);
  assert.ok(
    normalized.root.children.every((block) => block.type === "paragraph"),
    "a comment is paragraphs and nothing else",
  );
});

test("a newline inside a text node is a paragraph break too", () => {
  // A paste, a drop and an input method can all spell a newline as a
  // character in the text rather than as a node.
  const normalized = paragraphOnlyEditorState(document(paragraph(text("第一段\n第二段"))));
  assert.deepEqual(texts(normalized), ["第一段", "第二段"]);
});

test("a comment keeps the marks and links on both sides of a break", () => {
  const link: Node = {
    children: [text("链接")],
    direction: null,
    format: "",
    indent: 0,
    rel: null,
    target: null,
    title: null,
    type: "link",
    url: "https://example.test/",
    version: 1,
  };
  const normalized = paragraphOnlyEditorState(document(paragraph(text("粗体", 1), lineBreak(), link)));
  assert.equal(normalized.root.children.length, 2);
  const first = normalized.root.children[0] as Node;
  const second = normalized.root.children[1] as Node;
  assert.equal((first.children as Node[])[0]!.format, 1, "the mark stays on its own text");
  assert.equal((second.children as Node[])[0]!.type, "link", "the link stays a link");
});

test("a tab in a comment is data, not a block of its own", () => {
  const normalized = paragraphOnlyEditorState(document(paragraph(text("左"), tab(), text("右"))));
  assert.equal(normalized.root.children.length, 1, "a tab does not break the paragraph");
  assert.deepEqual(texts(normalized), ["左\t右"]);
});

test("a comment document without a newline is handed back untouched", () => {
  const original = document(paragraph(text("一段话")));
  assert.equal(paragraphOnlyEditorState(original), original, "nothing to change, nothing to copy");
});

test("a block the comment profile does not have is left for the API to refuse", () => {
  const heading: Node = { children: [text("标题")], direction: null, format: "", indent: 0, tag: "h2", type: "heading", version: 1 };
  const original = document(heading);
  assert.equal(paragraphOnlyEditorState(original), original, "the composer must not rewrite what it does not own");
});

test("an article keeps a soft break as a newline inside the block's text", () => {
  const normalized = softBreaksAsNewlines(document(paragraph(text("第一段"), lineBreak(), text("第二段"))));
  assert.equal(normalized.root.children.length, 1, "a soft break does not split the block");
  assert.deepEqual(texts(normalized), ["第一段\n第二段"]);
});

test("an article's soft break stays inside the heading it was typed in", () => {
  const heading: Node = { children: [text("标题"), lineBreak(), text("续行")], direction: null, format: "", indent: 0, tag: "h2", type: "heading", version: 1 };
  const normalized = softBreaksAsNewlines(document(heading));
  assert.equal(normalized.root.children.length, 1, "the heading is still one heading");
  assert.equal(normalized.root.children[0].type, "heading");
  assert.deepEqual(texts(normalized), ["标题\n续行"]);
});

test("a soft break after a link gets a run of its own", () => {
  const link: Node = {
    children: [text("链接")],
    direction: null,
    format: "",
    indent: 0,
    rel: null,
    target: null,
    title: null,
    type: "link",
    url: "https://example.test/",
    version: 1,
  };
  const normalized = softBreaksAsNewlines(document(paragraph(link, lineBreak(), text("之后"))));
  const children = normalized.root.children[0].children as Node[];
  assert.equal(children[0].type, "link", "the link is untouched");
  assert.equal(children[1].text, "\n", "the break is a newline of its own");
  assert.equal(children[2].text, "之后");
});

test("an article document without a soft break is handed back untouched", () => {
  const original = document(paragraph(text("一段话")));
  assert.equal(softBreaksAsNewlines(original), original, "nothing to change, nothing to copy");
});
