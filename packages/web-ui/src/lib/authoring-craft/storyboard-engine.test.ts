import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  auditStoryboard,
  compileScenesToManuscript,
  createEmptyStoryboard,
  createSceneCard,
  loadStoryboard,
  parseManuscriptIntoScenes,
  parseStoryboardJson,
  removeSceneCard,
  reorderScenes,
  saveStoryboard,
  updateSceneCard,
} from "./storyboard-engine.ts";
import {
  computeContentFingerprint,
  countLiteraryUnits,
  MemoryStorage,
} from "./storage.ts";

describe("authoring-craft storage & literary metrics", () => {
  it("computes deterministic fingerprints normalized across CRLF and LF", () => {
    const a = computeContentFingerprint("第一行\r\n第二行");
    const b = computeContentFingerprint("第一行\n第二行");
    assert.equal(a, b);
    assert.equal(a.length, 16);
    assert.notEqual(a, computeContentFingerprint("第一行\n第三行"));
  });

  it("counts bilingual CJK ideographs and Latin words accurately", () => {
    const m = countLiteraryUnits("细雨落在旧码头。\n\nHarbor lights glow softly.");
    assert.equal(m.cjkChars, 7);
    assert.equal(m.latinWords, 4);
    assert.equal(m.totalUnits, 11);
    assert.equal(m.paragraphs, 2);
    assert.equal(m.estimatedMinutes, 1);
  });
});

describe("storyboard-engine", () => {
  it("parses chapters, scene headings, scene breaks, and metadata comments", () => {
    const manuscript = [
      "## 第一章 渡口",
      "### 晨雾",
      "<!-- pov: 林青; loc: 旧码头; time: 1998秋; tension: 2; plant: 铜钥匙, 邮票 -->",
      "渡船还没靠岸，铁栏杆上结着一层薄霜。",
      "",
      "***",
      "<!-- pov: 林青; tension: 4; resolve: 铜钥匙 -->",
      "他在抽屉底层摸到了那把冰冷的铜钥匙。",
      "",
      "## 第二章 回信",
      "信封已经发黄。",
    ].join("\n");

    const scenes = parseManuscriptIntoScenes(manuscript, {
      nowIso: "2026-12-29T00:00:00.000Z",
    });
    assert.equal(scenes.length, 3);
    assert.equal(scenes[0]!.chapter, "第一章 渡口");
    assert.equal(scenes[0]!.title, "晨雾");
    assert.equal(scenes[0]!.pov, "林青");
    assert.equal(scenes[0]!.location, "旧码头");
    assert.equal(scenes[0]!.tension, 2);
    assert.deepEqual(scenes[0]!.plantedThreads, ["铜钥匙", "邮票"]);
    assert.deepEqual(scenes[1]!.resolvedThreads, ["铜钥匙"]);
    assert.equal(scenes[2]!.chapter, "第二章 回信");

    // Round-trip compile preserves chapters and prose.
    const compiled = compileScenesToManuscript(scenes, {
      includeSceneHeadings: true,
      includeMetadataComments: true,
    });
    assert.match(compiled, /## 第一章 渡口/);
    assert.match(compiled, /### 晨雾/);
    assert.match(compiled, /<!-- pov: 林青; loc: 旧码头; time: 1998秋; tension: 2; plant: 铜钥匙, 邮票 -->/);
    assert.match(compiled, /## 第二章 回信/);
  });

  it("audits dangling foreshadowing, orphan resolutions, flat tension, empty scenes, and POV imbalance", () => {
    const scenes = [
      createSceneCard({
        id: "s1",
        chapter: "Ch 1",
        title: "Opening",
        pov: "Lin",
        tension: 3,
        plantedThreads: ["Silver Locket", "Lost Train"],
        body: "Rain on the platform.",
      }),
      createSceneCard({
        id: "s2",
        chapter: "Ch 1",
        title: "Empty Beat",
        pov: "Lin",
        tension: 3,
        body: "",
        synopsis: "",
      }),
      createSceneCard({
        id: "s3",
        chapter: "Ch 2",
        title: "Station",
        pov: "Lin",
        tension: 3,
        resolvedThreads: ["Silver Locket", "Ghost Ticket"],
        body: "She found the locket in the coat.",
      }),
      createSceneCard({
        id: "s4",
        chapter: "Ch 2",
        title: "Platform",
        pov: "Lin",
        tension: 3,
        body: "The clock struck midnight.",
      }),
      createSceneCard({
        id: "s5",
        chapter: "Ch 3",
        title: "Departure",
        pov: "Lin",
        tension: 4,
        body: "A whistle echoed across the river.",
      }),
      createSceneCard({
        id: "s6",
        chapter: "Ch 3",
        title: "Epilogue",
        pov: "Zhou",
        tension: 2,
        body: "Only the ticket stub remained.",
      }),
    ];

    const report = auditStoryboard(scenes);
    assert.equal(report.sceneCount, 6);
    assert.equal(report.chapters.length, 3);
    assert.ok(report.findings.some((f) => f.kind === "dangling_thread" && f.thread === "Lost Train"));
    assert.ok(report.findings.some((f) => f.kind === "orphan_resolution" && f.thread === "Ghost Ticket"));
    assert.ok(report.findings.some((f) => f.kind === "flat_tension"));
    assert.ok(report.findings.some((f) => f.kind === "empty_scene" && f.sceneId === "s2"));
    assert.ok(report.findings.some((f) => f.kind === "pov_imbalance"));
  });

  it("reorders, updates, deletes, and persists storyboard safely", () => {
    const s1 = createSceneCard({ id: "a", title: "A", body: "One" });
    const s2 = createSceneCard({ id: "b", title: "B", body: "Two" });
    const s3 = createSceneCard({ id: "c", title: "C", body: "Three" });

    const reordered = reorderScenes([s1, s2, s3], 2, 0);
    assert.deepEqual(
      reordered.map((s) => s.id),
      ["c", "a", "b"],
    );

    const updated = updateSceneCard(reordered, "a", { tension: 99, status: "polished" });
    assert.equal(updated.find((s) => s.id === "a")?.tension, 5);
    assert.equal(updated.find((s) => s.id === "a")?.status, "polished");

    const trimmed = removeSceneCard(updated, "b");
    assert.equal(trimmed.length, 2);

    const storage = new MemoryStorage();
    const doc = {
      ...createEmptyStoryboard("novel-1", "Harbor"),
      scenes: trimmed,
    };
    assert.equal(saveStoryboard(doc, storage), true);
    const loaded = loadStoryboard("novel-1", storage);
    assert.ok(loaded);
    assert.equal(loaded.scenes.length, 2);
    assert.equal(loaded.scenes[0]!.id, "c");

    assert.equal(parseStoryboardJson("not-json"), null);
  });
});
