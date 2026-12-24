import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CREATOR_STUDIO_COPY } from "./creator-studio-copy.ts";
import { getSyndicationCopy } from "../syndication/syndication-copy.ts";

describe("creator-studio-copy and syndication-copy", () => {
  it("provides non-empty localized copy and follows Chinese doubled ellipsis rule", () => {
    assert.ok(CREATOR_STUDIO_COPY.pageTitle.includes("无浪潮"));
    assert.ok(CREATOR_STUDIO_COPY.loading.includes("……"));
    assert.equal(CREATOR_STUDIO_COPY.parity.missingCount(2), "缺 2 个版本");
    assert.equal(
      CREATOR_STUDIO_COPY.preflight.passedCount(8, 10),
      "通过 8 / 10 项",
    );
    assert.equal(CREATOR_STUDIO_COPY.series.chaptersCount(4), "共 4 篇");
    assert.equal(CREATOR_STUDIO_COPY.series.totalReading(18), "整辑约 18 分钟");
    assert.equal(
      CREATOR_STUDIO_COPY.series.publishedRatio(2, 4),
      "已发表 2 / 4",
    );
    assert.ok(
      CREATOR_STUDIO_COPY.syndication
        .exportedReportNotice("CSV")
        .includes("CSV"),
    );

    const zh = getSyndicationCopy("zh-CN");
    const en = getSyndicationCopy("en");
    assert.equal(zh.heading, "订阅这位作者");
    assert.equal(en.heading, "Subscribe to this author");
    assert.notEqual(zh.atomLabel, en.atomLabel);
  });
});
