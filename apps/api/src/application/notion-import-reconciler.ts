/**
 * Bounded queue reconciler & read-only health auditor for durable Notion
 * import jobs (issue #331).
 *
 * Inspects owner/global queues for:
 *  - Expired running leases still holding stale tokens.
 *  - Dead-lettered jobs eligible for operator review or bounded requeue.
 *  - Count mismatches between job summary counters and item rows.
 *
 * Supports strict `dryRun` (default `true`) so operators can inspect findings
 * before executing any bounded remediation.
 */

import type {
  DurableNotionImportItem,
  DurableNotionImportJob,
  DurableNotionJobState,
} from "../domain/notion-import-queue.ts";
import type { NotionImportJobStore } from "../persistence/notion-import-job-store.ts";

export type ReconcilerAnomalyKind =
  | "expired_lease"
  | "dead_letter_aged"
  | "counter_mismatch";

export type ReconcilerAnomaly = Readonly<{
  jobId: string;
  ownerId: string;
  state: DurableNotionJobState;
  kind: ReconcilerAnomalyKind;
  detail: string;
}>;

export type ReconcileReport = Readonly<{
  auditedAtMs: number;
  dryRun: boolean;
  inspectedJobs: number;
  anomalies: readonly ReconcilerAnomaly[];
  requeuedJobIds: readonly string[];
  queueDepth: Record<DurableNotionJobState, number>;
}>;

export type ReconcileOptions = {
  nowMs: number;
  ownerIds: readonly string[];
  deadLetterMaxAgeMs?: number;
  dryRun?: boolean;
  maxRequeuePerRun?: number;
};

function inspectJobConsistency(
  job: DurableNotionImportJob,
  items: readonly DurableNotionImportItem[],
  nowMs: number,
  deadLetterMaxAgeMs: number,
): ReconcilerAnomaly[] {
  const anomalies: ReconcilerAnomaly[] = [];

  if (
    job.state === "running" &&
    job.leaseExpiresAt !== null &&
    job.leaseExpiresAt <= nowMs
  ) {
    anomalies.push({
      jobId: job.id,
      ownerId: job.ownerId,
      state: job.state,
      kind: "expired_lease",
      detail: `Lease expired ${nowMs - job.leaseExpiresAt}ms ago at attempt ${job.attempts}/${job.maxAttempts}`,
    });
  }

  if (
    job.state === "dead_letter" &&
    job.finishedAt !== null &&
    nowMs - job.finishedAt >= deadLetterMaxAgeMs
  ) {
    anomalies.push({
      jobId: job.id,
      ownerId: job.ownerId,
      state: job.state,
      kind: "dead_letter_aged",
      detail: `Dead-lettered for ${nowMs - job.finishedAt}ms (lastError=${job.lastErrorCode ?? "unknown"})`,
    });
  }

  const importedOrSkipped = items.filter(
    (item) => item.state === "imported" || item.state === "skipped",
  ).length;
  const failedItems = items.filter((item) => item.state === "failed").length;
  if (
    items.length !== job.total ||
    importedOrSkipped !== job.completed ||
    failedItems !== job.failed
  ) {
    anomalies.push({
      jobId: job.id,
      ownerId: job.ownerId,
      state: job.state,
      kind: "counter_mismatch",
      detail: `Header (${job.completed}/${job.failed}/${job.total}) differs from items (${importedOrSkipped}/${failedItems}/${items.length})`,
    });
  }

  return anomalies;
}

/**
 * Audits durable Notion import jobs across the specified owner IDs and, when
 * `dryRun: false`, requeues up to `maxRequeuePerRun` dead-lettered jobs.
 */
export function reconcileNotionImportQueue(
  store: NotionImportJobStore,
  options: ReconcileOptions,
): ReconcileReport {
  const dryRun = options.dryRun ?? true;
  const deadLetterMaxAgeMs = options.deadLetterMaxAgeMs ?? 3_600_000;
  const maxRequeue = Math.max(0, options.maxRequeuePerRun ?? 5);

  const anomalies: ReconcilerAnomaly[] = [];
  const requeuedJobIds: string[] = [];
  let inspectedJobs = 0;

  const uniqueOwners = Array.from(new Set(options.ownerIds.map((o) => o.trim()).filter(Boolean)));
  for (const ownerId of uniqueOwners) {
    const jobs = store.listOwnerJobs(ownerId, 100);
    for (const job of jobs) {
      inspectedJobs += 1;
      const items = store.listJobItems(job.id);
      const jobAnomalies = inspectJobConsistency(job, items, options.nowMs, deadLetterMaxAgeMs);
      anomalies.push(...jobAnomalies);

      if (
        !dryRun &&
        job.state === "dead_letter" &&
        requeuedJobIds.length < maxRequeue &&
        jobAnomalies.some((a) => a.kind === "dead_letter_aged")
      ) {
        const requeued = store.requeueFailedOwnerJob(job.id, ownerId, options.nowMs);
        if (requeued) {
          requeuedJobIds.push(job.id);
        }
      }
    }
  }

  return Object.freeze({
    auditedAtMs: options.nowMs,
    dryRun,
    inspectedJobs,
    anomalies: Object.freeze(anomalies),
    requeuedJobIds: Object.freeze(requeuedJobIds),
    queueDepth: store.countByState(),
  });
}
