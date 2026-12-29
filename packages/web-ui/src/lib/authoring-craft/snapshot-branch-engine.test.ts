import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cherryPickParagraphHunks,
  commitSnapshot,
  computeInlineTokenDiff,
  computeManuscriptDiff,
  createBranch,
  createInitialBranchWorkspace,
  deleteBranch,
  exportBranchArchiveJson,
  importBranchArchiveJson,
  loadBranchWorkspace,
  saveBranchWorkspace,
  togglePinSnapshot,
} from "./snapshot-branch-engine.ts";
import { createMemoryStorage } from "./storage.ts";

describe("snapshot-branch-engine", () => {
  it("deduplicates identical snapshots and enforces unpinned retention while keeping pinned milestones", () => {
    let ws = createInitialBranchWorkspace("novella-1", "第一段初稿。\n\n第二段初稿。", "zh-CN");
    const mainId = ws.activeBranchId;

    const dup = commitSnapshot(ws, {
      branchId: mainId,
      content: "第一段初稿。\n\n第二段初稿。",
    });
    assert.equal(dup.created, false);

    // Add 8 distinct unpinned snapshots with maxUnpinnedPerBranch=5
    for (let i = 1; i <= 8; i += 1) {
      const res = commitSnapshot(ws, {
        branchId: mainId,
        content: `第一段修订版 ${i}。\n\n第二段初稿。`,
        maxUnpinnedPerBranch: 5,
      });
      assert.equal(res.created, true);
      ws = res.workspace;
    }

    const mainBranch = ws.branches[0]!;
    // 1 initial pinned + 5 retained unpinned = 6 snapshots
    assert.equal(mainBranch.snapshots.length, 6);
    assert.equal(mainBranch.snapshots[0]!.pinned, true);
  });

  it("forks experimental branches, toggles pins, protects main branch deletion, and persists", () => {
    const storage = createMemoryStorage();
    let ws = createInitialBranchWorkspace("novella-2", "Opening rain.\n\nHarbor bell.", "en");
    const { workspace: forkedWs, branch: altBranch } = createBranch(ws, {
      name: "Alternate Ending",
      description: "Test darker harbor resolution",
      sourceBranchId: ws.activeBranchId,
      locale: "en",
    });
    ws = forkedWs;
    assert.equal(ws.branches.length, 2);
    assert.equal(ws.activeBranchId, altBranch.id);

    ws = togglePinSnapshot(ws, altBranch.id, altBranch.snapshots[0]!.id);
    assert.equal(ws.branches[1]!.snapshots[0]!.pinned, false);

    // Deleting main branch is blocked
    const afterMainDelete = deleteBranch(ws, "branch-main");
    assert.equal(afterMainDelete.branches.length, 2);

    assert.equal(saveBranchWorkspace(ws, storage), true);
    const reloaded = loadBranchWorkspace("novella-2", "", "en", storage);
    assert.equal(reloaded.branches.length, 2);
    assert.equal(reloaded.branches[1]!.name, "Alternate Ending");

    const afterAltDelete = deleteBranch(reloaded, altBranch.id);
    assert.equal(afterAltDelete.branches.length, 1);
    assert.equal(afterAltDelete.activeBranchId, "branch-main");
  });

  it("computes paragraph diff, inline token diff, and selective cherry-pick merge", () => {
    const base = [
      "清晨的码头弥漫着咸湿的雾气。",
      "他把那封未寄出的信折好放进大衣口袋。",
      "远处的渡轮鸣响了第一声汽笛。",
    ].join("\n\n");

    const target = [
      "清晨的码头弥漫着咸湿的雾气。",
      "他把那封泛黄的旧信撕成两半抛入海中。",
      "远处的渡轮鸣响了第一声汽笛。",
      "海鸥从锈蚀的灯塔顶上惊起。",
    ].join("\n\n");

    const diff = computeManuscriptDiff(base, target);
    assert.equal(diff.unchangedParagraphs, 2);
    assert.equal(diff.modifiedParagraphs, 1);
    assert.equal(diff.addedParagraphs, 1);
    assert.equal(diff.removedParagraphs, 0);

    const modHunk = diff.hunks.find((h) => h.kind === "modified");
    assert.ok(modHunk);
    assert.ok(modHunk.inlineSpans.some((s) => s.kind === "removed"));
    assert.ok(modHunk.inlineSpans.some((s) => s.kind === "added"));

    // Cherry-pick ONLY the added final paragraph while keeping the original paragraph 2
    const addedHunk = diff.hunks.find((h) => h.kind === "added")!;
    const merged = cherryPickParagraphHunks(diff, [addedHunk.id]);
    assert.ok(merged.includes("未寄出的信"));
    assert.ok(merged.includes("海鸥从锈蚀的灯塔顶上惊起"));
    assert.ok(!merged.includes("撕成两半"));
  });

  it("switches to OOM-safe fallback alignment when paragraph matrix exceeds maxCells", () => {
    const base = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}`).join("\n\n");
    const target = Array.from({ length: 30 }, (_, i) =>
      i === 15 ? "Paragraph 15 edited" : `Paragraph ${i}`,
    ).join("\n\n");

    const diff = computeManuscriptDiff(base, target, 100);
    assert.equal(diff.usedFallbackAlignment, true);
    assert.equal(diff.modifiedParagraphs, 1);
    assert.equal(diff.unchangedParagraphs, 29);

    const inlineFallback = computeInlineTokenDiff("alpha beta gamma", "alpha delta gamma", 1);
    assert.ok(inlineFallback.some((s) => s.kind === "removed" && s.text.includes("beta")));
    assert.ok(inlineFallback.some((s) => s.kind === "added" && s.text.includes("delta")));
  });

  it("round-trips branch archive JSON and rejects invalid payloads", () => {
    const ws = createInitialBranchWorkspace("archive-test", "Draft body.", "en");
    const raw = exportBranchArchiveJson(ws);
    const imported = importBranchArchiveJson(raw, "fallback", "en");
    assert.equal(imported.ok, true);
    if (imported.ok) {
      assert.equal(imported.workspace.workKey, "archive-test");
      assert.equal(imported.workspace.branches.length, 1);
    }

    const bad = importBranchArchiveJson("{invalid", "fallback", "en");
    assert.equal(bad.ok, false);
  });
});
