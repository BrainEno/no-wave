import {
  DEFAULT_NOTION_RETRY_POLICY,
  isRetryableNotionFailure,
  type DurableNotionImportItem,
  type DurableNotionImportJob,
  type DurableNotionJobState,
  type NotionImportFailureCode,
} from "../domain/notion-import-queue.ts";
import type { NotionImportJobStore } from "../persistence/notion-import-job-store.ts";

/**
 * Durable Notion import background worker (issue #331).
 *
 * Processes one claimed job at a time with:
 *  - Resume-from-checkpoint semantics: only `pending` items execute, so a
 *    second worker taking over after a crash never double-imports finished pages.
 *  - Optimistic concurrency + lease fencing: if `recordItemOutcome` or
 *    `renewLease` returns `null`, the worker immediately yields.
 *  - Retryable vs. terminal error classification: transient errors schedule
 *    exponential backoff retries (transitioning to `dead_letter` once
 *    `maxAttempts` is exhausted), while permanent errors fail cleanly.
 */

export type NotionPageImportOutcome =
  | { kind: "imported"; articleId: string }
  | { kind: "skipped" }
  | { kind: "failed"; code: NotionImportFailureCode; retryable?: boolean };

export type NotionPageImporter = (
  item: DurableNotionImportItem,
  context: {
    jobId: string;
    ownerId: string;
    attempt: number;
    signal?: AbortSignal;
  },
) => Promise<NotionPageImportOutcome>;

export type NotionWorkerMetrics = {
  claimed: number;
  succeeded: number;
  retried: number;
  failed: number;
  deadLettered: number;
  leaseLost: number;
  itemsImported: number;
  itemsFailed: number;
  itemsSkipped: number;
  lastRunAt: number | null;
  queueDepth: Record<DurableNotionJobState, number>;
};

export type NotionWorkerRunResult =
  | { kind: "idle" }
  | { kind: "succeeded"; jobId: string; imported: number; failed: number }
  | { kind: "retried"; jobId: string; errorCode: NotionImportFailureCode; nextRunAt: number }
  | { kind: "failed"; jobId: string; errorCode: NotionImportFailureCode }
  | { kind: "dead_letter"; jobId: string; errorCode: NotionImportFailureCode }
  | { kind: "lease_lost"; jobId: string };

export type NotionImportWorkerOptions = {
  store: NotionImportJobStore;
  importer: NotionPageImporter;
  now?: () => number;
  leaseMs?: number;
  leaseRenewThresholdMs?: number;
  pollIntervalMs?: number;
  jitterRatio?: () => number;
  onLog?: (event: {
    level: "info" | "warn" | "error";
    event: string;
    jobId?: string;
    code?: NotionImportFailureCode;
  }) => void;
};

/**
 * Maps an unexpected thrown error into a closed `NotionImportFailureCode`.
 * Never leaks raw error messages or tokens into durable storage.
 */
export function classifyNotionImportError(error: unknown): NotionImportFailureCode {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    const status = (error as { status?: unknown }).status;
    if (status === 429 || code === "RATE_LIMITED") return "rate_limited";
    if (status === 401 || status === 403 || code === "UNAUTHORIZED") return "unauthorized_token";
    if (status === 404 || code === "OBJECT_NOT_FOUND") return "page_not_found";
    if (status === 413 || code === "PAYLOAD_TOO_LARGE") return "payload_too_large";
    if (status === 502 || status === 503 || status === 504) return "upstream_unavailable";
    if (code === "ETIMEDOUT" || code === "ABORT_ERR" || code === "UND_ERR_CONNECT_TIMEOUT") {
      return "upstream_timeout";
    }
    if (code === "ECONNRESET" || code === "ECONNREFUSED" || code === "ENOTFOUND") {
      return "network_error";
    }
  }
  return "internal_error";
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class NotionImportWorker {
  private readonly store: NotionImportJobStore;
  private readonly importer: NotionPageImporter;
  private readonly now: () => number;
  private readonly leaseMs: number;
  private readonly leaseRenewThresholdMs: number;
  private readonly pollIntervalMs: number;
  private readonly jitterRatio: () => number;
  private readonly onLog?: NotionImportWorkerOptions["onLog"];

  private claimed = 0;
  private succeeded = 0;
  private retried = 0;
  private failed = 0;
  private deadLettered = 0;
  private leaseLost = 0;
  private itemsImported = 0;
  private itemsFailed = 0;
  private itemsSkipped = 0;
  private lastRunAt: number | null = null;
  private runningLoop: Promise<void> | null = null;

  constructor(options: NotionImportWorkerOptions) {
    this.store = options.store;
    this.importer = options.importer;
    this.now = options.now ?? (() => Date.now());
    this.leaseMs = options.leaseMs ?? DEFAULT_NOTION_RETRY_POLICY.leaseDurationMs;
    this.leaseRenewThresholdMs =
      options.leaseRenewThresholdMs ?? Math.max(1_000, Math.floor(this.leaseMs / 3));
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.jitterRatio = options.jitterRatio ?? (() => 0);
    this.onLog = options.onLog;
  }

  /**
   * Claim and process at most one runnable job.
   * Safe to invoke from cron, tests, or the continuous polling loop.
   */
  async runOnce(signal?: AbortSignal): Promise<NotionWorkerRunResult> {
    const startMs = this.now();
    this.lastRunAt = startMs;

    const claimed = this.store.claimNextRunnable(startMs, this.leaseMs);
    if (!claimed) return { kind: "idle" };

    this.claimed += 1;
    let currentJob: DurableNotionImportJob = claimed.job;
    const leaseToken = currentJob.leaseToken;
    if (!leaseToken) {
      this.leaseLost += 1;
      return { kind: "lease_lost", jobId: currentJob.id };
    }

    this.onLog?.({ level: "info", event: "notion_import.claimed", jobId: currentJob.id });

    let terminalItemError: NotionImportFailureCode | null = null;
    let retryableError: NotionImportFailureCode | null = null;

    for (const item of claimed.items) {
      // Checkpoint resume: skip items already persisted by a prior attempt.
      if (item.state !== "pending") continue;

      if (signal?.aborted) {
        // Graceful shutdown: release by letting lease expire or rescheduling immediately.
        const rescheduled = this.store.scheduleRetry(
          currentJob.id,
          leaseToken,
          currentJob.version,
          this.now(),
          "lease_lost",
          0,
        );
        if (!rescheduled) {
          this.leaseLost += 1;
          return { kind: "lease_lost", jobId: currentJob.id };
        }
        if (rescheduled.state === "dead_letter") {
          this.deadLettered += 1;
          return { kind: "dead_letter", jobId: currentJob.id, errorCode: "lease_lost" };
        }
        this.retried += 1;
        return {
          kind: "retried",
          jobId: currentJob.id,
          errorCode: "lease_lost",
          nextRunAt: rescheduled.nextRunAt,
        };
      }

      // Renew lease proactively if approaching expiry before invoking importer.
      const beforeItemMs = this.now();
      if (
        currentJob.leaseExpiresAt !== null &&
        currentJob.leaseExpiresAt - beforeItemMs <= this.leaseRenewThresholdMs
      ) {
        const renewed = this.store.renewLease(
          currentJob.id,
          leaseToken,
          currentJob.version,
          beforeItemMs,
          this.leaseMs,
        );
        if (!renewed) {
          this.leaseLost += 1;
          this.onLog?.({
            level: "warn",
            event: "notion_import.lease_lost",
            jobId: currentJob.id,
            code: "lease_lost",
          });
          return { kind: "lease_lost", jobId: currentJob.id };
        }
        currentJob = renewed;
      }

      let outcome: NotionPageImportOutcome;
      try {
        outcome = await this.importer(item, {
          jobId: currentJob.id,
          ownerId: currentJob.ownerId,
          attempt: currentJob.attempts,
          signal,
        });
      } catch (error) {
        const code = classifyNotionImportError(error);
        outcome = {
          kind: "failed",
          code,
          retryable: isRetryableNotionFailure(code),
        };
      }

      const afterItemMs = this.now();

      if (outcome.kind === "failed") {
        const shouldRetry =
          outcome.retryable ?? isRetryableNotionFailure(outcome.code);
        if (shouldRetry) {
          // Transient error: leave item `pending` so the next attempt resumes from it.
          retryableError = outcome.code;
          break;
        }

        // Permanent per-item error: record failure on this item and keep processing remaining items,
        // unless the token itself is unauthorized (fail fast for the whole job).
        const updated = this.store.recordItemOutcome({
          jobId: currentJob.id,
          seq: item.seq,
          leaseToken,
          expectedVersion: currentJob.version,
          nowMs: afterItemMs,
          leaseMs: this.leaseMs,
          state: "failed",
          failureCode: outcome.code,
        });
        if (!updated) {
          this.leaseLost += 1;
          return { kind: "lease_lost", jobId: currentJob.id };
        }
        currentJob = updated;
        this.itemsFailed += 1;
        terminalItemError = outcome.code;

        if (outcome.code === "unauthorized_token") {
          break;
        }
        continue;
      }

      const updated = this.store.recordItemOutcome({
        jobId: currentJob.id,
        seq: item.seq,
        leaseToken,
        expectedVersion: currentJob.version,
        nowMs: afterItemMs,
        leaseMs: this.leaseMs,
        state: outcome.kind === "imported" ? "imported" : "skipped",
        articleId: outcome.kind === "imported" ? outcome.articleId : null,
      });
      if (!updated) {
        this.leaseLost += 1;
        this.onLog?.({
          level: "warn",
          event: "notion_import.lease_lost",
          jobId: currentJob.id,
          code: "lease_lost",
        });
        return { kind: "lease_lost", jobId: currentJob.id };
      }
      currentJob = updated;
      if (outcome.kind === "imported") {
        this.itemsImported += 1;
      } else {
        this.itemsSkipped += 1;
      }
    }

    const finishMs = this.now();

    if (retryableError !== null) {
      const scheduled = this.store.scheduleRetry(
        currentJob.id,
        leaseToken,
        currentJob.version,
        finishMs,
        retryableError,
        this.jitterRatio(),
      );
      if (!scheduled) {
        this.leaseLost += 1;
        return { kind: "lease_lost", jobId: currentJob.id };
      }
      if (scheduled.state === "dead_letter") {
        this.deadLettered += 1;
        this.onLog?.({
          level: "error",
          event: "notion_import.dead_letter",
          jobId: currentJob.id,
          code: retryableError,
        });
        return {
          kind: "dead_letter",
          jobId: currentJob.id,
          errorCode: retryableError,
        };
      }
      this.retried += 1;
      this.onLog?.({
        level: "warn",
        event: "notion_import.retry_scheduled",
        jobId: currentJob.id,
        code: retryableError,
      });
      return {
        kind: "retried",
        jobId: currentJob.id,
        errorCode: retryableError,
        nextRunAt: scheduled.nextRunAt,
      };
    }

    if (terminalItemError !== null || currentJob.failed > 0) {
      const errorCode = terminalItemError ?? "internal_error";
      const completed = this.store.completeJob(
        currentJob.id,
        leaseToken,
        currentJob.version,
        finishMs,
        "failed",
        errorCode,
      );
      if (!completed) {
        this.leaseLost += 1;
        return { kind: "lease_lost", jobId: currentJob.id };
      }
      this.failed += 1;
      this.onLog?.({
        level: "warn",
        event: "notion_import.failed",
        jobId: currentJob.id,
        code: errorCode,
      });
      return { kind: "failed", jobId: currentJob.id, errorCode };
    }

    const completed = this.store.completeJob(
      currentJob.id,
      leaseToken,
      currentJob.version,
      finishMs,
      "succeeded",
      terminalItemError,
    );
    if (!completed) {
      this.leaseLost += 1;
      return { kind: "lease_lost", jobId: currentJob.id };
    }
    this.succeeded += 1;
    this.onLog?.({
      level: "info",
      event: "notion_import.succeeded",
      jobId: currentJob.id,
    });
    return {
      kind: "succeeded",
      jobId: currentJob.id,
      imported: completed.completed,
      failed: completed.failed,
    };
  }

  /**
   * Starts a continuous polling loop until `signal` aborts.
   * Calling `start()` while already running returns the active loop promise.
   */
  start(signal: AbortSignal): Promise<void> {
    if (this.runningLoop) return this.runningLoop;
    this.runningLoop = (async () => {
      try {
        while (!signal.aborted) {
          const result = await this.runOnce(signal);
          if (signal.aborted) break;
          if (result.kind === "idle") {
            await delayWithAbort(this.pollIntervalMs, signal);
          }
        }
      } finally {
        this.runningLoop = null;
      }
    })();
    return this.runningLoop;
  }

  getMetrics(): NotionWorkerMetrics {
    return {
      claimed: this.claimed,
      succeeded: this.succeeded,
      retried: this.retried,
      failed: this.failed,
      deadLettered: this.deadLettered,
      leaseLost: this.leaseLost,
      itemsImported: this.itemsImported,
      itemsFailed: this.itemsFailed,
      itemsSkipped: this.itemsSkipped,
      lastRunAt: this.lastRunAt,
      queueDepth: this.store.countByState(),
    };
  }
}
