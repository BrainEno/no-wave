import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeLiveCraftDiagnostics } from "./live-craft-diagnostics.ts";

describe("editorial/live-craft-diagnostics", () => {
  it("handles empty manuscripts cleanly with 100 baseline scores", () => {
    const report = analyzeLiveCraftDiagnostics("");
    assert.equal(report.paragraphCount, 0);
    assert.equal(report.totalFillerCount, 0);
    assert.equal(report.scores.overall, 100);
    assert.equal(report.suggestions.length, 0);
  });

  it("detects filler-word hotspots in both Chinese and English prose", () => {
    const prose = [
      "其实我们其实一直都在寻找某种程度上真正属于自己的声音，其实这并不容易。",
      "Actually, it is basically very simple, and really actually quite clear.",
    ].join("\n");
    const report = analyzeLiveCraftDiagnostics(prose);
    const qishi = report.fillerHotspots.find((h) => h.term === "其实");
    const actually = report.fillerHotspots.find((h) => h.term === "actually");
    assert.equal(qishi?.count, 3);
    assert.equal(actually?.count, 2);
    assert.ok(report.suggestions.some((s) => s.kind === "filler-overuse"));
  });

  it("flags dense wall-of-text paragraphs in prose but skips them in poetry", () => {
    const dense =
      "夜色沿着河岸缓慢铺开，灯光在潮湿的石板路上碎成细小的光斑。".repeat(12);
    const proseReport = analyzeLiveCraftDiagnostics(dense, { isPoetry: false });
    assert.equal(proseReport.denseParagraphs.length, 1);
    assert.ok(
      proseReport.suggestions.some((s) => s.kind === "dense-paragraph"),
    );

    const poetryReport = analyzeLiveCraftDiagnostics(dense, { isPoetry: true });
    assert.equal(poetryReport.denseParagraphs.length, 0);
  });

  it("classifies sentence rhythm buckets and reports typography polish opportunities", () => {
    const text = [
      "雨停了。",
      "我在NoWave窗前坐了一会儿,看着街角的书店亮起暖黄色的灯。",
      "这条穿过旧城区的长街在深秋的黄昏里总显得格外漫长，从东头的邮局一路走到西头的渡口，沿途每一扇紧闭的木门背后似乎都藏着一段早已被人遗忘却仍在微弱呼吸的往事。",
    ].join("\n");
    const report = analyzeLiveCraftDiagnostics(text);
    const shortBucket = report.rhythmBuckets.find((b) => b.id === "short");
    const marathonBucket = report.rhythmBuckets.find(
      (b) => b.id === "marathon",
    );
    assert.ok((shortBucket?.count ?? 0) >= 1);
    assert.ok((marathonBucket?.count ?? 0) >= 1);
    assert.ok(report.typographyIssueCount > 0);
    assert.ok(report.suggestions.some((s) => s.kind === "typography-polish"));
    assert.ok(report.suggestions.some((s) => s.kind === "marathon-sentences"));
  });
});
