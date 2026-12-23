import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRecoveryJsonExport,
  buildRecoveryMarkdownExport,
  countDraftWords,
  parseRecoveryJsonExport,
  sanitizeExportFilename,
  summarizeRecoveryDiff,
} from "./writing-recovery-export.ts";
import type { RecoveryDraftPayload, RecoveryDraftScope } from "./writing-recovery-storage.ts";

const SCOPE: RecoveryDraftScope = {
  ownerId: "writer-42",
  locale: "zh-CN",
  draftKey: "article-99",
};

const PAYLOAD: RecoveryDraftPayload = {
  title: "夜航船与海平面",
  summary: "关于长夜与纸面记忆的短文。",
  bodyMarkdown: "这是第一段中文正文，包含 English words 2026。",
  tags: ["散文", "夜间写作"],
  workType: "essay",
  baseVersion: 4,
  savedAt: "2026-12-23T08:15:30.000Z",
};

test("countDraftWords counts CJK characters and Latin words accurately", () => {
  assert.equal(countDraftWords(""), 0);
  assert.equal(countDraftWords("   "), 0);
  assert.equal(countDraftWords("无浪潮"), 3);
  assert.equal(countDraftWords("hello world 2026"), 3);
  assert.equal(countDraftWords("无浪潮 hello world"), 5);
});

test("sanitizeExportFilename removes unsafe characters and falls back cleanly", () => {
  const safe = sanitizeExportFilename("  ../危险/标题?*:<>  ", "2026-12-23T08:15:30.000Z", "json");
  assert.ok(!safe.includes("/"));
  assert.ok(!safe.includes(".."));
  assert.ok(safe.endsWith(".json"));

  const fallback = sanitizeExportFilename("   ", "", "md");
  assert.equal(fallback, "no-wave-draft-untitled-draft-snapshot.md");
});

test("buildRecoveryJsonExport round-trips cleanly and enforces owner & checksum checks", () => {
  const bundle = buildRecoveryJsonExport(SCOPE, PAYLOAD);
  assert.equal(bundle.mimeType, "application/json;charset=utf-8");
  assert.ok(bundle.byteLength > 0);
  assert.ok(bundle.filename.endsWith(".json"));

  const parsed = parseRecoveryJsonExport(bundle.content, "writer-42");
  assert.equal(parsed.kind, "ok");
  if (parsed.kind === "ok") {
    assert.equal(parsed.envelope.payload.title, PAYLOAD.title);
    assert.deepEqual(parsed.envelope.payload.tags, PAYLOAD.tags);
  }

  // Different owner is rejected
  const wrongOwner = parseRecoveryJsonExport(bundle.content, "other-writer");
  assert.equal(wrongOwner.kind, "invalid");

  // Tampered payload fails checksum
  const tampered = parseRecoveryJsonExport(
    bundle.content.replace("夜航船", "篡改船"),
    "writer-42",
  );
  assert.equal(tampered.kind, "invalid");
});

test("buildRecoveryMarkdownExport includes frontmatter, summary blockquote, and body", () => {
  const md = buildRecoveryMarkdownExport(SCOPE, PAYLOAD);
  assert.equal(md.mimeType, "text/markdown;charset=utf-8");
  assert.ok(md.filename.endsWith(".md"));
  assert.ok(md.content.startsWith("---\n"));
  assert.ok(md.content.includes('title: "夜航船与海平面"'));
  assert.ok(md.content.includes("> 关于长夜与纸面记忆的短文。"));
  assert.ok(md.content.includes(PAYLOAD.bodyMarkdown));
});

test("summarizeRecoveryDiff reports field changes, word deltas, and truncated excerpt", () => {
  const diff = summarizeRecoveryDiff(
    {
      title: "旧标题",
      summary: PAYLOAD.summary,
      bodyMarkdown: "短正文",
      tags: ["夜间写作", "散文"], // same set, different order
    },
    {
      title: PAYLOAD.title,
      summary: PAYLOAD.summary,
      bodyMarkdown: "非常长的恢复正文内容".repeat(20),
      tags: ["散文", "夜间写作"],
    },
    30,
  );
  assert.equal(diff.titleChanged, true);
  assert.equal(diff.summaryChanged, false);
  assert.equal(diff.bodyChanged, true);
  assert.equal(diff.tagsChanged, false);
  assert.ok(diff.wordCountDelta > 0);
  assert.equal(diff.excerpt.length, 30);
  assert.ok(diff.excerpt.endsWith("…"));
});
