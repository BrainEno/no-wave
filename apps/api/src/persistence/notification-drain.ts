import { createPersistenceRuntime } from "../infrastructure/persistence-runtime.ts";
import { runOutboxDrain } from "./outbox-drain.ts";
import { resolveOutboxRetryPolicy } from "./outbox-retry-policy.ts";
import { createOutboxDelivery } from "./outbox-delivery.ts";

/**
 * One-shot notification outbox drain.
 *
 *     pnpm --filter @no-wave/api drain:notifications
 *
 * This is the cardless hosted delivery path: an external scheduler (a scheduled
 * GitHub Action, cron-job.org, or any cron on a machine that can reach the
 * database) starts this process, it drains what is due and exits. There is no
 * long-lived worker to pay for and no public HTTP endpoint to protect, so no
 * drain secret has to exist in the Web app's environment.
 *
 * Safety comes from the outbox, not from the process being unique: events are
 * claimed under a lease and marked delivered by lease token, so an overlapping
 * drain (or a slow previous invocation, or the long-lived worker) cannot
 * double-deliver an event it no longer owns. Consumers still deduplicate by
 * `eventKey`, because delivery remains at-least-once.
 *
 * Every setting is validated and bounded before the pool is opened, and the
 * invocation is bounded again by a wall-clock deadline and a batch cap, so a
 * 0.1-CPU instance cannot be pinned by a backlog.
 */

function integerSetting(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

const batchLimit = integerSetting("OUTBOX_BATCH_LIMIT", 25, 1, 100);
const leaseSeconds = integerSetting("OUTBOX_LEASE_SECONDS", 60, 1, 3600);
const retryPolicy = resolveOutboxRetryPolicy({
  retryDelaySeconds: integerSetting("OUTBOX_RETRY_DELAY_SECONDS", 30, 1, 86400),
  maxRetryDelaySeconds: integerSetting("OUTBOX_MAX_RETRY_DELAY_SECONDS", 86400, 1, 86400),
  maxAttempts: integerSetting("OUTBOX_MAX_ATTEMPTS", 8, 1, 100),
});
const deadlineMs = integerSetting("OUTBOX_DRAIN_DEADLINE_MS", 10_000, 1, 600_000);
const maxBatches = integerSetting("OUTBOX_DRAIN_MAX_BATCHES", 20, 1, 1000);

function writeDrainLog(level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    component: "notification-drain",
    event,
    ...fields,
  }) + "\n";
  if (level === "warn" || level === "error") process.stderr.write(line);
  else process.stdout.write(line);
}

async function runDrain() {
  // Runs against whatever provider the API writes with, not PostgreSQL
  // specifically: the outbox is written by both adapters and SQLite is the
  // default, so requiring DATABASE_URL here meant a default deployment queued
  // message notifications that no scheduled drain could ever deliver.
  const runtime = await createPersistenceRuntime({ env: process.env });
  const store = runtime.adapter;
  try {
    await store.health();
    const deliver = createOutboxDelivery({
      store,
      env: process.env,
      onIdentityMailDelivery: observation => writeDrainLog(
        observation.outcome === "failed" ? "error" : "info",
        observation.outcome === "sent" ? "identity_mail_delivered" :
          observation.outcome === "skipped" ? "identity_mail_skipped" : "identity_mail_failed",
        {
          ...(observation.eventId ? { eventId: observation.eventId } : {}),
          purpose: observation.purpose,
          durationMs: Math.round(observation.durationMs),
          ...(observation.code ? { code: observation.code } : {}),
          ...(observation.errorName ? { errorName: observation.errorName } : {}),
        },
      ),
      // ADR 0071: the deactivation receipt is logged under its own event
      // names. It is not identity mail — it carries no credential — and an
      // operator reading the log has to be able to tell the two apart.
      onAccountLifecycleReceipt: observation => writeDrainLog(
        observation.outcome === "failed" ? "error" : "info",
        observation.outcome === "sent" ? "account_lifecycle_receipt_delivered" :
          observation.outcome === "skipped" ? "account_lifecycle_receipt_skipped" : "account_lifecycle_receipt_failed",
        {
          ...(observation.eventId ? { eventId: observation.eventId } : {}),
          durationMs: Math.round(observation.durationMs),
          ...(observation.code ? { code: observation.code } : {}),
          ...(observation.errorName ? { errorName: observation.errorName } : {}),
        },
      ),
    });

    writeDrainLog("info", "outbox_drain_started", {
      provider: runtime.provider,
      batchLimit, leaseSeconds, ...retryPolicy, deadlineMs, maxBatches,
    });
    const result = await runOutboxDrain({
      store,
      deliver,
      batchLimit,
      leaseSeconds,
      ...retryPolicy,
      deadlineMs,
      maxBatches,
      onDeliveryFailure: (failure) => writeDrainLog(
        failure.retryScheduled && !failure.retryScheduleErrorName ? "warn" : "error",
        "outbox_event_failed",
        failure,
      ),
    });

    if (result.errorName) {
      writeDrainLog("error", "outbox_drain_failed", result);
    } else {
      writeDrainLog(result.failed > 0 ? "warn" : "info", "outbox_drain_completed", result);
    }
    return result.errorName === null;
  } finally {
    await runtime.close();
  }
}

runDrain().then(
  (ok) => {
    process.exitCode = ok ? 0 : 1;
  },
  (error) => {
    // Driver messages can contain connection strings and SQL details: log the
    // class only, and exit non-zero so the scheduler records the failure.
    writeDrainLog("error", "outbox_drain_failed_to_start", {
      errorName: error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : "Error",
    });
    process.exitCode = 1;
  },
);
