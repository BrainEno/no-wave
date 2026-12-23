import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyRecoveryRelation,
  compareRecoveryToServer,
  diffParagraphs,
  normalizeTagList,
  splitNormalizedParagraphs,
  type ComparableDraftFields,
} from "./writing-recovery-diff.ts";

const BASE_SERVER: ComparableDraftFields = {
  title: "潮汐笔记",
  excerpt: "冬日海岸线观察",
  markdown: "第一段：清晨退潮。\n\n第二段：礁石上的盐霜。\n\n第三段：远处的灯塔。",
  tags: ["随笔", "海岸"],
  locale: "zh-CN",
  revision: 4,
};

test("splitNormalizedParagraphs and normalizeTagList canonicalize input cleanly", () => {
  assert.deepEqual(
    splitNormalizedParagraphs("  甲\r\n\r\n乙\n\n\n丙  "),
    ["甲", "乙", "丙"],
  );
  assert.deepEqual(splitNormalizedParagraphs("   "), []);
  assert.deepEqual(normalizeTagList([" 海岸 ", "随笔", "海岸", ""]), [
    "海岸",
    "随笔",
  ]);
});

test("compareRecoveryToServer reports equivalent when fields and paragraphs match", () => {
  const local: ComparableDraftFields = {
    ...BASE_SERVER,
    tags: ["海岸", "随笔"],
  };

  const report = compareRecoveryToServer(local, BASE_SERVER);
  assert.equal(report.relation, "equivalent");
  assert.equal(report.hasAnyDifference, false);
  assert.equal(report.changedFieldCount, 0);
  assert.equal(report.stats.unchangedParagraphs, 3);
  assert.equal(report.stats.modifiedParagraphs, 0);
});

test("compareRecoveryToServer detects local_ahead edits, coalesces modified paragraphs, and tracks stats", () => {
  const local: ComparableDraftFields = {
    ...BASE_SERVER,
    title: "潮汐笔记（修订稿）",
    markdown:
      "第一段：清晨退潮。\n\n第二段：礁石上的薄冰与盐霜。\n\n第三段：远处的灯塔。\n\n第四段：傍晚返航。",
    revision: 4,
  };

  const report = compareRecoveryToServer(local, BASE_SERVER);
  assert.equal(report.relation, "local_ahead");
  assert.equal(report.hasAnyDifference, true);
  assert.equal(report.changedFieldCount, 1);
  assert.equal(report.stats.unchangedParagraphs, 2);
  assert.equal(report.stats.modifiedParagraphs, 1);
  assert.equal(report.stats.addedParagraphs, 1);
  assert.equal(report.stats.removedParagraphs, 0);
});

test("compareRecoveryToServer classifies diverged when server revision advanced past local base", () => {
  const local: ComparableDraftFields = {
    ...BASE_SERVER,
    markdown: "第一段：本地改写。",
    revision: 3,
  };

  const report = compareRecoveryToServer(local, BASE_SERVER);
  assert.equal(report.relation, "diverged");
  assert.equal(
    classifyRecoveryRelation({
      localBaseRevision: 5,
      serverRevision: 4,
      hasContentDifference: true,
    }),
    "server_ahead",
  );
});

test("diffParagraphs enforces maxHunks budget and sets truncated flag", () => {
  const server = Array.from({ length: 12 }, (_, i) => `段落 ${i}`);
  const local = Array.from({ length: 12 }, (_, i) => `本地段落 ${i}`);

  const result = diffParagraphs(server, local, 5);
  assert.equal(result.hunks.length, 5);
  assert.equal(result.truncated, true);
});

test("compareRecoveryToServer handles unlinked local draft without server snapshot", () => {
  const report = compareRecoveryToServer(BASE_SERVER, null);
  assert.equal(report.relation, "unlinked_local_draft");
  assert.equal(report.stats.addedParagraphs, 3);
  assert.equal(report.stats.serverCharCount, 0);
});
