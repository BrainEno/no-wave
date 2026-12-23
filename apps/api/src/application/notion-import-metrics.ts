/**
 * Structured observability & Prometheus exposition for the durable Notion
 * import queue/worker (issue #331).
 *
 * Strictly emits aggregate counters, queue depths, and threshold evaluations
 * without leaking owner IDs, page IDs, lease tokens, or OAuth secrets.
 */

import type { DurableNotionJobState } from "../domain/notion-import-queue.ts";
import type { NotionWorkerMetrics } from "./notion-import-worker.ts";

export type NotionImportAlertThresholds = Readonly<{
  queuedBacklogWarn: number;
  queuedBacklogCritical: number;
  deadLetterWarn: number;
  deadLetterCritical: number;
  leaseLossWarn: number;
  stalledWorkerAgeMs: number;
}>;

export const DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS: NotionImportAlertThresholds = Object.freeze({
  queuedBacklogWarn: 25,
  queuedBacklogCritical: 100,
  deadLetterWarn: 1,
  deadLetterCritical: 5,
  leaseLossWarn: 3,
  stalledWorkerAgeMs: 120_000,
});

export type NotionImportAlertFinding = Readonly<{
  code:
    | "notion_queue_backlog_warn"
    | "notion_queue_backlog_critical"
    | "notion_dead_letter_warn"
    | "notion_dead_letter_critical"
    | "notion_lease_loss_warn"
    | "notion_worker_stalled";
  severity: "warning" | "critical";
  observed: number;
  threshold: number;
  summary: string;
}>;

export type NotionImportObservabilitySnapshot = Readonly<{
  capturedAtMs: number;
  queueDepth: Record<DurableNotionJobState, number>;
  counters: Readonly<{
    claimed: number;
    succeeded: number;
    retried: number;
    failed: number;
    deadLettered: number;
    leaseLost: number;
    itemsImported: number;
    itemsFailed: number;
    itemsSkipped: number;
  }>;
  workerLagMs: number | null;
  status: "healthy" | "degraded" | "critical";
  alerts: readonly NotionImportAlertFinding[];
}>;

export function buildNotionImportObservabilitySnapshot(
  metrics: NotionWorkerMetrics,
  nowMs: number,
  thresholds: NotionImportAlertThresholds = DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS,
): NotionImportObservabilitySnapshot {
  const alerts: NotionImportAlertFinding[] = [];
  const queued = metrics.queueDepth.queued;
  const deadLetter = metrics.queueDepth.dead_letter;

  if (queued >= thresholds.queuedBacklogCritical) {
    alerts.push({
      code: "notion_queue_backlog_critical",
      severity: "critical",
      observed: queued,
      threshold: thresholds.queuedBacklogCritical,
      summary: `Queued Notion import backlog reached ${queued} (critical >= ${thresholds.queuedBacklogCritical})`,
    });
  } else if (queued >= thresholds.queuedBacklogWarn) {
    alerts.push({
      code: "notion_queue_backlog_warn",
      severity: "warning",
      observed: queued,
      threshold: thresholds.queuedBacklogWarn,
      summary: `Queued Notion import backlog reached ${queued} (warn >= ${thresholds.queuedBacklogWarn})`,
    });
  }

  if (deadLetter >= thresholds.deadLetterCritical) {
    alerts.push({
      code: "notion_dead_letter_critical",
      severity: "critical",
      observed: deadLetter,
      threshold: thresholds.deadLetterCritical,
      summary: `Dead-letter Notion import jobs reached ${deadLetter} (critical >= ${thresholds.deadLetterCritical})`,
    });
  } else if (deadLetter >= thresholds.deadLetterWarn) {
    alerts.push({
      code: "notion_dead_letter_warn",
      severity: "warning",
      observed: deadLetter,
      threshold: thresholds.deadLetterWarn,
      summary: `Dead-letter Notion import jobs reached ${deadLetter} (warn >= ${thresholds.deadLetterWarn})`,
    });
  }

  if (metrics.leaseLost >= thresholds.leaseLossWarn) {
    alerts.push({
      code: "notion_lease_loss_warn",
      severity: "warning",
      observed: metrics.leaseLost,
      threshold: thresholds.leaseLossWarn,
      summary: `Notion import worker observed ${metrics.leaseLost} lease losses (warn >= ${thresholds.leaseLossWarn})`,
    });
  }

  const workerLagMs =
    metrics.lastRunAt === null ? null : Math.max(0, nowMs - metrics.lastRunAt);
  if (
    queued > 0 &&
    workerLagMs !== null &&
    workerLagMs >= thresholds.stalledWorkerAgeMs
  ) {
    alerts.push({
      code: "notion_worker_stalled",
      severity: "critical",
      observed: workerLagMs,
      threshold: thresholds.stalledWorkerAgeMs,
      summary: `Worker has not polled for ${workerLagMs}ms while ${queued} job(s) remain queued`,
    });
  }

  const status: "healthy" | "degraded" | "critical" = alerts.some(
    (a) => a.severity === "critical",
  )
    ? "critical"
    : alerts.length > 0
      ? "degraded"
      : "healthy";

  return Object.freeze({
    capturedAtMs: nowMs,
    queueDepth: { ...metrics.queueDepth },
    counters: Object.freeze({
      claimed: metrics.claimed,
      succeeded: metrics.succeeded,
      retried: metrics.retried,
      failed: metrics.failed,
      deadLettered: metrics.deadLettered,
      leaseLost: metrics.leaseLost,
      itemsImported: metrics.itemsImported,
      itemsFailed: metrics.itemsFailed,
      itemsSkipped: metrics.itemsSkipped,
    }),
    workerLagMs,
    status,
    alerts: Object.freeze(alerts),
  });
}

/**
 * Renders a Prometheus text exposition payload (v0.0.4) for scraping.
 */
export function formatNotionImportPrometheusMetrics(
  snapshot: NotionImportObservabilitySnapshot,
): string {
  const lines: string[] = [
    "# HELP no_wave_notion_import_jobs_depth Current number of Notion import jobs by state.",
    "# TYPE no_wave_notion_import_jobs_depth gauge",
  ];
  const states: DurableNotionJobState[] = [
    "queued",
    "running",
    "succeeded",
    "failed",
    "dead_letter",
    "cancelled",
  ];
  for (const state of states) {
    lines.push(`no_wave_notion_import_jobs_depth{state="${state}"} ${snapshot.queueDepth[state]}`);
  }
  lines.push(
    "# HELP no_wave_notion_import_worker_events_total Cumulative Notion import worker job outcomes.",
    "# TYPE no_wave_notion_import_worker_events_total counter",
    `no_wave_notion_import_worker_events_total{event="claimed"} ${snapshot.counters.claimed}`,
    `no_wave_notion_import_worker_events_total{event="succeeded"} ${snapshot.counters.succeeded}`,
    `no_wave_notion_import_worker_events_total{event="retried"} ${snapshot.counters.retried}`,
    `no_wave_notion_import_worker_events_total{event="failed"} ${snapshot.counters.failed}`,
    `no_wave_notion_import_worker_events_total{event="dead_letter"} ${snapshot.counters.deadLettered}`,
    `no_wave_notion_import_worker_events_total{event="lease_lost"} ${snapshot.counters.leaseLost}`,
    "# HELP no_wave_notion_import_items_total Cumulative Notion import page item outcomes.",
    "# TYPE no_wave_notion_import_items_total counter",
    `no_wave_notion_import_items_total{outcome="imported"} ${snapshot.counters.itemsImported}`,
    `no_wave_notion_import_items_total{outcome="failed"} ${snapshot.counters.itemsFailed}`,
    `no_wave_notion_import_items_total{outcome="skipped"} ${snapshot.counters.itemsSkipped}`,
  );
  if (snapshot.workerLagMs !== null) {
    lines.push(
      "# HELP no_wave_notion_import_worker_lag_ms Milliseconds since last worker poll.",
      "# TYPE no_wave_notion_import_worker_lag_ms gauge",
      `no_wave_notion_import_worker_lag_ms ${snapshot.workerLagMs}`,
    );
  }
  return `${lines.join("\n")}\n`;
}
