import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS,
  buildNotionImportObservabilitySnapshot,
  formatNotionImportPrometheusMetrics,
} from "./notion-import-metrics.ts";
import type { NotionWorkerMetrics } from "./notion-import-worker.ts";

function makeMetrics(overrides: Partial<NotionWorkerMetrics> = {}): NotionWorkerMetrics {
  return {
    claimed: 10,
    succeeded: 8,
    retried: 2,
    failed: 1,
    deadLettered: 0,
    leaseLost: 0,
    itemsImported: 24,
    itemsFailed: 1,
    itemsSkipped: 2,
    lastRunAt: 1_760_000_000_000,
    queueDepth: {
      queued: 3,
      running: 1,
      succeeded: 8,
      failed: 1,
      dead_letter: 0,
      cancelled: 0,
    },
    ...overrides,
  };
}

test("healthy metrics produce zero alerts and valid Prometheus exposition text", () => {
  const snapshot = buildNotionImportObservabilitySnapshot(
    makeMetrics(),
    1_760_000_005_000,
    DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS,
  );
  assert.equal(snapshot.status, "healthy");
  assert.equal(snapshot.alerts.length, 0);
  assert.equal(snapshot.workerLagMs, 5_000);

  const prom = formatNotionImportPrometheusMetrics(snapshot);
  assert.ok(prom.includes('no_wave_notion_import_jobs_depth{state="queued"} 3'));
  assert.ok(prom.includes('no_wave_notion_import_worker_events_total{event="succeeded"} 8'));
  assert.ok(prom.includes('no_wave_notion_import_items_total{outcome="imported"} 24'));
  assert.ok(prom.includes("no_wave_notion_import_worker_lag_ms 5000"));
});

test("degraded and critical thresholds fire accurate alerts for backlog, dead-letter, lease loss, and stall", () => {
  const degraded = buildNotionImportObservabilitySnapshot(
    makeMetrics({
      leaseLost: 3,
      queueDepth: {
        queued: 30,
        running: 1,
        succeeded: 8,
        failed: 0,
        dead_letter: 2,
        cancelled: 0,
      },
    }),
    1_760_000_010_000,
  );
  assert.equal(degraded.status, "degraded");
  const degradedCodes = degraded.alerts.map((a) => a.code);
  assert.ok(degradedCodes.includes("notion_queue_backlog_warn"));
  assert.ok(degradedCodes.includes("notion_dead_letter_warn"));
  assert.ok(degradedCodes.includes("notion_lease_loss_warn"));

  const critical = buildNotionImportObservabilitySnapshot(
    makeMetrics({
      lastRunAt: 1_760_000_000_000,
      queueDepth: {
        queued: 120,
        running: 0,
        succeeded: 8,
        failed: 0,
        dead_letter: 6,
        cancelled: 0,
      },
    }),
    1_760_000_200_000, // 200s lag > 120s stall threshold
  );
  assert.equal(critical.status, "critical");
  const criticalCodes = critical.alerts.map((a) => a.code);
  assert.ok(criticalCodes.includes("notion_queue_backlog_critical"));
  assert.ok(criticalCodes.includes("notion_dead_letter_critical"));
  assert.ok(criticalCodes.includes("notion_worker_stalled"));
});
