import assert from "node:assert/strict";
import test from "node:test";
import { createNotionImportWorker } from "./notion-import-worker.ts";
import type { NotionImportDeps } from "./notion-import.ts";
import type { NotionJobBacklog, NotionJobsPersistencePort } from "./notion-durable-jobs.ts";
import type { NotionJobService } from "./notion-job-service.ts";
import type { NotionWorkerRuntimeSettings } from "../infrastructure/notion-job-settings.ts";

const SETTINGS: NotionWorkerRuntimeSettings = {
  enabled: true,
  concurrency: 1,
  pollIntervalMs: 15,
  sweepIntervalMs: 5_000,
  leaseMs: 1_000,
  maxAttempts: 3,
  backoffBaseMs: 15,
  backoffMaxMs: 60,
  shutdownGraceMs: 200,
};

const EMPTY_BACKLOG: NotionJobBacklog = {
  states: {
    queued: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    interrupted: 0,
    expired: 0,
    dead_letter: 0,
  },
  inputBytes: 0,
  oldestQueuedAgeMs: 0,
  longestRunningAgeMs: 0,
  overdueInputs: 0,
  overdueLeases: 0,
  overdueStatuses: 0,
};

function makeStubStore(overrides: Partial<NotionJobsPersistencePort> = {}): NotionJobsPersistencePort {
  return {
    sweepNotionImportJobs: async () => ({
      expiredInputs: 0,
      expiredLeases: 0,
      recoveredLeases: 0,
      deadLetteredLeases: 0,
      interruptedLeases: 0,
      expiredStatuses: 0,
    }),
    claimNotionImportJob: async () => null,
    notionImportJobBacklog: async () => EMPTY_BACKLOG,
    ...overrides,
  } as NotionJobsPersistencePort;
}

const STUB_JOBS = {} as NotionJobService;
const STUB_DEPS = {} as NotionImportDeps;

async function waitFor(predicate: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

test("worker lifecycle start/stop are idempotent", async () => {
  const worker = createNotionImportWorker({
    jobs: STUB_JOBS,
    store: makeStubStore(),
    deps: STUB_DEPS,
    settings: SETTINGS,
  });

  assert.equal(worker.snapshot().workerState, "idle");
  worker.start();
  worker.start();
  assert.equal(worker.snapshot().workerState, "running");

  await Promise.all([worker.stop(), worker.stop()]);
  assert.equal(worker.snapshot().workerState, "stopped");
  assert.equal(worker.snapshot().activeWorkers, 0);
});

test("transient sweep failure retries on the next loop instead of waiting sweepIntervalMs", async () => {
  let sweepCalls = 0;
  const store = makeStubStore({
    sweepNotionImportJobs: async () => {
      sweepCalls += 1;
      if (sweepCalls === 1) {
        throw new Error("transient sqlite busy");
      }
      return {
        expiredInputs: 0,
        expiredLeases: 1,
        recoveredLeases: 1,
        deadLetteredLeases: 0,
        interruptedLeases: 0,
        expiredStatuses: 0,
      };
    },
  });

  const worker = createNotionImportWorker({
    jobs: STUB_JOBS,
    store,
    deps: STUB_DEPS,
    settings: SETTINGS,
  });

  worker.start();
  try {
    await waitFor(() => sweepCalls >= 2, 1_000);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const snap = worker.snapshot();
    assert.equal(sweepCalls, 2, "successful retry should then respect sweepIntervalMs");
    assert.equal(snap.leaseExpirationsTotal, 1);
    assert.equal(snap.leaseRecoveriesTotal, 1);
  } finally {
    await worker.stop();
  }
});

test("throwing observer and logger inside slot error handler do not crash the worker", async () => {
  let sweepCalls = 0;
  const store = makeStubStore({
    sweepNotionImportJobs: async () => {
      sweepCalls += 1;
      throw new Error("db down");
    },
  });

  const worker = createNotionImportWorker({
    jobs: STUB_JOBS,
    store,
    deps: STUB_DEPS,
    settings: SETTINGS,
    onBackgroundFailure: () => {
      throw new Error("observer boom");
    },
    logger: (entry) => {
      if (entry.event === "notion_import_worker_slot_error") {
        throw new Error("logger boom");
      }
    },
  });

  worker.start();
  try {
    await waitFor(() => sweepCalls >= 2, 1_000);
    const snap = worker.snapshot();
    assert.equal(snap.workerState, "running");
    assert.equal(snap.abnormalExitsTotal, 0);
  } finally {
    await worker.stop();
  }
});

test("collectObservabilitySnapshot caches, coalesces, and surfaces unavailable telemetry distinctly", async () => {
  let reads = 0;
  let shouldFail = false;
  const store = makeStubStore({
    notionImportJobBacklog: async () => {
      reads += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (shouldFail) throw new Error("metrics db offline");
      return {
        ...EMPTY_BACKLOG,
        states: { ...EMPTY_BACKLOG.states, queued: 3 },
      };
    },
  });

  const worker = createNotionImportWorker({
    jobs: STUB_JOBS,
    store,
    deps: STUB_DEPS,
    settings: SETTINGS,
    metricsCacheMs: 5_000,
    metricsTimeoutMs: 500,
  });

  const [s1, s2] = await Promise.all([
    worker.collectObservabilitySnapshot(),
    worker.collectObservabilitySnapshot(),
  ]);
  assert.equal(reads, 1, "concurrent scrapes must coalesce into one DB read");
  assert.equal(s1.telemetryAvailable, true);
  assert.equal(s1.states.queued, 3);
  assert.equal(s2.states.queued, 3);

  const prom = await worker.renderMetrics();
  assert.equal(reads, 1, "cached snapshot should be reused within metricsCacheMs");
  assert.match(prom, /no_wave_notion_import_telemetry_available 1/);
  assert.match(prom, /no_wave_notion_import_jobs_depth\{state="queued"\} 3/);

  shouldFail = true;
  const unavailable = await worker.collectObservabilitySnapshot({ forceFresh: true });
  assert.equal(unavailable.telemetryAvailable, false);
  assert.equal(unavailable.telemetryCollectionFailures, 1);
  assert.equal(unavailable.status, "degraded");
  assert.ok(unavailable.alerts.some((a) => a.code === "notion_telemetry_unavailable"));
});
