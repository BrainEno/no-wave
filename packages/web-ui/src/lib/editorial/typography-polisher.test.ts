import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  polishLiteraryTypography,
  polishWithSelectedRules,
  segmentProtectedSpans,
  type TypographyRuleId,
} from "./typography-polisher.ts";

describe("editorial/typography-polisher", () => {
  it("protects URLs, emails, inline code, ISO dates, and version numbers", () => {
    const sample =
      "请访问 https://nowave.press/v2.0?a=1,2 或联系 editor@nowave.press，参考 `const x = 1,2;` 于 2026-12-29 发布 v3.14.1。";
    const { protectedCount } = segmentProtectedSpans(sample);
    assert.equal(protectedCount, 5);

    const report = polishLiteraryTypography(sample);
    assert.ok(report.polishedText.includes("https://nowave.press/v2.0?a=1,2"));
    assert.ok(report.polishedText.includes("editor@nowave.press"));
    assert.ok(report.polishedText.includes("`const x = 1,2;`"));
    assert.ok(report.polishedText.includes("2026-12-29"));
    assert.ok(report.polishedText.includes("v3.14.1"));
  });

  it("applies Pangu spacing, CJK punctuation, ellipsis, em-dash, and smart quotes", () => {
    const raw = '在NoWave写作第3章,她说:"这是沉默...还是告别--没有人回答!"';
    const report = polishLiteraryTypography(raw, { quoteStyle: "curly" });
    assert.equal(
      report.polishedText,
      "在 NoWave 写作第 3 章，她说：“这是沉默……还是告别——没有人回答！”",
    );
    assert.ok(report.totalChanges >= 6);
    assert.ok(report.ruleCounts.panguSpacing > 0);
    assert.ok(report.ruleCounts.cjkPunctuation > 0);
    assert.ok(report.ruleCounts.cjkEllipsis === 1);
    assert.ok(report.ruleCounts.cjkEmDash === 1);
    assert.ok(report.ruleCounts.smartQuotes === 1);
  });

  it("supports corner quote style (「」) when requested", () => {
    const report = polishLiteraryTypography('她轻声说:"晚安"', {
      quoteStyle: "corner",
    });
    assert.equal(report.polishedText, "她轻声说：「晚安」");
  });

  it("converts full-width alphanumerics and collapses stray spaces around CJK punctuation", () => {
    const report = polishLiteraryTypography(
      "第 ２０２６ 年 ，我们在  海边  。   ",
    );
    assert.equal(report.polishedText, "第 2026 年，我们在 海边。");
    assert.ok(report.ruleCounts.fullwidthAlnum === 1);
    assert.ok(report.ruleCounts.collapseSpaces >= 2);
    assert.ok(report.ruleCounts.trimParagraphEdges === 1);
  });

  it("preserves leading indentation in poetry mode", () => {
    const poem = "    风吹过旧窗台   \n        没有回头";
    const poetryReport = polishLiteraryTypography(poem, {
      preserveLeadingIndent: true,
    });
    assert.equal(
      poetryReport.polishedText,
      "    风吹过旧窗台\n        没有回头",
    );

    const proseReport = polishLiteraryTypography(poem, {
      preserveLeadingIndent: false,
    });
    assert.equal(proseReport.polishedText, "风吹过旧窗台\n没有回头");
  });

  it("applies only selected rule subset deterministically", () => {
    const raw = '写于NoWave,她说:"你好..."';
    const onlyEllipsis = new Set<TypographyRuleId>(["cjkEllipsis"]);
    const report = polishWithSelectedRules(raw, onlyEllipsis);
    assert.equal(report.polishedText, '写于NoWave,她说:"你好……"');
    assert.equal(report.totalChanges, 1);
  });
});
