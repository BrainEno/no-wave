import assert from "node:assert/strict";
import test from "node:test";
import {
  articleDocumentToLexicalEditorState,
  lexicalEditorStateToArticleDocument,
} from "./lexical-document-adapter.ts";

const lexicalText = (text, format = 0) => ({
  detail: 0, format, mode: "normal", style: "", text, type: "text", version: 1,
});
const lexicalElement = (type, children, extra = {}) => ({
  children, direction: null, format: "", indent: 0, type, version: 1, ...extra,
});

test("application v1 round-trips marks, links, headings, quotes, lists, code and stable block IDs", () => {
  const contentBlocks = [
    {
      id: "intro",
      type: "paragraph",
      text: "中文 bold link",
      inlines: [
        { text: "中文 " },
        { text: "bold", marks: ["bold"] },
        { text: " " },
        { text: "link", href: "https://example.test/essay", marks: ["italic", "underline"] },
      ],
    },
    { id: "heading", type: "heading", level: 2, text: "A heading" },
    { id: "quote", type: "quote", text: "Quoted words", inlines: [{ text: "Quoted ", marks: ["italic"] }, { text: "words" }] },
    {
      id: "list", type: "list", ordered: true, items: ["first item", "linked item"],
      itemInlines: [[{ text: "first item" }], [{ text: "linked ", href: "/articles/one" }, { text: "item", marks: ["bold"] }]],
    },
    { id: "code", type: "code", language: "typescript", code: "const answer = 42;\nconsole.log(answer);" },
  ];

  const lexical = articleDocumentToLexicalEditorState(contentBlocks, { contentBlocksVersion: 1 });
  assert.equal(lexical.root.type, "root");
  assert.equal(lexical.root.children[0].children[1].format, 1);
  const roundTrip = lexicalEditorStateToArticleDocument(lexical, { previousBlocks: contentBlocks });
  assert.equal(roundTrip.contentBlocksVersion, 1);
  assert.deepEqual(roundTrip.contentBlocks, contentBlocks);
});

test("Lexical EditorState imports standard text formatting and hyperlink nodes into v1 runs", () => {
  const state = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [
        lexicalText("A "),
        lexicalText("bold", 1),
        lexicalText(" and "),
        lexicalElement("link", [lexicalText("linked", 2)], { url: "https://example.test/path", rel: null, target: null, title: null }),
        lexicalText(".", 0),
      ]),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(JSON.stringify(state));
  assert.equal(document.contentBlocksVersion, 1);
  assert.equal(document.contentBlocks[0].text, "A bold and linked.");
  assert.deepEqual(document.contentBlocks[0].inlines, [
    { text: "A " },
    { text: "bold", marks: ["bold"] },
    { text: " and " },
    { text: "linked", marks: ["italic"], href: "https://example.test/path" },
    { text: "." },
  ]);
});

test("Lexical list types and code language/text survive conversion", () => {
  const state = {
    root: lexicalElement("root", [
      lexicalElement("list", [
        lexicalElement("listitem", [lexicalText("first")], { checked: null, value: 1 }),
        lexicalElement("listitem", [
          lexicalElement("link", [lexicalText("second")], { url: "/second", rel: null, target: null, title: null }),
        ], { checked: null, value: 2 }),
      ], { listType: "bullet", start: 1, tag: "ul" }),
      lexicalElement("code", [lexicalText("let value = 3;")], { language: "javascript", theme: "" }),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(state);
  assert.deepEqual(document.contentBlocks[0], {
    id: "lexical-block-1", type: "list", ordered: false, items: ["first", "second"],
    itemInlines: [[{ text: "first" }], [{ text: "second", href: "/second" }]],
  });
  assert.deepEqual(document.contentBlocks[1], {
    id: "lexical-block-2", type: "code", language: "javascript", code: "let value = 3;",
  });
});

test("unsupported custom nodes and data that the application contract cannot represent fail closed", () => {
  const imageDocument = [{ id: "image", type: "image", src: "/api/media/11111111-1111-4111-8111-111111111111", alt: "Cover", caption: "A safe caption" }];
  const imageState = articleDocumentToLexicalEditorState(imageDocument);
  assert.deepEqual(lexicalEditorStateToArticleDocument(imageState, { previousBlocks: imageDocument }).contentBlocks, imageDocument);
  assert.throws(() => lexicalEditorStateToArticleDocument({
    root: lexicalElement("root", [{ type: "image", version: 1, src: "javascript:alert(1)", alt: "unsafe" }]),
  }), { code: "BAD_USER_INPUT" });
  assert.throws(() => articleDocumentToLexicalEditorState([
    { id: "quote", type: "quote", text: "Attribution", attribution: "A writer" },
  ]), { code: "BAD_USER_INPUT" });

  const unsupportedNode = { root: lexicalElement("root", [lexicalElement("table", [])]) };
  assert.throws(() => lexicalEditorStateToArticleDocument(unsupportedNode), /unsupported block node type/);
  const unsafeLink = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [
        lexicalElement("link", [lexicalText("x")], { url: "javascript:alert(1)", rel: null, target: null, title: null }),
      ]),
    ]),
  };
  assert.throws(() => lexicalEditorStateToArticleDocument(unsafeLink), { code: "BAD_USER_INPUT" });
});

test("a newline inside a block's text is kept, and the line-break node is still refused", () => {
  // The article contract stores a block's text, and that text may hold a
  // newline: it is how a soft line break survives a save. The node Lexical
  // writes for a line break is a different thing, and the adapter still
  // refuses it — the editors translate before they send.
  const state = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [lexicalText("First line\nsecond line")]),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(state);
  assert.equal(document.contentBlocks[0].text, "First line\nsecond line");

  const lineBreakNode = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [
        lexicalText("First line"),
        { type: "linebreak", version: 1 },
        lexicalText("second line"),
      ]),
    ]),
  };
  assert.throws(() => lexicalEditorStateToArticleDocument(lineBreakNode), /unsupported inline node type "linebreak"/);
});

test("a link the editor's own link command creates is accepted, and any other link metadata still fails closed", () => {
  // Lexical stamps `rel="noreferrer"` on every link its link command creates.
  // The contract keeps the address and the marks, not the HTML attributes, so
  // this value is dropped rather than stored — and a link the author made
  // with the product's own toolbar can be saved at all.
  const editorLink = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [
        lexicalElement("link", [lexicalText("linked")], { url: "https://example.test/path", rel: "noreferrer" }),
      ]),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(editorLink);
  assert.deepEqual(document.contentBlocks, [{
    id: "lexical-block-1",
    type: "paragraph",
    text: "linked",
    inlines: [{ text: "linked", href: "https://example.test/path" }],
  }]);

  // Everything else still fails closed: it would change what the reader sees.
  for (const extra of [
    { rel: "dofollow" },
    { target: "_blank" },
    { title: "A title" },
  ]) {
    assert.throws(() => lexicalEditorStateToArticleDocument({
      root: lexicalElement("root", [
        lexicalElement("paragraph", [
          lexicalElement("link", [lexicalText("linked")], { url: "https://example.test/path", ...extra }),
        ]),
      ]),
    }), { code: "BAD_USER_INPUT" });
  }
});

test("adapter rejects unsupported formats, CSS styles, nested lists and malformed Lexical JSON", () => {
  const cases = [
    { root: lexicalElement("root", [lexicalElement("paragraph", [lexicalText("x", 32)])]) },
    { root: lexicalElement("root", [lexicalElement("paragraph", [{ ...lexicalText("x"), style: "color:red" }])]) },
    { root: lexicalElement("root", [lexicalElement("list", [
      lexicalElement("listitem", [lexicalElement("list", [lexicalElement("listitem", [lexicalText("nested")])], { listType: "bullet", tag: "ul", start: 1 })]),
    ], { listType: "bullet", tag: "ul", start: 1 })]) },
    { root: lexicalElement("root", [lexicalElement("heading", [lexicalText("x")], { tag: "h1" })]) },
    { root: lexicalElement("root", [lexicalElement("code", [lexicalText("bold code", 1)], { language: "text", theme: "" })]) },
    { root: lexicalElement("root", [lexicalElement("code", [lexicalElement("link", [lexicalText("linked code")], { url: "/unsafe-for-code", rel: null, target: null, title: null })], { language: "text", theme: "" })]) },
  ];
  for (const state of cases) assert.throws(() => lexicalEditorStateToArticleDocument(state), { code: "BAD_USER_INPUT" });
  assert.throws(() => lexicalEditorStateToArticleDocument("{not json"), { code: "BAD_USER_INPUT" });
  assert.throws(() => lexicalEditorStateToArticleDocument({ root: lexicalElement("root", []) }), { code: "BAD_USER_INPUT" });
});

test("adapter preserves unchanged IDs and assigns unique IDs to new or edited blocks", () => {
  const previousBlocks = [
    { id: "original-id", type: "paragraph", text: "Before" },
    { id: "kept-id", type: "paragraph", text: "Keep me" },
  ];
  const state = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [lexicalText("Changed")]),
      lexicalElement("paragraph", [lexicalText("Keep me")]),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(state, { previousBlocks, idFactory: (index) => "fresh-" + (index + 1) });
  assert.equal(document.contentBlocks[0].id, "fresh-1");
  assert.equal(document.contentBlocks[1].id, "kept-id");
  assert.equal(new Set(document.contentBlocks.map((block) => block.id)).size, 2);
});

test("element-level textFormat/textStyle emitted by Lexical >= 0.52 is accepted and ignored", () => {
  const state = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [lexicalText("正文")], { textFormat: 1, textStyle: "" }),
      lexicalElement("paragraph", [lexicalText("更多")], { textFormat: 2, textStyle: "color: red" }),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(state);
  assert.deepEqual(document.contentBlocks.map((block) => block.text), ["正文", "更多"]);
});

test("blank blocks are dropped so a trailing empty paragraph cannot fail a save", () => {
  const state = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [lexicalText("")]),
      lexicalElement("paragraph", [lexicalText("正文")]),
      lexicalElement("paragraph", [lexicalText("   ")]),
      lexicalElement("list", [
        lexicalElement("listitem", [lexicalText("")]),
        lexicalElement("listitem", [lexicalText("项目")]),
      ], { listType: "bullet", start: 1, tag: "ul" }),
      lexicalElement("code", [], { language: "text", theme: "" }),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(state);
  assert.deepEqual(document.contentBlocks.map((block) => block.type), ["paragraph", "list"]);
  assert.deepEqual(document.contentBlocks[1].items, ["项目"]);
});

test("a document without any text content is rejected as empty, not as unsupported", () => {
  assert.throws(
    () => lexicalEditorStateToArticleDocument({
      root: lexicalElement("root", [lexicalElement("paragraph", [lexicalText("")])]),
    }),
    /at least one block with text content/,
  );
});

test("edge whitespace typed in the editor is trimmed so a save cannot fail on it", () => {
  const state = {
    root: lexicalElement("root", [
      lexicalElement("paragraph", [lexicalText("  "), lexicalText("正文"), lexicalText("  ")]),
      lexicalElement("paragraph", [lexicalText("   ")]),
      lexicalElement("paragraph", [lexicalText("  粗体  ", 1)]),
      lexicalElement("list", [lexicalElement("listitem", [lexicalText("  项目  ")])], { listType: "bullet", start: 1, tag: "ul" }),
    ]),
  };
  const document = lexicalEditorStateToArticleDocument(state);
  assert.deepEqual(document.contentBlocks.map((block) => block.text ?? block.items), ["正文", "粗体", ["项目"]]);
  assert.deepEqual(document.contentBlocks[1].inlines, [{ text: "粗体", marks: ["bold"] }]);
});
