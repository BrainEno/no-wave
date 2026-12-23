import assert from "node:assert/strict";
import test from "node:test";
import {
  findEligibleReviewers,
  prioritizeModerationQueue,
  type ModerationQueueItem,
} from "./moderation-queue-policy.ts";

const NOW_MS = Date.parse("2026-12-23T12:00:00.000Z");

test("findEligibleReviewers enforces ADR 0026 conflict-of-interest exclusions", () => {
  const appealItem: ModerationQueueItem = {
    caseId: "case-appeal-1",
    kind: "appeal_review",
    reasonCategory: "harassment",
    subjectUserId: "admin-1",
    reporterIds: ["admin-2"],
    priorDeciderId: "admin-3",
    createdAtMs: NOW_MS - 3_600_000,
  };

  assert.deepEqual(
    findEligibleReviewers(appealItem, [
      "admin-1",
      "admin-2",
      "admin-3",
      "admin-4",
    ]),
    ["admin-4"],
  );

  // If only conflicted admins exist, eligible list is empty (deadlocked)
  assert.deepEqual(
    findEligibleReviewers(appealItem, ["admin-1", "admin-2", "admin-3"]),
    [],
  );
});

test("prioritizeModerationQueue ranks self_harm critical SLA above spam and deduplicates brigading reporters", () => {
  const items: ModerationQueueItem[] = [
    {
      caseId: "case-spam",
      kind: "initial_review",
      reasonCategory: "spam",
      subjectUserId: "author-1",
      // Same reporter spamming 5 duplicate reports should count as 1 distinct reporter
      reporterIds: ["bot-1", "bot-1", "bot-1", "bot-1", "bot-1"],
      priorDeciderId: null,
      createdAtMs: NOW_MS - 2 * 3_600_000,
    },
    {
      caseId: "case-self-harm",
      kind: "initial_review",
      reasonCategory: "self_harm",
      subjectUserId: "author-2",
      reporterIds: ["reader-a"],
      priorDeciderId: null,
      createdAtMs: NOW_MS - 5 * 3_600_000, // > 4h critical SLA
    },
    {
      caseId: "case-deadlock-appeal",
      kind: "appeal_review",
      reasonCategory: "copyright",
      subjectUserId: "author-3",
      reporterIds: ["admin-1"],
      priorDeciderId: "admin-2",
      createdAtMs: NOW_MS - 10 * 3_600_000,
    },
  ];

  const summary = prioritizeModerationQueue(items, ["admin-1", "admin-2"], NOW_MS);
  assert.equal(summary.totalItems, 3);
  assert.equal(summary.criticalCount, 1);
  assert.equal(summary.slaBreachedCount, 1);
  assert.equal(summary.deadlockedCount, 1);
  assert.equal(summary.orderedItems[0]?.caseId, "case-self-harm");
  assert.equal(summary.orderedItems[0]?.slaBreached, true);

  const spamEntry = summary.orderedItems.find((i) => i.caseId === "case-spam");
  assert.equal(spamEntry?.distinctReporterCount, 1);

  const deadlockEntry = summary.orderedItems.find(
    (i) => i.caseId === "case-deadlock-appeal",
  );
  assert.equal(deadlockEntry?.deadlocked, true);
});
