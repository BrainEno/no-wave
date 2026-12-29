import {
  executeNextNotionJob,
  type NotionJobImageCopier,
  type NotionJobService,
} from "./notion-job-service.ts";
import type { NotionImportDeps } from "./notion-import.ts";
import type { NotionJobsPersistencePort } from "./notion-durable-jobs.ts";
import {
  buildNotionBacklogObservabilitySnapshot,
  buildUnavailableNotionObservabilitySnapshot,
  formatNotionImportPrometheusMetrics,
  type NotionImportObservabilitySnapshot,
  type NotionImportWorkerRuntimeMetrics,
} from "./notion-import-metrics.ts";
import type { NotionWorkerRuntimeSettings } from "../infrastructure/notion-job-settings.ts";
import { safeErrorClass, type BackgroundFailureReporter } from "./background-tasks.ts";

export type NotionImportWorkerLogEvent = {
  level: "info" | "warn" | "error";
  event: string;
  [key: string]: string | number | boolean | null;
};

export type NotionImportWorkerOptions = {
  jobs: NotionJobService;
  store: NotionJobsPersistencePort;
  deps: NotionImportDeps;
  settings: NotionWorkerRuntimeSettings;
  copyImage?: NotionJobImageCopier;
  logger?: (entry: NotionImportWorkerLogEvent) => void;
  onBackgroundFailure?: BackgroundFailureReporter;
  metricsCacheMs?: number;
  metricsTimeoutMs?: number;
};

/**
 * Durable in-process Notion import worker runtime.
 *
 * Uses bounded self-scheduling async loops (never naive `setInterval`),
 * wake-on-enqueue signaling, exponential backoff on database outage, periodic
 * lease-expiry sweeps, and cooperative graceful shutdown that releases in-flight
 * leases before persistence closes.
 */
export function createNotionImportWorker({
  jobs,
  store,
  deps,
  settings,
  copyImage,
  logger = () => {},
  onBackgroundFailure,
  metricsCacheMs = 2_000,
  metricsTimeoutMs = 1_500,
}: NotionImportWorkerOptions) {
  let state: NotionImportWorkerRuntimeMetrics["workerState"] = "idle";
  let activeWorkers = 0;
  let inflightJobs = 0;
  let succeededTotal = 0;
  let failedTotal = 0;
  let retriedTotal = 0;
  let deadLetteredTotal = 0;
  let leaseExpirationsTotal = 0;
  let leaseRecoveriesTotal = 0;
  let abnormalExitsTotal = 0;
  let executionLatencyCount = 0;
  let executionLatencySumMs = 0;
  let executionLatencyMaxMs = 0;
  let endToEndLatencyCount = 0;
  let endToEndLatencySumMs = 0;
  let endToEndLatencyMaxMs = 0;

  let stopping = false;
  let crashed = false;
  let stopPromise: Promise<void> | null = null;
  let abortController = new AbortController();
  const loopPromises: Promise<void>[] = [];
  const waiters = new Set<() => void>();
  let lastSweepAt = 0;

  // Coalesced non-blocking metrics collector state.
  let cachedSnapshot: NotionImportObservabilitySnapshot | null = null;
  let cachedAtMs = 0;
  let inflightMetricsRead: Promise<NotionImportObservabilitySnapshot> | null = null;
  let telemetryCollectionFailures = 0;

  function wakeAll(): void {
    for (const resolve of [...waiters]) {
      waiters.delete(resolve);
      resolve();
    }
  }

  function waitForDelayOrWake(ms: number): Promise<void> {
    if (stopping) return Promise.resolve();
    return new Promise<void>(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(10, ms));
      timer.unref();
      waiters.add(done);
    });
  }

  async function maybeSweep(): Promise<void> {
    const now = Date.now();
    if (now - lastSweepAt < settings.sweepIntervalMs) return;
    // lastSweepAt is updated only after a successful sweep so transient failures retry next loop.
    const swept = await store.sweepNotionImportJobs();
    lastSweepAt = now;
    if (swept.expiredLeases > 0) leaseExpirationsTotal += swept.expiredLeases;
    if (swept.recoveredLeases > 0) leaseRecoveriesTotal += swept.recoveredLeases;
    if (swept.deadLetteredLeases > 0) deadLetteredTotal += swept.deadLetteredLeases;
    if (swept.recoveredLeases > 0 || swept.deadLetteredLeases > 0) {
      logger({
        level: swept.deadLetteredLeases > 0 ? "warn" : "info",
        event: "notion_import_leases_swept",
        expiredLeases: swept.expiredLeases,
        recoveredLeases: swept.recoveredLeases,
        deadLetteredLeases: swept.deadLetteredLeases,
        interruptedLeases: swept.interruptedLeases,
      });
    }
  }

  async function runSlot(slotIndex: number): Promise<void> {
    activeWorkers += 1;
    let consecutiveErrors = 0;
    try {
      while (!stopping) {
        try {
          await maybeSweep();
          if (stopping) break;
          inflightJobs += 1;
          let processed = false;
          try {
            processed = await executeNextNotionJob({
              jobs,
              store,
              deps,
              copyImage,
              signal: abortController.signal,
              leaseMs: settings.leaseMs,
              backoffBaseMs: settings.backoffBaseMs,
              backoffMaxMs: settings.backoffMaxMs,
              onMetrics: sample => {
                executionLatencyCount += 1;
                executionLatencySumMs += sample.executionDurationMs;
                if (sample.executionDurationMs > executionLatencyMaxMs) {
                  executionLatencyMaxMs = sample.executionDurationMs;
                }
                if (sample.outcome === "succeeded") {
                  succeededTotal += 1;
                  endToEndLatencyCount += 1;
                  endToEndLatencySumMs += sample.endToEndDurationMs;
                  if (sample.endToEndDurationMs > endToEndLatencyMaxMs) {
                    endToEndLatencyMaxMs = sample.endToEndDurationMs;
                  }
                } else if (sample.retried || sample.outcome === "requeued") {
                  retriedTotal += 1;
                } else if (sample.deadLettered || sample.outcome === "dead_letter") {
                  deadLetteredTotal += 1;
                } else if (sample.outcome === "failed" || sample.outcome === "interrupted") {
                  failedTotal += 1;
                }
                cachedSnapshot = null;
                cachedAtMs = 0;
              },
            });
          } finally {
            inflightJobs = Math.max(0, inflightJobs - 1);
          }
          consecutiveErrors = 0;
          if (!processed) {
            await waitForDelayOrWake(settings.pollIntervalMs);
          }
        } catch (error) {
          consecutiveErrors += 1;
          const errorName = safeErrorClass(error);
          try { onBackgroundFailure?.({ task: "notion_import_worker", errorName, failed: 1 }); } catch { /* isolate observer failures from retry handling */ }
          try {
            logger({
              level: "error",
              event: "notion_import_worker_slot_error",
              slotIndex,
              consecutiveErrors,
              errorName,
            });
          } catch { /* isolate logger failures from retry handling */ }
          if (stopping) break;
          const delayMs = Math.min(
            settings.backoffMaxMs,
            settings.backoffBaseMs * Math.pow(2, Math.min(6, consecutiveErrors - 1)),
          );
          await waitForDelayOrWake(delayMs);
        }
      }
    } catch (fatal) {
      abnormalExitsTotal += 1;
      crashed = true;
      state = "crashed";
      logger({
        level: "error",
        event: "notion_import_worker_abnormal_exit",
        slotIndex,
        errorName: safeErrorClass(fatal),
      });
    } finally {
      activeWorkers = Math.max(0, activeWorkers - 1);
    }
  }

  function runtimeMetrics(): NotionImportWorkerRuntimeMetrics {
    return Object.freeze({
      workerState: state,
      activeWorkers,
      inflightJobs,
      succeededTotal,
      failedTotal,
      retriedTotal,
      deadLetteredTotal,
      leaseExpirationsTotal,
      leaseRecoveriesTotal,
      abnormalExitsTotal,
      executionLatencyCount,
      executionLatencySumMs,
      executionLatencyMaxMs,
      endToEndLatencyCount,
      endToEndLatencySumMs,
      endToEndLatencyMaxMs,
    });
  }

  function start(): void {
    if (state === "running") return;
    stopping = false;
    crashed = false;
    stopPromise = null;
    abortController = new AbortController();
    state = "running";
    lastSweepAt = 0;
    loopPromises.length = 0;
    for (let i = 0; i < settings.concurrency; i++) {
      loopPromises.push(runSlot(i));
    }
    logger({
      level: "info",
      event: "notion_import_worker_started",
      concurrency: settings.concurrency,
      leaseMs: settings.leaseMs,
      maxAttempts: settings.maxAttempts,
    });
  }

  function notify(): void {
    if (state === "running" && !stopping) wakeAll();
  }

  async function stop({ forceAbort = false }: { forceAbort?: boolean } = {}): Promise<void> {
    if (state === "idle" || state === "stopped") return;
    if (stopPromise) return stopPromise;
    stopping = true;
    state = "stopping";
    wakeAll();
    stopPromise = (async () => {
      if (forceAbort) {
        abortController.abort();
      } else if (inflightJobs > 0) {
        const graceTimer = setTimeout(() => {
          abortController.abort();
        }, settings.shutdownGraceMs);
        graceTimer.unref();
        try {
          await Promise.allSettled(loopPromises);
        } finally {
          clearTimeout(graceTimer);
        }
      }
      await Promise.allSettled(loopPromises);
      if (!crashed) state = "stopped";
      logger({
        level: "info",
        event: "notion_import_worker_stopped",
        succeededTotal,
        failedTotal,
        retriedTotal,
        deadLetteredTotal,
      });
    })();
    return stopPromise;
  }

  async function collectObservabilitySnapshot({ forceFresh = false }: { forceFresh?: boolean } = {}): Promise<NotionImportObservabilitySnapshot> {
    const now = Date.now();
    if (!forceFresh && cachedSnapshot && now - cachedAtMs < metricsCacheMs) {
      return cachedSnapshot;
    }
    if (inflightMetricsRead) return inflightMetricsRead;
    inflightMetricsRead = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const backlog = await Promise.race([
          Promise.resolve().then(() => store.notionImportJobBacklog()),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Notion metrics read timed out.")), metricsTimeoutMs);
            timer.unref();
          }),
        ]);
        const snapshot = buildNotionBacklogObservabilitySnapshot(
          backlog,
          Date.now(),
          undefined,
          runtimeMetrics(),
          telemetryCollectionFailures,
        );
        cachedSnapshot = snapshot;
        cachedAtMs = Date.now();
        return snapshot;
      } catch {
        telemetryCollectionFailures += 1;
        const unavailable = buildUnavailableNotionObservabilitySnapshot({
          nowMs: Date.now(),
          worker: runtimeMetrics(),
          telemetryCollectionFailures,
        });
        cachedSnapshot = unavailable;
        cachedAtMs = Date.now();
        return unavailable;
      } finally {
        if (timer) clearTimeout(timer);
        inflightMetricsRead = null;
      }
    })();
    return inflightMetricsRead;
  }

  async function renderMetrics(): Promise<string> {
    const snapshot = await collectObservabilitySnapshot();
    return formatNotionImportPrometheusMetrics(snapshot);
  }

  return Object.freeze({
    start,
    stop,
    notify,
    snapshot: runtimeMetrics,
    collectObservabilitySnapshot,
    renderMetrics,
  });
}

export type NotionImportWorker = ReturnType<typeof createNotionImportWorker>;
