import assert from "node:assert/strict";
import test from "node:test";
import {
  diffInlineText,
  diffManuscripts,
  exportRedlineMarkdown,
  myersDiffSequence,
  tokenizeLiteraryText,
} from "./manuscript-diff.ts";

test("tokenizeLiteraryText splits CJK per character, Latin per word, and preserves surrogate pairs", () => {
  const tokens = tokenizeLiteraryText("无浪潮 No Wave 2026，𠀀！");
  assert.deepEqual(tokens, [
    "无",
    "浪",
    "潮",
    " ",
    "No",
    " ",
    "Wave",
    " ",
    "2026",
    "，",
    "𠀀",
    "！",
  ]);
});

test("myersDiffSequence computes minimal edit script for empty, identical, and mutated sequences", () => {
  assert.deepEqual(myersDiffSequence([], []), []);
  assert.deepEqual(myersDiffSequence(["a", "b"], ["a", "b"]), [
    { kind: "equal", value: "a" },
    { kind: "equal", value: "b" },
  ]);
  const ops = myersDiffSequence(["A", "B", "C"], ["A", "X", "C", "D"]);
  assert.deepEqual(ops, [
    { kind: "equal", value: "A" },
    { kind: "delete", value: "B" },
    { kind: "insert", value: "X" },
    { kind: "equal", value: "C" },
    { kind: "insert", value: "D" },
  ]);
});

test("diffInlineText highlights CJK and English edits with accurate similarity", () => {
  const same = diffInlineText("夜雨打湿了窗台。", "夜雨打湿了窗台。");
  assert.equal(same.similarity, 1);
  assert.equal(same.spans.length, 1);

  const edited = diffInlineText("夜雨打湿了旧窗台。", "秋雨打湿了木窗台。");
  assert.ok(edited.similarity > 0.5 && edited.similarity < 1);
  assert.ok(edited.spans.some((s) => s.kind === "delete" && s.text === "夜"));
  assert.ok(edited.spans.some((s) => s.kind === "insert" && s.text === "秋"));
});

test("diffManuscripts pairs modified blocks, detects moved paragraphs, and exports Markdown redline", () => {
  const base = [
    "第一段保持不变。",
    "第二段将在后面被整体移动。",
    "第三段作为中间锚点保持不变。",
    "第四段讲述旧城区的冬日灯光与潮湿石阶。",
    "第五段会被完全删除，不再出现于新版。",
  ].join("\n\n");

  const revised = [
    "第一段保持不变。",
    "第三段作为中间锚点保持不变。",
    "第四段讲述旧城区的冬日雾气与潮湿石阶。",
    "第二段将在后面被整体移动。",
    "第六段是全新的结尾段落，独立成章。",
  ].join("\n\n");

  const summary = diffManuscripts(base, revised);
  assert.equal(summary.unchangedBlocks, 2);
  assert.equal(summary.modifiedBlocks, 1);
  assert.equal(summary.movedBlocks, 1);
  assert.equal(summary.insertedBlocks, 1);
  assert.equal(summary.deletedBlocks, 1);

  const md = exportRedlineMarkdown(summary, "冬日手稿");
  assert.ok(md.includes("# Editorial Redline: 冬日手稿"));
  assert.ok(md.includes("[MOVED"));
  assert.ok(md.includes("[MODIFIED"));
  assert.ok(md.includes("~~灯光~~"));
  assert.ok(md.includes("**雾气**"));
});
