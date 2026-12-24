import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readerStudioCopy } from "./reader-studio-copy.ts";

describe("reader-studio-copy", () => {
  it("provides complete bilingual copy without single Chinese ellipsis characters", () => {
    const zh = readerStudioCopy("zh-CN");
    const en = readerStudioCopy("en");

    assert.ok(zh.typography.toggleLabel.length > 0);
    assert.ok(en.typography.toggleLabel.length > 0);
    assert.equal(zh.typography.remaining(4), "预计剩余 4 分钟");
    assert.equal(en.typography.remaining(4), "4 min left");
    assert.equal(zh.insights.trackedCount(2, 5), "已记录进度 2 / 5 篇");
    assert.equal(en.insights.trackedCount(2, 5), "2 of 5 works tracked");
    assert.equal(zh.insights.progressValue(65), "已读 65%");
    assert.equal(en.insights.progressValue(65), "65% read");
    assert.equal(zh.insights.filteredScopeNote(3, 10), "当前导出包含筛选后的 3 篇（书架共 10 篇）。");
    assert.equal(en.insights.filteredScopeNote(3, 10), "Export includes 3 filtered works (10 total on shelf).");

    const serializedZh = JSON.stringify(zh);
    assert.equal(serializedZh.includes("……"), true);
    assert.equal(/(?<!…)…(?!…)/u.test(serializedZh), false);
  });
});
