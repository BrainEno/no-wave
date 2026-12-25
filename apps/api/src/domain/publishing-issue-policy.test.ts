import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveCanonicalIssueKey,
  evaluateIssueReleaseGate,
  isValidIssueSlug,
  MAX_ISSUE_ARCHIVE_BYTES,
  MAX_ISSUE_ENTRIES,
} from "./publishing-issue-policy.ts";
import { PublishingObservabilityCollector } from "../infrastructure/publishing-observability.ts";

test("isValidIssueSlug and deriveCanonicalIssueKey enforce strict URL-safe issue identifiers", () => {
  assert.equal(isValidIssueSlug("winter-2026"), true);
  assert.equal(isValidIssueSlug("a"), false);
  assert.equal(isValidIssueSlug("Winter-2026"), false);
  assert.equal(isValidIssueSlug("winter--2026"), false);
  assert.equal(isValidIssueSlug("../escape"), false);
  assert.equal(deriveCanonicalIssueKey(2, 5, "Winter 2026!"), "v2-n5-winter-2026");
});

test("evaluateIssueReleaseGate allows compliant issues and blocks violations", () => {
  const ok = evaluateIssueReleaseGate({
    slug: "winter-2026",
    volumeNumber: 1,
    issueNumber: 1,
    entryCount: 6,
    totalWords: 8500,
    archiveByteLength: 245_000,
    hasEditorialNote: true,
    hasValidationErrors: false,
  });
  assert.equal(ok.allowed, true);
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.canonicalIssueKey, "v1-n1-winter-2026");

  const blocked = evaluateIssueReleaseGate({
    slug: "BAD SLUG",
    volumeNumber: 0,
    issueNumber: -1,
    entryCount: MAX_ISSUE_ENTRIES + 1,
    totalWords: 40,
    archiveByteLength: MAX_ISSUE_ARCHIVE_BYTES + 1,
    hasEditorialNote: false,
    hasValidationErrors: true,
  });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.reasons.length >= 7);
});

test("PublishingObservabilityCollector tracks bounded metrics and formats Prometheus exposition", () => {
  const collector = new PublishingObservabilityCollector();
  collector.recordExport({
    format: "epub",
    outcome: "ok",
    durationMs: 42.6,
    byteLength: 18432,
  });
  collector.recordExport({
    format: "print_html",
    outcome: "error",
    durationMs: 12,
    errorCode: "EMPTY_ISSUE;drop",
  });

  const snap = collector.snapshot();
  assert.equal(snap.exportsTotal["epub:ok"], 1);
  assert.equal(snap.exportsTotal["print_html:error"], 1);
  assert.equal(snap.totalExportedBytes, 18432);
  assert.equal(snap.maxDurationMs, 43);
  assert.equal(snap.lastErrorCode, "EMPTY_ISSUE");

  const prom = collector.formatPrometheus();
  assert.ok(
    prom.includes('nowave_publishing_exports_total{format="epub",outcome="ok"} 1'),
  );
  assert.ok(prom.includes("nowave_publishing_export_bytes_total 18432"));
});
