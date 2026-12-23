/**
 * Structured observability & Prometheus exposition for the production durable
 * Notion import queue (`NotionJobBacklog` from `store.notionImportJobBacklog()`)
 * and the in-process durable Notion import worker runtime.
 *
 * Strictly emits aggregate counters, queue depths, overdue lease/input gauges,
 * latency summaries, and threshold evaluations without leaking owner IDs,
 * page IDs, lease tokens, Notion credentials, or encrypted payloads.
 */

import {
  NOTION_JOB_STATES,
  type NotionJobBacklog,
  type NotionJobState,
} from "./notion-durable-jobs.ts";

export type NotionImportWorkerRuntimeMetrics = Readonly<{
  workerState: "disabled" | "idle" | "running" | "stopping" | "stopped" | "crashed";
  activeWorkers: number;
  inflightJobs: number;
  succeededTotal: number;
  failedTotal: number;
  retriedTotal: number;
  deadLetteredTotal: number;
  leaseExpirationsTotal: number;
  leaseRecoveriesTotal: number;
  abnormalExitsTotal: number;
  executionLatencyCount: number;
  executionLatencySumMs: number;
  executionLatencyMaxMs: number;
  endToEndLatencyCount: number;
  endToEndLatencySumMs: number;
  endToEndLatencyMaxMs: number;
}>;

export const EMPTY_NOTION_WORKER_RUNTIME_METRICS: NotionImportWorkerRuntimeMetrics = Object.freeze({
  workerState: "disabled",
  activeWorkers: 0,
  inflightJobs: 0,
  succeededTotal: 0,
  failedTotal: 0,
  retriedTotal: 0,
  deadLetteredTotal: 0,
  leaseExpirationsTotal: 0,
  leaseRecoveriesTotal: 0,
  abnormalExitsTotal: 0,
  executionLatencyCount: 0,
  executionLatencySumMs: 0,
  executionLatencyMaxMs: 0,
  endToEndLatencyCount: 0,
  endToEndLatencySumMs: 0,
  endToEndLatencyMaxMs: 0,
});

export type NotionImportAlertThresholds = Readonly<{
  queuedBacklogWarn: number;
  queuedBacklogCritical: number;
  interruptedWarn: number;
  interruptedCritical: number;
  deadLetterWarn: number;
  deadLetterCritical: number;
  overdueLeasesWarn: number;
  oldestQueuedAgeWarnMs: number;
  longestRunningAgeWarnMs: number;
}>;

export const DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS: NotionImportAlertThresholds =
  Object.freeze({
    queuedBacklogWarn: 25,
    queuedBacklogCritical: 100,
    interruptedWarn: 1,
    interruptedCritical: 5,
    deadLetterWarn: 1,
    deadLetterCritical: 5,
    overdueLeasesWarn: 1,
    oldestQueuedAgeWarnMs: 120_000,
    longestRunningAgeWarnMs: 180_000,
  });

export type NotionImportAlertFinding = Readonly<{
  code:
    | "notion_queue_backlog_warn"
    | "notion_queue_backlog_critical"
    | "notion_interrupted_warn"
    | "notion_interrupted_critical"
    | "notion_dead_letter_warn"
    | "notion_dead_letter_critical"
    | "notion_overdue_leases_warn"
    | "notion_queue_stalled"
    | "notion_job_stuck"
    | "notion_worker_abnormal_exit"
    | "notion_telemetry_unavailable";
  severity: "warning" | "critical";
  observed: number;
  threshold: number;
  summary: string;
}>;

export type NotionImportObservabilitySnapshot = Readonly<{
  capturedAtMs: number;
  telemetryAvailable: boolean;
  telemetryCollectionFailures: number;
  states: Readonly<Record<NotionJobState, number>>;
  inputBytes: number;
  oldestQueuedAgeMs: number;
  longestRunningAgeMs: number;
  overdueInputs: number;
  overdueLeases: number;
  overdueStatuses: number;
  worker: NotionImportWorkerRuntimeMetrics;
  status: "healthy" | "degraded" | "critical";
  alerts: readonly NotionImportAlertFinding[];
}>;

const ZERO_STATES: Readonly<Record<NotionJobState, number>> = Object.freeze({
  queued: 0,
  running: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
  interrupted: 0,
  expired: 0,
  dead_letter: 0,
});

export function buildNotionBacklogObservabilitySnapshot(
  backlog: NotionJobBacklog,
  nowMs: number = Date.now(),
  thresholds: NotionImportAlertThresholds = DEFAULT_NOTION_IMPORT_ALERT_THRESHOLDS,
  worker: NotionImportWorkerRuntimeMetrics = EMPTY_NOTION_WORKER_RUNTIME_METRICS,
  telemetryCollectionFailures = 0,
): NotionImportObservabilitySnapshot {
  const alerts: NotionImportAlertFinding[] = [];
  const states: Record<NotionJobState, number> = {
    ...ZERO_STATES,
    ...backlog.states,
  };
  const queued = states.queued;
  const interrupted = states.interrupted;
  const deadLetter = states.dead_letter;
  const longestRunningAgeMs = backlog.longestRunningAgeMs ?? 0;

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

  if (states.running > 0 && longestRunningAgeMs >= thresholds.longestRunningAgeWarnMs) {
    alerts.push({
      code: "notion_job_stuck",
      severity: "warning",
      observed: longestRunningAgeMs,
      threshold: thresholds.longestRunningAgeWarnMs,
      summary: `Longest running Notion import job has been active for ${longestRunningAgeMs}ms (warn >= ${thresholds.longestRunningAgeWarnMs}ms)`,
    });
  }

  if (worker.abnormalExitsTotal > 0 || worker.workerState === "crashed") {
    alerts.push({
      code: "notion_worker_abnormal_exit",
      severity: "critical",
      observed: worker.abnormalExitsTotal,
      threshold: 1,
      summary: `Notion import worker experienced ${worker.abnormalExitsTotal} abnormal exit(s) (state=${worker.workerState})`,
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
    telemetryAvailable: true,
    telemetryCollectionFailures,
    states: Object.freeze(states),
    inputBytes: backlog.inputBytes,
    oldestQueuedAgeMs: backlog.oldestQueuedAgeMs,
    longestRunningAgeMs,
    overdueInputs: backlog.overdueInputs,
    overdueLeases: backlog.overdueLeases,
    overdueStatuses: backlog.overdueStatuses,
    worker,
    status,
    alerts: Object.freeze(alerts),
  });
}

/**
 * Distinct unavailable snapshot: never conflates a failed/unavailable database
 * scrape with an empty (zero-backlog) queue.
 */
export function buildUnavailableNotionObservabilitySnapshot({
  nowMs = Date.now(),
  worker = EMPTY_NOTION_WORKER_RUNTIME_METRICS,
  telemetryCollectionFailures = 1,
}: {
  nowMs?: number;
  worker?: NotionImportWorkerRuntimeMetrics;
  telemetryCollectionFailures?: number;
} = {}): NotionImportObservabilitySnapshot {
  const alerts: NotionImportAlertFinding[] = [
    {
      code: "notion_telemetry_unavailable",
      severity: "warning",
      observed: telemetryCollectionFailures,
      threshold: 1,
      summary: "Notion import queue backlog telemetry is unavailable; metrics do not prove an empty queue.",
    },
  ];
  if (worker.abnormalExitsTotal > 0 || worker.workerState === "crashed") {
    alerts.push({
      code: "notion_worker_abnormal_exit",
      severity: "critical",
      observed: worker.abnormalExitsTotal,
      threshold: 1,
      summary: `Notion import worker experienced ${worker.abnormalExitsTotal} abnormal exit(s) (state=${worker.workerState})`,
    });
  }
  return Object.freeze({
    capturedAtMs: nowMs,
    telemetryAvailable: false,
    telemetryCollectionFailures,
    states: ZERO_STATES,
    inputBytes: 0,
    oldestQueuedAgeMs: 0,
    longestRunningAgeMs: 0,
    overdueInputs: 0,
    overdueLeases: 0,
    overdueStatuses: 0,
    worker,
    status: alerts.some(a => a.severity === "critical") ? "critical" : "degraded",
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
  const w = snapshot.worker;
  const lines: string[] = [
    "# HELP no_wave_notion_import_telemetry_available Whether the latest Notion import queue backlog sample succeeded (1=available, 0=unavailable, never zero-backlog proof).",
    "# TYPE no_wave_notion_import_telemetry_available gauge",
    `no_wave_notion_import_telemetry_available ${snapshot.telemetryAvailable ? 1 : 0}`,
    "# HELP no_wave_notion_import_telemetry_collection_failures_total Total failed Notion import queue telemetry collection attempts.",
    "# TYPE no_wave_notion_import_telemetry_collection_failures_total counter",
    `no_wave_notion_import_telemetry_collection_failures_total ${snapshot.telemetryCollectionFailures}`,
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
    "# HELP no_wave_notion_import_longest_running_age_ms Age in milliseconds since the last update of the longest running Notion import job.",
    "# TYPE no_wave_notion_import_longest_running_age_ms gauge",
    `no_wave_notion_import_longest_running_age_ms ${snapshot.longestRunningAgeMs}`,
    "# HELP no_wave_notion_import_overdue_items Count of overdue Notion import records by category.",
    "# TYPE no_wave_notion_import_overdue_items gauge",
    `no_wave_notion_import_overdue_items{kind="inputs"} ${snapshot.overdueInputs}`,
    `no_wave_notion_import_overdue_items{kind="leases"} ${snapshot.overdueLeases}`,
    `no_wave_notion_import_overdue_items{kind="statuses"} ${snapshot.overdueStatuses}`,
    "# HELP no_wave_notion_import_worker_active Number of active durable Notion import worker loops.",
    "# TYPE no_wave_notion_import_worker_active gauge",
    `no_wave_notion_import_worker_active ${w.activeWorkers}`,
    "# HELP no_wave_notion_import_worker_inflight_jobs Number of Notion import jobs currently executing in-flight.",
    "# TYPE no_wave_notion_import_worker_inflight_jobs gauge",
    `no_wave_notion_import_worker_inflight_jobs ${w.inflightJobs}`,
    "# HELP no_wave_notion_import_jobs_succeeded_total Total Notion import jobs completed successfully by this worker.",
    "# TYPE no_wave_notion_import_jobs_succeeded_total counter",
    `no_wave_notion_import_jobs_succeeded_total ${w.succeededTotal}`,
    "# HELP no_wave_notion_import_jobs_failed_total Total Notion import jobs terminated in failed/interrupted state by this worker.",
    "# TYPE no_wave_notion_import_jobs_failed_total counter",
    `no_wave_notion_import_jobs_failed_total ${w.failedTotal}`,
    "# HELP no_wave_notion_import_jobs_retried_total Total Notion import job retry requeues performed by this worker.",
    "# TYPE no_wave_notion_import_jobs_retried_total counter",
    `no_wave_notion_import_jobs_retried_total ${w.retriedTotal}`,
    "# HELP no_wave_notion_import_jobs_dead_lettered_total Total Notion import jobs moved to dead_letter after retry exhaustion.",
    "# TYPE no_wave_notion_import_jobs_dead_lettered_total counter",
    `no_wave_notion_import_jobs_dead_lettered_total ${w.deadLetteredTotal}`,
    "# HELP no_wave_notion_import_lease_expirations_total Total expired Notion import job leases observed during sweeps.",
    "# TYPE no_wave_notion_import_lease_expirations_total counter",
    `no_wave_notion_import_lease_expirations_total ${w.leaseExpirationsTotal}`,
    "# HELP no_wave_notion_import_lease_recoveries_total Total expired Notion import job leases recovered back to queued.",
    "# TYPE no_wave_notion_import_lease_recoveries_total counter",
    `no_wave_notion_import_lease_recoveries_total ${w.leaseRecoveriesTotal}`,
    "# HELP no_wave_notion_import_worker_abnormal_exits_total Total abnormal Notion import worker loop exits.",
    "# TYPE no_wave_notion_import_worker_abnormal_exits_total counter",
    `no_wave_notion_import_worker_abnormal_exits_total ${w.abnormalExitsTotal}`,
    "# HELP no_wave_notion_import_execution_duration_ms_sum Cumulative job execution duration in milliseconds.",
    "# TYPE no_wave_notion_import_execution_duration_ms_sum counter",
    `no_wave_notion_import_execution_duration_ms_sum ${w.executionLatencySumMs}`,
    "# HELP no_wave_notion_import_execution_duration_ms_count Number of timed job executions.",
    "# TYPE no_wave_notion_import_execution_duration_ms_count counter",
    `no_wave_notion_import_execution_duration_ms_count ${w.executionLatencyCount}`,
    "# HELP no_wave_notion_import_execution_duration_ms_max Maximum observed single job execution duration in milliseconds.",
    "# TYPE no_wave_notion_import_execution_duration_ms_max gauge",
    `no_wave_notion_import_execution_duration_ms_max ${w.executionLatencyMaxMs}`,
    "# HELP no_wave_notion_import_end_to_end_duration_ms_sum Cumulative submission-to-completion latency in milliseconds.",
    "# TYPE no_wave_notion_import_end_to_end_duration_ms_sum counter",
    `no_wave_notion_import_end_to_end_duration_ms_sum ${w.endToEndLatencySumMs}`,
    "# HELP no_wave_notion_import_end_to_end_duration_ms_count Number of timed end-to-end job completions.",
    "# TYPE no_wave_notion_import_end_to_end_duration_ms_count counter",
    `no_wave_notion_import_end_to_end_duration_ms_count ${w.endToEndLatencyCount}`,
    "# HELP no_wave_notion_import_end_to_end_duration_ms_max Maximum observed submission-to-completion latency in milliseconds.",
    "# TYPE no_wave_notion_import_end_to_end_duration_ms_max gauge",
    `no_wave_notion_import_end_to_end_duration_ms_max ${w.endToEndLatencyMaxMs}`,
  );
  return `${lines.join("\n")}\n`;
}
