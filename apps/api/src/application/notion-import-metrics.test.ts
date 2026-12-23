import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NotionJobBacklog } from "./notion-durable-jobs.ts";
import {
  buildNotionBacklogObservabilitySnapshot,
  formatNotionImportPrometheusMetrics,
} from "./notion-import-metrics.ts";

function emptyBacklog(
  overrides: Partial<NotionJobBacklog> = {},
): NotionJobBacklog {
  return {
    states: {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
      expired: 0,
      ...(overrides.states ?? {}),
    },
    inputBytes: overrides.inputBytes ?? 0,
    oldestQueuedAgeMs: overrides.oldestQueuedAgeMs ?? 0,
    overdueInputs: overrides.overdueInputs ?? 0,
    overdueLeases: overrides.overdueLeases ?? 0,
    overdueStatuses: overrides.overdueStatuses ?? 0,
  };
}

describe("notion-import-metrics", () => {
  it("reports healthy when backlog, interrupted jobs, and overdue leases are below thresholds", () => {
    const snap = buildNotionBacklogObservabilitySnapshot(
      emptyBacklog({
        states: {
          queued: 2,
          running: 1,
          succeeded: 10,
          failed: 0,
          cancelled: 0,
          interrupted: 0,
          expired: 0,
        },
        inputBytes: 4096,
        oldestQueuedAgeMs: 15_000,
      }),
      1_700_000_000_000,
    );
    assert.equal(snap.status, "healthy");
    assert.equal(snap.alerts.length, 0);
  });

  it("escalates to degraded on warning thresholds and critical on stalled queue or critical interrupted backlog", () => {
    const degraded = buildNotionBacklogObservabilitySnapshot(
      emptyBacklog({
        states: {
          queued: 30,
          running: 0,
          succeeded: 0,
          failed: 0,
          cancelled: 0,
          interrupted: 1,
          expired: 0,
        },
        overdueLeases: 1,
      }),
      1_700_000_000_000,
    );
    assert.equal(degraded.status, "degraded");
    assert.deepEqual(
      degraded.alerts.map((a) => a.code),
      [
        "notion_queue_backlog_warn",
        "notion_interrupted_warn",
        "notion_overdue_leases_warn",
      ],
    );

    const critical = buildNotionBacklogObservabilitySnapshot(
      emptyBacklog({
        states: {
          queued: 5,
          running: 0,
          succeeded: 0,
          failed: 0,
          cancelled: 0,
          interrupted: 6,
          expired: 0,
        },
        oldestQueuedAgeMs: 180_000,
      }),
      1_700_000_000_000,
    );
    assert.equal(critical.status, "critical");
    assert.ok(critical.alerts.some((a) => a.code === "notion_queue_stalled"));
    assert.ok(
      critical.alerts.some((a) => a.code === "notion_interrupted_critical"),
    );
  });

  it("formats aggregate Prometheus exposition without leaking private identifiers", () => {
    const snap = buildNotionBacklogObservabilitySnapshot(
      emptyBacklog({
        states: {
          queued: 3,
          running: 1,
          succeeded: 4,
          failed: 1,
          cancelled: 0,
          interrupted: 2,
          expired: 1,
        },
        inputBytes: 8192,
        oldestQueuedAgeMs: 42_000,
        overdueInputs: 1,
        overdueLeases: 1,
        overdueStatuses: 2,
      }),
      1_700_000_000_000,
    );
    const prom = formatNotionImportPrometheusMetrics(snap);
    assert.match(prom, /no_wave_notion_import_jobs_depth\{state="queued"\} 3/);
    assert.match(
      prom,
      /no_wave_notion_import_jobs_depth\{state="interrupted"\} 2/,
    );
    assert.match(prom, /no_wave_notion_import_input_bytes 8192/);
    assert.match(
      prom,
      /no_wave_notion_import_overdue_items\{kind="leases"\} 1/,
    );
    assert.doesNotMatch(prom, /ownerId|owner_id|leaseToken|lease_token|planToken/);
  });
});
