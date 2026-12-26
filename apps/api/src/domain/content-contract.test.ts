import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateArticleBlocks } from "./article.ts";
import {
  articleDocumentToLexicalEditorState,
  lexicalEditorStateToArticleDocument,
  preserveStableBlockIds,
} from "./lexical-document-adapter.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const schemaPath = path.join(repoRoot, "docs/api/content-contract.v1.schema.json");
const fixturesPath = path.join(repoRoot, "docs/api/content-contract.v1.fixtures.json");

type ValidFixture = {
  name: string;
  contentBlocksVersion: number;
  lexicalRoundTrip: boolean;
  mobileMarkdownEditable: boolean;
  contentBlocks: Record<string, unknown>[];
};

type InvalidFixture = {
  name: string;
  contentBlocksVersion: number;
  contentBlocks: unknown;
};

type FixtureCorpus = {
  contractVersion: number;
  valid: ValidFixture[];
  invalid: InvalidFixture[];
};

const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as Record<string, unknown>;
const fixtures = JSON.parse(readFileSync(fixturesPath, "utf8")) as FixtureCorpus;

test("content-contract.v1.schema.json is valid JSON Schema defining all 6 block types and 5 inline marks", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(fixtures.contractVersion, 1);
  const defs = schema.$defs as Record<string, Record<string, unknown>>;
  assert.deepEqual(defs.inlineMark.enum, ["bold", "italic", "underline", "strikethrough", "code"]);
  const articleBlockOneOf = defs.articleBlock.oneOf as Array<{ $ref: string }>;
  assert.deepEqual(
    articleBlockOneOf.map((entry) => entry.$ref),
    [
      "#/$defs/paragraphBlock",
      "#/$defs/headingBlock",
      "#/$defs/quoteBlock",
      "#/$defs/listBlock",
      "#/$defs/imageBlock",
      "#/$defs/codeBlock",
    ],
  );
});

test("all valid Content Contract v1 golden fixtures pass domain validation and declared Lexical round-trip", () => {
  assert.ok(fixtures.valid.length >= 4);
  for (const fixture of fixtures.valid) {
    const validated = validateArticleBlocks(fixture.contentBlocks, fixture.contentBlocksVersion);
    assert.deepEqual(validated, fixture.contentBlocks, `fixture ${fixture.name} should validate cleanly`);

    if (fixture.lexicalRoundTrip) {
      const lexical = articleDocumentToLexicalEditorState(fixture.contentBlocks, {
        contentBlocksVersion: fixture.contentBlocksVersion,
      });
      const roundTripped = lexicalEditorStateToArticleDocument(lexical, {
        previousBlocks: fixture.contentBlocks,
      });
      assert.deepEqual(
        roundTripped.contentBlocks,
        fixture.contentBlocks,
        `fixture ${fixture.name} should round-trip losslessly through Lexical`,
      );
    } else {
      assert.throws(
        () =>
          articleDocumentToLexicalEditorState(fixture.contentBlocks, {
            contentBlocksVersion: fixture.contentBlocksVersion,
          }),
        { code: "BAD_USER_INPUT" },
        `fixture ${fixture.name} is declared non-round-trippable in Lexical and must fail closed`,
      );
    }
  }
});

test("all invalid Content Contract v1 golden fixtures fail domain validation closed", () => {
  assert.ok(fixtures.invalid.length >= 10);
  for (const fixture of fixtures.invalid) {
    assert.throws(
      () => validateArticleBlocks(fixture.contentBlocks, fixture.contentBlocksVersion),
      { code: "BAD_USER_INPUT" },
      `invalid fixture ${fixture.name} must be rejected`,
    );
  }
});

test("preserveStableBlockIds preserves explicit client IDs, reconciles unchanged blocks, and avoids collisions", () => {
  const previousBlocks = [
    { id: "blk-1", type: "paragraph", text: "第一段原文。" },
    { id: "blk-2", type: "paragraph", text: "第二段未改。" },
    { id: "blk-3", type: "quote", text: "引用句子。" },
  ];

  // Case 1: legacy mobile client sends fresh UUIDs for every block; unchanged
  // blocks keep their stored IDs while edited/new blocks keep their fresh IDs.
  const fromFreshUuids = preserveStableBlockIds(
    [
      { id: "uuid-new-1", type: "paragraph", text: "第一段改写后。" },
      { id: "uuid-new-2", type: "paragraph", text: "第二段未改。" },
      { id: "uuid-new-3", type: "quote", text: "引用句子。" },
      { id: "uuid-new-4", type: "paragraph", text: "新增第四段。" },
    ],
    previousBlocks,
  ) as Array<{ id: string }>;

  assert.deepEqual(
    fromFreshUuids.map((block) => block.id),
    ["uuid-new-1", "blk-2", "blk-3", "uuid-new-4"],
  );

  // Case 2: updated client explicitly preserves blk-1 even after editing its text.
  const withClientPreservedId = preserveStableBlockIds(
    [
      { id: "blk-1", type: "paragraph", text: "第一段小修后。" },
      { id: "uuid-new-2", type: "paragraph", text: "第二段未改。" },
    ],
    previousBlocks,
  ) as Array<{ id: string }>;

  assert.deepEqual(
    withClientPreservedId.map((block) => block.id),
    ["blk-1", "blk-2"],
  );
});
