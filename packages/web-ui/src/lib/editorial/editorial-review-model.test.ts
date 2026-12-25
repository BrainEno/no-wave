import assert from "node:assert/strict";
import test from "node:test";
import {
  createMarginNoteAnchor,
  exportProofreadingSheetMarkdown,
  reanchorAllMarginNotes,
  reanchorMarginNote,
  summarizeProofreadingSignOff,
  type EditorialMarginNote,
} from "./editorial-review-model.ts";

test("reanchorMarginNote handles exact-offset, shifted exact-quote, context-disambiguated duplicates, and orphaned quotes", () => {
  const original =
    "第一章：雾气笼罩港口。重复短语出现在前文。中间隔着一段描写。重复短语出现在后文。";
  const secondIdx = original.lastIndexOf("重复短语");
  const anchor = createMarginNoteAnchor(
    original,
    secondIdx,
    secondIdx + "重复短语".length,
  );

  const note: EditorialMarginNote = {
    id: "n1",
    category: "style",
    status: "open",
    authorName: "林校对",
    createdAt: "2026-12-24T10:00:00Z",
    comment: "此处建议换用更具体的意象",
    suggestedReplacement: "潮湿的汽笛",
    anchor,
  };

  // 1. Exact offset on unmodified manuscript
  const exact = reanchorMarginNote(note, original);
  assert.equal(exact.matchKind, "exact-offset");
  assert.equal(exact.resolvedStart, secondIdx);

  // 2. Shifted manuscript with duplicate quotes -> context-match picks the second occurrence
  const shifted = "新增导语段落。\n\n" + original;
  const ctx = reanchorMarginNote(note, shifted);
  assert.equal(ctx.matchKind, "context-match");
  assert.equal(ctx.resolvedStart, shifted.lastIndexOf("重复短语"));

  // 3. Unique quote after first occurrence deleted -> exact-quote
  const single = "新增导语。中间隔着一段描写。重复短语出现在后文。";
  const singleRes = reanchorMarginNote(note, single);
  assert.equal(singleRes.matchKind, "exact-quote");
  assert.equal(singleRes.resolvedStart, single.indexOf("重复短语"));

  // 4. Quote deleted -> orphaned
  const orphaned = reanchorMarginNote(note, "完全改写的段落。");
  assert.equal(orphaned.matchKind, "orphaned");
  assert.equal(orphaned.resolvedStart, null);
});

test("summarizeProofreadingSignOff blocks on open typo/fact-check/copyright notes and exports Markdown sheet", () => {
  const notes: EditorialMarginNote[] = [
    {
      id: "1",
      category: "fact-check",
      status: "open",
      authorName: "Editor A",
      createdAt: "2026-12-24T10:00:00Z",
      comment: "Verify publication year (1968 vs 1969).",
      anchor: createMarginNoteAnchor("Published in 1968.", 13, 17),
    },
    {
      id: "2",
      category: "style",
      status: "open",
      authorName: "Editor A",
      createdAt: "2026-12-24T10:05:00Z",
      comment: "Optional cadence tweak.",
      anchor: createMarginNoteAnchor("Published in 1968.", 0, 9),
    },
    {
      id: "3",
      category: "typo",
      status: "accepted",
      authorName: "Editor B",
      createdAt: "2026-12-24T10:10:00Z",
      comment: "Fixed spelling.",
      suggestedReplacement: "Published",
      anchor: createMarginNoteAnchor("Published in 1968.", 0, 9),
    },
  ];

  const blocked = summarizeProofreadingSignOff(notes);
  assert.equal(blocked.canSignOff, false);
  assert.equal(blocked.blockingOpenCount, 1);
  assert.equal(blocked.acceptedCount, 1);

  const resolved = summarizeProofreadingSignOff(
    notes.map((n) => (n.id === "1" ? { ...n, status: "accepted" } : n)),
  );
  assert.equal(resolved.canSignOff, true);
  assert.equal(resolved.blockingOpenCount, 0);

  const reanchored = reanchorAllMarginNotes(notes, "Published in 1968.");
  assert.equal(reanchored.length, 3);

  const md = exportProofreadingSheetMarkdown("Winter Essay", notes);
  assert.ok(md.includes("# Editorial Proofreading Sheet: Winter Essay"));
  assert.ok(md.includes("Sign-off status: BLOCKED"));
  assert.ok(md.includes("Verify publication year"));
});
