/**
 * Structured observability & Prometheus exposition for the production durable
 * Notion import queue (`NotionJobBacklog` from `store.notionImportJobBacklog()`).
 *
 * Strictly emits aggregate counters, queue depths, overdue lease/input gauges,
 * and threshold evaluations without leaking owner IDs, page IDs, lease tokens,
 * or encrypted payloads.
 */

import {
  NOTION_JOB_STATES,
  type NotionJobBacklog,
  type NotionJobState,
} from "./notion-durable-jobs.ts";

export type NotionImportAlertThresholds = Readonly<{
  queuedBacklogWarn: number;
  queuedBacklogCritical: number;
  interruptedWarn: number;
  interruptedCritical: number;
  overdueLeasesWarn: number;
  oldestQueuedAgeWarnMs: number;
}>;

export const DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS: NotionImportAlertThresholds =
  Object.freeze({
    queuedBacklogWarn: 25,
    queuedBacklogCritical: 100,
    interruptedWarn: 1,
    interruptedCritical: 5,
    overdueLeasesWarn: 1,
    oldestQueuedAgeWarnMs: 120_000,
  });

export type NotionImportAlertFinding = Readonly<{
  code:
    | "notion_queue_backlog_warn"
    | "notion_queue_backlog_critical"
    | "notion_interrupted_warn"
    | "notion_interrupted_critical"
    | "notion_overdue_leases_warn"
    | "notion_queue_stalled";
  severity: "warning" | "critical";
  observed: number;
  threshold: number;
  summary: string;
}>;

export type NotionImportObservabilitySnapshot = Readonly<{
  capturedAtMs: number;
  states: Readonly<Record<NotionJobState, number>>;
  inputBytes: number;
  oldestQueuedAgeMs: number;
  overdueInputs: number;
  overdueLeases: number;
  overdueStatuses: number;
  status: "healthy" | "degraded" | "critical";
  alerts: readonly NotionImportAlertFinding[];
}>;

export function buildNotionBacklogObservabilitySnapshot(
  backlog: NotionJobBacklog,
  nowMs: number = Date.now(),
  thresholds: NotionImportAlertThresholds = DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS,
): NotionImportObservabilitySnapshot {
  const alerts: NotionImportAlertFinding[] = [];
  const queued = backlog.states.queued;
  const interrupted = backlog.states.interrupted;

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

  if (interrupted >= thresholds.interruptedCritical) {
    alerts.push({
      code: "notion_interrupted_critical",
      severity: "critical",
      observed: interrupted,
      threshold: thresholds.interruptedCritical,
      summary: `Interrupted Notion import jobs reached ${interrupted} (critical >= ${thresholds.interruptedCritical})`,
    });
  } else if (interrupted >= thresholds.interruptedWarn) {
    alerts.push({
      code: "notion_interrupted_warn",
      severity: "warning",
      observed: interrupted,
      threshold: thresholds.interruptedWarn,
      summary: `Interrupted Notion import jobs reached ${interrupted} (warn >= ${thresholds.interruptedWarn})`,
    });
  }

  if (backlog.overdueLeases >= thresholds.overdueLeasesWarn) {
    alerts.push({
      code: "notion_overdue_leases_warn",
      severity: "warning",
      observed: backlog.overdueLeases,
      threshold: thresholds.overdueLeasesWarn,
      summary: `Notion import queue has ${backlog.overdueLeases} overdue running lease(s) (warn >= ${thresholds.overdueLeasesWarn})`,
    });
  }

  if (queued > 0 && backlog.oldestQueuedAgeMs >= thresholds.oldestQueuedAgeWarnMs) {
    alerts.push({
      code: "notion_queue_stalled",
      severity: "critical",
      observed: backlog.oldestQueuedAgeMs,
      threshold: thresholds.oldestQueuedAgeWarnMs,
      summary: `Oldest queued Notion import job has waited ${backlog.oldestQueuedAgeMs}ms while ${queued} job(s) remain queued`,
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
    states: Object.freeze({ ...backlog.states }),
    inputBytes: backlog.inputBytes,
    oldestQueuedAgeMs: backlog.oldestQueuedAgeMs,
    overdueInputs: backlog.overdueInputs,
    overdueLeases: backlog.overdueLeases,
    overdueStatuses: backlog.overdueStatuses,
    status,
    alerts: Object.freeze(alerts),
  });
}

/**
 * Renders a Prometheus text exposition payload (v0.0.4) from a production
 * `NotionImportObservabilitySnapshot`.
 */
export function formatNotionImportPrometheusMetrics(
  snapshot: NotionImportObservabilitySnapshot,
): string {
  const lines: string[] = [
    "# HELP no_wave_notion_import_jobs_depth Current number of Notion import jobs by state.",
    "# TYPE no_wave_notion_import_jobs_depth gauge",
  ];
  for (const state of NOTION_JOB_STATES) {
    lines.push(
      `no_wave_notion_import_jobs_depth{state="${state}"} ${snapshot.states[state]}`,
    );
  }
  lines.push(
    "# HELP no_wave_notion_import_input_bytes Total stored encrypted payload bytes across Notion import jobs.",
    "# TYPE no_wave_notion_import_input_bytes gauge",
    `no_wave_notion_import_input_bytes ${snapshot.inputBytes}`,
    "# HELP no_wave_notion_import_oldest_queued_age_ms Age in milliseconds of the oldest queued Notion import job.",
    "# TYPE no_wave_notion_import_oldest_queued_age_ms gauge",
    `no_wave_notion_import_oldest_queued_age_ms ${snapshot.oldestQueuedAgeMs}`,
    "# HELP no_wave_notion_import_overdue_items Count of overdue Notion import records by category.",
    "# TYPE no_wave_notion_import_overdue_items gauge",
    `no_wave_notion_import_overdue_items{kind="inputs"} ${snapshot.overdueInputs}`,
    `no_wave_notion_import_overdue_items{kind="leases"} ${snapshot.overdueLeases}`,
    `no_wave_notion_import_overdue_items{kind="statuses"} ${snapshot.overdueStatuses}`,
  );
  return `${lines.join("\n")}\n`;
}
