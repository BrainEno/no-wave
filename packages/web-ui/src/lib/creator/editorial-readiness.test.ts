import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  analyzeTextComposition,
  countCjkCharacters,
  countLatinWords,
  estimateReadingMinutes,
  evaluateEditorialReadiness,
  type AuthoringWorkSnapshot,
} from "./editorial-readiness.ts";

function buildStrongWork(
  overrides: Partial<AuthoringWorkSnapshot> = {},
): AuthoringWorkSnapshot {
  return {
    id: "work-01",
    slug: "winter-harbor-notes",
    title: "冬港札记：潮汐与灯塔",
    description:
      "一篇关于冬季海港、记忆回声与慢速书写的文学随笔，记录三个寒夜的观察。",
    locale: "zh-CN",
    status: "published",
    workType: "other",
    contentBlocks: [
      { id: "h1", type: "heading", level: 2, text: "一、海雾降临之前" },
      {
        id: "p1",
        type: "paragraph",
        text: "冬天的港口总在下午四点半失去最后一缕斜阳。渔船归航后，木质栈桥只剩下潮水拍打桩基的回响。人们沿着防波堤缓缓行走，衣领竖起，像是在守护某种不再轻易向他人言说的旧日契约。灯塔的白色光束每隔六秒掠过灰蓝色的海面，将浪花切分成短暂而清晰的碎片。",
      },
      { id: "h2", type: "heading", level: 3, text: "岸边的旧书亭" },
      {
        id: "p2",
        type: "paragraph",
        text: "转角处的书亭还亮着一盏偏黄的钨丝灯。亭主把发潮的诗集摆在最靠里的木架上，外层则是航海年鉴与地方志。每次经过这里，我都会停留片刻，翻看几页前人留下的铅笔批注，仿佛在和时间深处的陌生读者交换暗号。",
      },
      {
        id: "img1",
        type: "image",
        src: "/media/harbor.jpg",
        alt: "黄昏时分的冬季海港与白色灯塔",
      },
    ],
    ...overrides,
  };
}

describe("editorial-readiness", () => {
  it("counts CJK characters (Han, Hiragana, Katakana, Hangul), Latin words, and dual-script reading time accurately", () => {
    assert.equal(countCjkCharacters("无浪潮 No Wave 2026"), 3);
    assert.equal(countCjkCharacters("ひらがなカタカナ한글"), 10);
    assert.equal(countLatinWords("无浪潮 No Wave 2026"), 3);
    assert.equal(estimateReadingMinutes(0, 0), 0);
    assert.equal(estimateReadingMinutes(60, 0), 1);
    assert.equal(estimateReadingMinutes(640, 210), 3);
  });

  it("scores a well-structured literary work as ready", () => {
    const report = evaluateEditorialReadiness(buildStrongWork());
    assert.equal(report.grade, "ready");
    assert.equal(report.score, 100);
    assert.equal(report.failCount, 0);
    assert.equal(report.warnCount, 0);
    assert.equal(report.passedCount, 10);
    assert.equal(report.metrics.paragraphCount, 2);
    assert.equal(report.metrics.headingCount, 2);
    assert.equal(report.metrics.imageCount, 1);
    assert.ok(report.metrics.cjkRatio > 90);
  });

  it("flags missing title, empty body, and missing slug as failures", () => {
    const emptyDraft = buildStrongWork({
      title: "",
      slug: "",
      description: "",
      status: "draft",
      contentBlocks: [{ id: "p0", type: "paragraph", text: "   " }],
    });
    const report = evaluateEditorialReadiness(emptyDraft);
    assert.equal(report.grade, "draft");
    assert.ok(report.failCount >= 3);
    assert.equal(report.checks.find((c) => c.id === "title")?.severity, "fail");
    assert.equal(report.checks.find((c) => c.id === "slug")?.severity, "fail");
    assert.equal(
      report.checks.find((c) => c.id === "substance")?.severity,
      "fail",
    );
    assert.equal(
      report.checks.find((c) => c.id === "empty-blocks")?.severity,
      "warn",
    );
  });

  it("detects skipped heading levels, missing image alt text, and duplicate long paragraphs", () => {
    const repeated =
      "这是一段被意外复制粘贴了两次的较长叙述段落，用于测试发稿前体检能否准确识别重复文本。";
    const flawed = buildStrongWork({
      contentBlocks: [
        { id: "h1", type: "heading", level: 2, text: "章节一" },
        { id: "h2", type: "heading", level: 4, text: "跳级小节" },
        { id: "p1", type: "paragraph", text: repeated },
        { id: "p2", type: "paragraph", text: repeated },
        { id: "img1", type: "image", src: "/media/missing-alt.jpg", alt: "" },
      ],
    });
    const report = evaluateEditorialReadiness(flawed);
    assert.equal(
      report.checks.find((c) => c.id === "heading-hierarchy")?.severity,
      "warn",
    );
    assert.equal(
      report.checks.find((c) => c.id === "image-alt")?.severity,
      "warn",
    );
    assert.equal(
      report.checks.find((c) => c.id === "duplicate-paragraphs")?.severity,
      "warn",
    );
  });

  it("respects poetry work type with lower substance threshold and relaxed sentence cadence", () => {
    const poem = buildStrongWork({
      workType: "poetry",
      title: "夜行短章",
      slug: "night-walk-poem",
      description: "一首关于冬夜步行与街灯倒影的现代短诗，共六行。",
      contentBlocks: [
        {
          id: "p1",
          type: "paragraph",
          text: "街灯把影子折成两半\n风穿过空旷的月台\n我们在霜降之前告别\n把旧信留在最后一班车上",
        },
      ],
    });
    const report = evaluateEditorialReadiness(poem);
    assert.equal(
      report.checks.find((c) => c.id === "substance")?.severity,
      "pass",
    );
    assert.equal(
      report.checks.find((c) => c.id === "sentence-cadence")?.earned,
      8,
    );
  });

  it("warns on overly long single paragraphs and overly long sentences in prose", () => {
    const longSentence =
      "风吹过空旷的广场与石阶并且带走了昨日尚未说完的漫长句子".repeat(24) +
      "。";
    const report = evaluateEditorialReadiness(
      buildStrongWork({
        contentBlocks: [{ id: "p1", type: "paragraph", text: longSentence }],
      }),
    );
    assert.equal(
      report.checks.find((c) => c.id === "paragraph-rhythm")?.severity,
      "warn",
    );
    assert.equal(
      report.checks.find((c) => c.id === "sentence-cadence")?.severity,
      "warn",
    );
  });

  it("analyzes quotes, lists, and code blocks cleanly", () => {
    const metrics = analyzeTextComposition([
      {
        id: "q1",
        type: "quote",
        text: "写作是把沉默翻译成可见的秩序。",
        attribution: "笔记",
      },
      {
        id: "l1",
        type: "list",
        ordered: false,
        items: ["第一条观察", "第二条观察"],
      },
      { id: "c1", type: "code", language: "ts", code: "const rhythm = 42;" },
      { id: "l2", type: "list", ordered: false, items: ["   "] },
    ]);
    assert.equal(metrics.quoteCount, 1);
    assert.equal(metrics.listBlockCount, 1);
    assert.equal(metrics.codeBlockCount, 1);
    assert.equal(metrics.emptyBlockCount, 1);
  });
});
