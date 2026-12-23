import assert from "node:assert/strict";
import test from "node:test";
import {
  formatDlqReplayPlanMarkdown,
  planOutboxDlqReplay,
  type OutboxDeadLetterEntry,
} from "./outbox-dlq-replay-planner.ts";

const NOW_MS = Date.parse("2026-12-23T10:00:00.000Z");

test("planOutboxDlqReplay selects FIFO eligible entries and filters poison, cooldown, and non-replayable errors", () => {
  const entries: OutboxDeadLetterEntry[] = [
    {
      id: "dlq-1",
      eventType: "comment.created",
      attemptCount: 4,
      lastErrorClass: "ECONNRESET",
      deadLetteredAtMs: NOW_MS - 600_000,
      payloadBytes: 1_200,
    },
    {
      id: "dlq-2",
      eventType: "comment.created",
      attemptCount: 12, // poison ceiling
      lastErrorClass: "ECONNRESET",
      deadLetteredAtMs: NOW_MS - 900_000,
      payloadBytes: 800,
    },
    {
      id: "dlq-3",
      eventType: "message.sent",
      attemptCount: 3,
      lastErrorClass: "SCHEMA_VALIDATION_ERROR", // non-replayable
      deadLetteredAtMs: NOW_MS - 800_000,
      payloadBytes: 900,
    },
    {
      id: "dlq-4",
      eventType: "comment.created",
      attemptCount: 3,
      lastErrorClass: "ETIMEDOUT",
      deadLetteredAtMs: NOW_MS - 60_000, // cooldown not elapsed
      payloadBytes: 600,
    },
    {
      id: "dlq-5",
      eventType: "message.sent",
      attemptCount: 2,
      lastErrorClass: "UPSTREAM_503",
      deadLetteredAtMs: NOW_MS - 1_200_000, // oldest eligible
      payloadBytes: 1_500,
    },
  ];

  const plan = planOutboxDlqReplay(entries, NOW_MS, { dryRun: true });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.totalInspected, 5);
  assert.deepEqual(
    plan.selectedForReplay.map((e) => e.id),
    ["dlq-5", "dlq-1"],
  );
  assert.equal(plan.selectedTotalBytes, 2_700);
  assert.equal(plan.skippedByReason.poison_attempt_ceiling, 1);
  assert.equal(plan.skippedByReason.non_replayable_error, 1);
  assert.equal(plan.skippedByReason.cooldown_not_elapsed, 1);

  const md = formatDlqReplayPlanMarkdown(plan);
  assert.match(md, /DRY-RUN/);
  assert.match(md, /Selected for replay: 2/);
});

test("planOutboxDlqReplay enforces maxBatchSize, maxBatchBytes, and eventType allowlist", () => {
  const entries: OutboxDeadLetterEntry[] = [
    {
      id: "e-1",
      eventType: "comment.created",
      attemptCount: 2,
      lastErrorClass: "ETIMEDOUT",
      deadLetteredAtMs: NOW_MS - 600_000,
      payloadBytes: 1_000,
    },
    {
      id: "e-2",
      eventType: "comment.created",
      attemptCount: 2,
      lastErrorClass: "ETIMEDOUT",
      deadLetteredAtMs: NOW_MS - 500_000,
      payloadBytes: 1_000,
    },
    {
      id: "e-3",
      eventType: "other.event",
      attemptCount: 2,
      lastErrorClass: "ETIMEDOUT",
      deadLetteredAtMs: NOW_MS - 400_000,
      payloadBytes: 500,
    },
  ];

  const plan = planOutboxDlqReplay(entries, NOW_MS, {
    maxBatchSize: 1,
    allowedEventTypes: ["comment.created"],
    dryRun: false,
  });

  assert.equal(plan.dryRun, false);
  assert.deepEqual(
    plan.selectedForReplay.map((e) => e.id),
    ["e-1"],
  );
  assert.equal(plan.skippedByReason.batch_count_cap, 1);
  assert.equal(plan.skippedByReason.event_type_filtered, 1);
});
