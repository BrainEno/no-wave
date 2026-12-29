import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMemoryStorage } from "./storage.ts";
import {
  addSubmissionEntry,
  auditSubmissionPreflight,
  compileSubmissionBundle,
  computeSubmissionStats,
  deleteSubmissionEntry,
  detectSimultaneousConflicts,
  exportSubmissionLogCsv,
  loadSubmissionLog,
  saveSubmissionLog,
  updateSubmissionEntry,
  type SubmissionProfile,
} from "./submission-compiler.ts";

const BASE_PROFILE: SubmissionProfile = {
  title: "Winter Harbor",
  subtitle: "A Short Fiction",
  authorLegalName: "Lin Chen",
  penName: "L. Chen",
  email: "lin@example.com",
  location: "Taipei",
  genre: "Literary Fiction",
  rightsStatement: "First Serial Rights",
  coverNote: "Thank you for considering this story.",
  bio: "Lin Chen writes coastal fiction.",
};

describe("submission-compiler", () => {
  it("compiles Shunn SMF HTML with strict XSS escaping and blind-review PII stripping", () => {
    const xssProfile: SubmissionProfile = {
      ...BASE_PROFILE,
      title: 'Harbor <script>alert("x")</script>',
    };
    const out = compileSubmissionBundle(
      "Rain fell over the pier.\n\n***\n\nMorning arrived silently.",
      xssProfile,
      "shunn_html",
      "en",
    );
    assert.ok(!out.content.includes("<script>alert"));
    assert.ok(out.content.includes("&lt;script&gt;"));
    assert.ok(out.content.includes('<p class="scene-break">#</p>'));

    const blindOut = compileSubmissionBundle(
      "Rain fell over the pier.",
      { ...BASE_PROFILE, anonymousReview: true },
      "shunn_html",
      "en",
    );
    assert.ok(!blindOut.content.includes("lin@example.com"));
    assert.ok(!blindOut.content.includes("Lin Chen"));
    assert.ok(blindOut.preflight.issues.some((i) => i.code === "blind_review_active"));
  });

  it("compiles CJK journal HTML and clean Markdown bundles", () => {
    const cjkOut = compileSubmissionBundle(
      "## 第一节\n\n冬夜的码头没有船。\n\n***\n\n天亮前雾散了。",
      { ...BASE_PROFILE, title: "冬港" },
      "cjk_journal_html",
      "zh-CN",
    );
    assert.ok(cjkOut.content.includes("text-indent: 2em"));
    assert.ok(cjkOut.content.includes("＊　＊　＊"));
    assert.ok(cjkOut.content.includes("— 全文完 —"));

    const mdOut = compileSubmissionBundle(
      "冬夜的码头没有船。",
      { ...BASE_PROFILE, title: "冬港" },
      "clean_markdown",
      "zh-CN",
    );
    assert.ok(mdOut.content.includes('title: "冬港"'));
    assert.ok(mdOut.content.includes("投稿附信"));
    assert.ok(mdOut.content.includes("作者简介"));
  });

  it("audits preflight placeholders, word bounds, missing rights, and unclosed quotes", () => {
    const audit = auditSubmissionPreflight(
      '「这是一句未闭合的引号。TODO 补写结尾。',
      {
        ...BASE_PROFILE,
        title: "",
        rightsStatement: "",
        minWords: 50,
        maxWords: 10,
      },
      "zh-CN",
    );
    assert.equal(audit.ready, false);
    assert.ok(audit.issues.some((i) => i.code === "missing_title"));
    assert.ok(audit.issues.some((i) => i.code === "placeholder_found"));
    assert.ok(audit.issues.some((i) => i.code === "below_min_words"));
    assert.ok(audit.issues.some((i) => i.code === "above_max_words"));
    assert.ok(audit.issues.some((i) => i.code === "missing_rights"));
    assert.ok(audit.issues.some((i) => i.code === "unclosed_quotes"));
  });

  it("tracks journal submissions, detects simultaneous conflicts, computes stats, and exports CSV", () => {
    const storage = createMemoryStorage();
    let log = loadSubmissionLog(storage);
    assert.equal(log.length, 0);

    const r1 = addSubmissionEntry(log, {
      workKey: "winter-harbor",
      workTitle: "Winter Harbor",
      journalName: "Harvest Literary",
      submittedAt: "2026-10-01T00:00:00.000Z",
      status: "under_review",
      simultaneousAllowed: false,
      exclusivityDays: 90,
      responseAt: null,
      notes: "No simultaneous submissions allowed",
      fingerprintAtSubmission: "abc123",
    });
    log = r1.entries;

    const r2 = addSubmissionEntry(log, {
      workKey: "winter-harbor",
      workTitle: "Winter Harbor",
      journalName: "October Review",
      submittedAt: "2026-10-05T00:00:00.000Z",
      status: "submitted",
      simultaneousAllowed: true,
      exclusivityDays: null,
      responseAt: null,
      notes: "",
      fingerprintAtSubmission: "abc123",
    });
    log = r2.entries;

    const conflicts = detectSimultaneousConflicts(log, "winter-harbor", "en");
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.journalA, "Harvest Literary");

    // Mark second entry rejected with response date -> conflict clears & stats update
    log = updateSubmissionEntry(log, r2.entry.id, {
      status: "rejected",
      responseAt: "2026-10-25T00:00:00.000Z",
    });
    assert.equal(detectSimultaneousConflicts(log, "winter-harbor", "en").length, 0);

    const stats = computeSubmissionStats(log);
    assert.equal(stats.total, 2);
    assert.equal(stats.active, 1);
    assert.equal(stats.rejected, 1);
    assert.equal(stats.avgResponseDays, 20);

    assert.equal(saveSubmissionLog(log, storage), true);
    const reloaded = loadSubmissionLog(storage);
    assert.equal(reloaded.length, 2);

    const csv = exportSubmissionLogCsv(reloaded);
    assert.ok(csv.includes("Harvest Literary"));
    assert.ok(csv.includes("October Review"));

    const afterDel = deleteSubmissionEntry(reloaded, r1.entry.id);
    assert.equal(afterDel.length, 1);
  });
});
