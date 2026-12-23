/**
 * Bounded, Idempotent Outbox Dead-Letter Queue (DLQ) Replay Planner (#331).
 *
 * Evaluates dead-lettered transactional outbox entries before operator replay
 * so recovery drills and incident remediation never flood downstream consumers
 * or re-enqueue permanent poison-pill messages.
 */

export type OutboxDeadLetterEntry = Readonly<{
  id: string;
  eventType: string;
  attemptCount: number;
  lastErrorClass: string;
  deadLetteredAtMs: number;
  payloadBytes: number;
}>;

export type DlqReplayPolicy = Readonly<{
  /** Maximum entries eligible for a single replay batch (1..200). */
  maxBatchSize: number;
  /** Maximum cumulative payload bytes per batch. */
  maxBatchBytes: number;
  /** Minimum cooldown age before a dead-letter entry may be replayed. */
  minCooldownMs: number;
  /** Maximum historical attempts above which an entry is quarantined as poison. */
  poisonAttemptCeiling: number;
  /** Optional allowlist of event types; empty means all types allowed. */
  allowedEventTypes: readonly string[];
  /** Error classes that must never be automatically replayed. */
  nonReplayableErrorClasses: readonly string[];
  /** Preview mode: plans actions without mutating persistence. */
  dryRun: boolean;
}>;

export type DlqSkipReason =
  | "cooldown_not_elapsed"
  | "poison_attempt_ceiling"
  | "event_type_filtered"
  | "non_replayable_error"
  | "batch_count_cap"
  | "batch_bytes_cap";

export type DlqSkippedEntry = Readonly<{
  id: string;
  eventType: string;
  reason: DlqSkipReason;
}>;

export type DlqReplayPlan = Readonly<{
  plannedAtIso: string;
  dryRun: boolean;
  totalInspected: number;
  selectedForReplay: readonly OutboxDeadLetterEntry[];
  selectedTotalBytes: number;
  skipped: readonly DlqSkippedEntry[];
  skippedByReason: Readonly<Record<DlqSkipReason, number>>;
}>;

export const DEFAULT_DLQ_REPLAY_POLICY: DlqReplayPolicy = Object.freeze({
  maxBatchSize: 25,
  maxBatchBytes: 512 * 1024,
  minCooldownMs: 300_000, // 5 minutes
  poisonAttemptCeiling: 10,
  allowedEventTypes: Object.freeze([]),
  nonReplayableErrorClasses: Object.freeze([
    "SCHEMA_VALIDATION_ERROR",
    "PAYLOAD_CORRUPT",
    "RECIPIENT_PURGED",
  ]),
  dryRun: true,
});

export function planOutboxDlqReplay(
  entries: readonly OutboxDeadLetterEntry[],
  nowMs: number,
  overrides: Partial<DlqReplayPolicy> = {},
): DlqReplayPlan {
  const policy: DlqReplayPolicy = {
    ...DEFAULT_DLQ_REPLAY_POLICY,
    ...overrides,
    maxBatchSize: Math.max(
      1,
      Math.min(200, Math.floor(overrides.maxBatchSize ?? DEFAULT_DLQ_REPLAY_POLICY.maxBatchSize)),
    ),
    maxBatchBytes: Math.max(
      1024,
      Math.floor(overrides.maxBatchBytes ?? DEFAULT_DLQ_REPLAY_POLICY.maxBatchBytes),
    ),
  };

  const allowedTypes = new Set(policy.allowedEventTypes);
  const blockedErrors = new Set(
    policy.nonReplayableErrorClasses.map((e) => e.toUpperCase()),
  );

  // Oldest dead letters first (FIFO recovery order)
  const ordered = [...entries].sort((a, b) => {
    if (a.deadLetteredAtMs !== b.deadLetteredAtMs) {
      return a.deadLetteredAtMs - b.deadLetteredAtMs;
    }
    return a.id.localeCompare(b.id);
  });

  const selected: OutboxDeadLetterEntry[] = [];
  const skipped: DlqSkippedEntry[] = [];
  const skippedByReason: Record<DlqSkipReason, number> = {
    cooldown_not_elapsed: 0,
    poison_attempt_ceiling: 0,
    event_type_filtered: 0,
    non_replayable_error: 0,
    batch_count_cap: 0,
    batch_bytes_cap: 0,
  };

  let selectedTotalBytes = 0;

  for (const entry of ordered) {
    const skip = (reason: DlqSkipReason) => {
      skipped.push(
        Object.freeze({
          id: entry.id,
          eventType: entry.eventType,
          reason,
        }),
      );
      skippedByReason[reason] += 1;
    };

    if (allowedTypes.size > 0 && !allowedTypes.has(entry.eventType)) {
      skip("event_type_filtered");
      continue;
    }
    if (blockedErrors.has(entry.lastErrorClass.toUpperCase())) {
      skip("non_replayable_error");
      continue;
    }
    if (entry.attemptCount >= policy.poisonAttemptCeiling) {
      skip("poison_attempt_ceiling");
      continue;
    }
    if (nowMs - entry.deadLetteredAtMs < policy.minCooldownMs) {
      skip("cooldown_not_elapsed");
      continue;
    }
    if (selected.length >= policy.maxBatchSize) {
      skip("batch_count_cap");
      continue;
    }
    if (selectedTotalBytes + entry.payloadBytes > policy.maxBatchBytes) {
      skip("batch_bytes_cap");
      continue;
    }

    selected.push(entry);
    selectedTotalBytes += entry.payloadBytes;
  }

  return Object.freeze({
    plannedAtIso: new Date(nowMs).toISOString(),
    dryRun: policy.dryRun,
    totalInspected: entries.length,
    selectedForReplay: Object.freeze(selected),
    selectedTotalBytes,
    skipped: Object.freeze(skipped),
    skippedByReason: Object.freeze(skippedByReason),
  });
}

export function formatDlqReplayPlanMarkdown(plan: DlqReplayPlan): string {
  return [
    `# Outbox DLQ Replay Plan (${plan.plannedAtIso})`,
    "",
    `- Mode: **${plan.dryRun ? "DRY-RUN" : "EXECUTE"}**`,
    `- Inspected: ${plan.totalInspected}`,
    `- Selected for replay: ${plan.selectedForReplay.length} (${plan.selectedTotalBytes} bytes)`,
    `- Skipped: ${plan.skipped.length} (cooldown=${plan.skippedByReason.cooldown_not_elapsed}, poison=${plan.skippedByReason.poison_attempt_ceiling}, nonReplayable=${plan.skippedByReason.non_replayable_error}, batchCap=${plan.skippedByReason.batch_count_cap}, bytesCap=${plan.skippedByReason.batch_bytes_cap})`,
  ].join("\n");
}
