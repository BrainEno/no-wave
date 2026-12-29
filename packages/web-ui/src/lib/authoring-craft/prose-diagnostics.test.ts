import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  analyzeProseCraft,
  exportProseDiagnosticsMarkdown,
  splitProseParagraphs,
  splitProseSentences,
} from "./prose-diagnostics.ts";

describe("prose-diagnostics", () => {
  it("splits bilingual paragraphs and respects English abbreviations", () => {
    const md = [
      "# Chapter One",
      "",
      "Dr. Lin met Mr. Zhou at St. Jude's pier. They said nothing! Did rain fall?",
      "",
      "***",
      "",
      "林医生站在码头边。「船还没来。」他低头看表！",
    ].join("\n");

    const paragraphs = splitProseParagraphs(md);
    assert.equal(paragraphs.length, 3);
    assert.equal(paragraphs[0], "Chapter One");

    const enSentences = splitProseSentences(paragraphs[1]!);
    assert.equal(enSentences.length, 3);
    assert.ok(enSentences[0]!.startsWith("Dr. Lin"));

    const zhSentences = splitProseSentences(paragraphs[2]!);
    assert.equal(zhSentences.length, 3);
  });

  it("detects CJK translationese, modifier chains, and proximity lexical echoes", () => {
    const draft = [
      "在冬夜寒风凛冽的背景下，他对那封旧信进行了一次漫长的讨论，做出了一个艰难的决定。",
      "窗外的霓虹灯在潮湿的柏油路面上投下模糊的黯淡的冰冷的细碎的光斑。",
      "码头上的铁锚锈迹斑斑，雨水顺着铁锚滴进黑水里，远处的灯塔照着铁锚。",
    ].join("\n\n");

    const report = analyzeProseCraft(draft, { locale: "zh-CN", echoWindowWords: 45 });
    assert.ok(report.findings.some((f) => f.category === "translationese"));
    assert.ok(report.findings.some((f) => f.category === "de_chain"));
    assert.ok(report.echoes.some((e) => e.term === "铁锚"));
    assert.ok(report.overallScore < 100);

    const md = exportProseDiagnosticsMarkdown(report, "zh-CN");
    assert.ok(md.includes("文体节奏与文学修辞诊断报告"));
    assert.ok(md.includes("铁锚"));
  });

  it("detects English filter words, weak adverbs, passive voice, clichés, and respects adverb whitelist", () => {
    const draft = [
      "She saw the lantern swaying softly across the harbor. The door was opened quietly in the dead of night.",
      "Only early family members walked down the lonely alley.",
    ].join("\n\n");

    const report = analyzeProseCraft(draft, { locale: "en" });
    assert.ok(report.findings.some((f) => f.category === "filter_word" && f.matchedText === "saw"));
    assert.ok(report.findings.some((f) => f.category === "weak_adverb" && f.matchedText === "softly"));
    assert.ok(report.findings.some((f) => f.category === "passive_voice"));
    assert.ok(report.findings.some((f) => f.category === "cliche" && f.matchedText === "dead of night"));

    // Paragraph 2 has only whitelisted -ly words (Only, early, family, lonely, alley).
    const p2Adverbs = report.findings.filter(
      (f) => f.paragraphIndex === 1 && f.category === "weak_adverb",
    );
    assert.equal(p2Adverbs.length, 0);
  });

  it("detects cadence monotony, repeated sentence openers, and dense narration walls", () => {
    const monotonous = [
      "He walked slowly toward the iron gate tonight.",
      "He paused briefly beside the broken stone bench.",
      "He stared quietly across the empty grey plaza.",
      "He waited calmly beneath the flickering street lamp.",
    ].join(" ");

    const longWall = Array.from({ length: 42 }, (_, idx) => `Stone number ${idx} stayed silent under rain.`).join(" ");
    const report = analyzeProseCraft(`${monotonous}\n\n${longWall}`, {
      locale: "en",
      monotonyRunLength: 4,
      narrationWallWords: 150,
    });

    assert.ok(report.findings.some((f) => f.category === "cadence_monotony"));
    assert.ok(report.findings.some((f) => f.category === "opener_repeat"));
    assert.ok(report.findings.some((f) => f.category === "narration_wall"));
  });

  it("computes dialogue ratio and handles empty manuscripts cleanly", () => {
    const empty = analyzeProseCraft("", { locale: "zh-CN" });
    assert.equal(empty.totalWords, 0);
    assert.equal(empty.overallScore, 100);
    assert.equal(empty.findings.length, 0);

    const dialogueDraft = "「你什么时候走？」她问。「天亮之前。」他答。";
    const report = analyzeProseCraft(dialogueDraft, { locale: "zh-CN" });
    assert.ok(report.dialogueRatio >= 0.5);
  });

  it("honors ignoredTerms whitelist for proximity echo suppression", () => {
    const draft = "船长站在甲板上，船长望着海雾，船长点起烟斗。";
    const withoutIgnore = analyzeProseCraft(draft, { locale: "zh-CN" });
    const withIgnore = analyzeProseCraft(draft, {
      locale: "zh-CN",
      ignoredTerms: ["船长"],
    });
    assert.ok(withoutIgnore.echoes.some((e) => e.term === "船长"));
    assert.ok(!withIgnore.echoes.some((e) => e.term === "船长"));
  });
});
