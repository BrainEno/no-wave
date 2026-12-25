import assert from "node:assert/strict";
import test from "node:test";
import {
  applyStyleAutoFixes,
  lintLiteraryManuscript,
} from "./literary-style-linter.ts";
import { getEditorialWorkbenchCopy } from "./editorial-copy.ts";

test("lintLiteraryManuscript detects Chinese typography, spacing, quotes, invisible chars, and unsafe links", () => {
  const sample = [
    "# 一级标题",
    "### 跳级三级标题",
    '他在2026年写下"慢速阅读",又停顿了一下...\u200B   ',
    "![](cover.png) [点击](javascript:alert(1))",
  ].join("\n");

  const report = lintLiteraryManuscript(sample, {
    locale: "zh-CN",
    preset: "nowave-literary",
  });
  const rules = new Set(report.diagnostics.map((d) => d.ruleId));
  assert.ok(rules.has("HEADING_LEVEL_SKIP"));
  assert.ok(rules.has("CJK_HALFWIDTH_PUNCT"));
  assert.ok(rules.has("CJK_ELLIPSIS"));
  assert.ok(rules.has("CJK_STRAIGHT_QUOTES"));
  assert.ok(rules.has("CJK_LATIN_SPACING"));
  assert.ok(rules.has("INVISIBLE_CHAR"));
  assert.ok(rules.has("TRAILING_WHITESPACE"));
  assert.ok(rules.has("MISSING_IMAGE_ALT"));
  assert.ok(rules.has("UNSAFE_LINK_SCHEME"));
  assert.ok(report.errorCount >= 1);
  assert.ok(report.autoFixableCount >= 5);

  const fixed = applyStyleAutoFixes(sample, report.diagnostics);
  assert.ok(fixed.appliedCount >= 5);
  assert.ok(fixed.text.includes("「慢速阅读」"));
  assert.ok(fixed.text.includes("……"));
  assert.ok(!fixed.text.includes("\u200B"));

  // Second pass should not re-introduce fixed issues
  const second = lintLiteraryManuscript(fixed.text, {
    locale: "zh-CN",
    preset: "nowave-literary",
  });
  assert.ok(second.autoFixableCount < report.autoFixableCount);
});

test("lintLiteraryManuscript detects English double spacing, passive voice in academic preset, and long sentences", () => {
  const longSentence = new Array(45).fill("word").join(" ") + ".";
  const sample = `The essay was written  by an anonymous critic. ${longSentence}`;

  const academic = lintLiteraryManuscript(sample, {
    locale: "en",
    preset: "academic-essay",
  });
  const rules = new Set(academic.diagnostics.map((d) => d.ruleId));
  assert.ok(rules.has("EN_DOUBLE_SPACE"));
  assert.ok(rules.has("EN_PASSIVE_VOICE"));
  assert.ok(rules.has("BREATHLESS_SENTENCE"));

  const poetry = lintLiteraryManuscript(sample, {
    locale: "en",
    preset: "poetry-verse",
  });
  const poetryRules = new Set(poetry.diagnostics.map((d) => d.ruleId));
  assert.equal(poetryRules.has("EN_PASSIVE_VOICE"), false);
  assert.equal(poetryRules.has("BREATHLESS_SENTENCE"), false);
});

test("editorial workbench English copy contains zero Han characters", () => {
  const en = getEditorialWorkbenchCopy("en");
  assert.equal(/[\u4e00-\u9fff]/.test(JSON.stringify(en)), false);
});
