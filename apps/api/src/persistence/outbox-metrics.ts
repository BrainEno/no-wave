import { randomUUID } from "node:crypto";
import type { IdentityMailDeliveryObservation } from "../application/identity-mail-contract.ts";
import type { AccountLifecycleReceiptObservation } from "../application/account-lifecycle.ts";

const HISTOGRAM_BUCKETS_MS = Object.freeze([5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000]);
const MAIL_PURPOSES = Object.freeze(["password_reset", "email_verification", "other"]);
const MAIL_OUTCOMES = Object.freeze(["sent", "failed", "skipped"]);
/** The receipt outcomes. A receipt has no purpose dimension: there is one. */
const RECEIPT_OUTCOMES = Object.freeze(["sent", "failed", "skipped"]);

export function createOutboxMetrics() {
  const instanceId = randomUUID();
  let batches = 0;
  let claimed = 0;
  let delivered = 0;
  let failed = 0;
  let batchFailures = 0;
  let backlogReadFailures = 0;
  let pendingEvents = 0;
  let deadLetterEvents = 0;
  let oldestPendingAgeMs = 0;
  let backlogSampledAt = 0;
  const batchDuration = { count: 0, sum: 0, buckets: HISTOGRAM_BUCKETS_MS.map(() => 0) };
  const identityMail = new Map<string, {
    purpose: string; outcome: string; count: number;
    duration: { count: number; sum: number; buckets: number[] };
  }>();
  const accountLifecycleReceipts = new Map<string, {
    outcome: string; count: number;
    duration: { count: number; sum: number; buckets: number[] };
  }>();

  function observeHistogram(histogram: { count: number; sum: number; buckets: number[] }, durationMs: number): void {
    const duration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    histogram.count += 1;
    histogram.sum += duration;
    HISTOGRAM_BUCKETS_MS.forEach((bound, index) => {
      if (duration <= bound) histogram.buckets[index] += 1;
    });
  }

  function observeBatchDuration(durationMs: number): void {
    observeHistogram(batchDuration, durationMs);
  }

  function recordBatch(
    { claimed: claimedCount = 0, delivered: deliveredCount = 0, failed: failedCount = 0 }: {
      claimed?: number;
      delivered?: number;
      failed?: number;
    },
    durationMs: number,
  ): void {
    batches += 1;
    claimed += Math.max(0, Number.isFinite(claimedCount) ? claimedCount : 0);
    delivered += Math.max(0, Number.isFinite(deliveredCount) ? deliveredCount : 0);
    failed += Math.max(0, Number.isFinite(failedCount) ? failedCount : 0);
    observeBatchDuration(durationMs);
  }

  function recordBacklog({ pendingEvents: pending, deadLetterEvents: dead, oldestPendingAgeMs: oldestAge }: {
    pendingEvents: number;
    deadLetterEvents: number;
    oldestPendingAgeMs: number;
  }): void {
    pendingEvents = Number.isSafeInteger(pending) && pending >= 0 ? pending : 0;
    deadLetterEvents = Number.isSafeInteger(dead) && dead >= 0 ? dead : 0;
    oldestPendingAgeMs = Number.isFinite(oldestAge) ? Math.max(0, oldestAge) : 0;
    backlogSampledAt = Date.now();
  }

  function recordBatchFailure() { batchFailures += 1; }
  function recordBacklogReadFailure() { backlogReadFailures += 1; }
  /**
   * A deactivation receipt attempt (ADR 0071 §4).
   *
   * Its own metric, not a mail metric: a receipt that failed to arrive means
   * an account switch was not told to the person it was about, which is a
   * different fact from a recovery link that never landed.
   */
  function recordAccountLifecycleReceipt({ outcome, durationMs }: AccountLifecycleReceiptObservation): void {
    const safeOutcome = RECEIPT_OUTCOMES.includes(outcome) ? outcome : "failed";
    let metric = accountLifecycleReceipts.get(safeOutcome);
    if (!metric) {
      metric = { outcome: safeOutcome, count: 0, duration: { count: 0, sum: 0, buckets: new Array(HISTOGRAM_BUCKETS_MS.length).fill(0) } };
      accountLifecycleReceipts.set(safeOutcome, metric);
    }
    metric.count += 1;
    observeHistogram(metric.duration, durationMs);
  }
  function recordIdentityMailDelivery({ purpose, outcome, durationMs }: IdentityMailDeliveryObservation): void {
    const safePurpose = MAIL_PURPOSES.includes(purpose) ? purpose : "other";
    const safeOutcome = MAIL_OUTCOMES.includes(outcome) ? outcome : "failed";
    const key = `${safePurpose}\u0000${safeOutcome}`;
    let metric = identityMail.get(key);
    if (!metric) {
      metric = { purpose: safePurpose, outcome: safeOutcome, count: 0, duration: { count: 0, sum: 0, buckets: HISTOGRAM_BUCKETS_MS.map(() => 0) } };
      identityMail.set(key, metric);
    }
    metric.count += 1;
    observeHistogram(metric.duration, durationMs);
  }

  function render() {
    const lines = [
      "# HELP notification_worker_process_instance_info Opaque exporter lifetime, not a host or actor identity.",
      "# TYPE notification_worker_process_instance_info gauge",
      `notification_worker_process_instance_info{instance="${instanceId}"} 1`,
      "# HELP api_outbox_batches_total Outbox worker batches attempted.",
      "# TYPE api_outbox_batches_total counter",
      `api_outbox_batches_total ${batches}`,
      "# HELP api_outbox_events_claimed_total Outbox events claimed for delivery.",
      "# TYPE api_outbox_events_claimed_total counter",
      `api_outbox_events_claimed_total ${claimed}`,
      "# HELP api_outbox_events_delivered_total Outbox events successfully marked delivered.",
      "# TYPE api_outbox_events_delivered_total counter",
      `api_outbox_events_delivered_total ${delivered}`,
      "# HELP api_outbox_events_failed_total Outbox delivery failures, including retries, dead letters and lost leases.",
      "# TYPE api_outbox_events_failed_total counter",
      `api_outbox_events_failed_total ${failed}`,
      "# HELP api_outbox_batch_failures_total Unexpected outbox batch or database failures.",
      "# TYPE api_outbox_batch_failures_total counter",
      `api_outbox_batch_failures_total ${batchFailures}`,
      "# HELP api_outbox_backlog_read_failures_total Failed attempts to refresh the outbox backlog snapshot.",
      "# TYPE api_outbox_backlog_read_failures_total counter",
      `api_outbox_backlog_read_failures_total ${backlogReadFailures}`,
      "# HELP api_outbox_pending_events Nonterminal outbox rows, including delayed retries and live leases, at the most recent successful sample.",
      "# TYPE api_outbox_pending_events gauge",
      `api_outbox_pending_events ${pendingEvents}`,
      "# HELP api_outbox_dead_letter_events Persisted dead-letter rows excluded from delivery at the most recent successful sample.",
      "# TYPE api_outbox_dead_letter_events gauge",
      `api_outbox_dead_letter_events ${deadLetterEvents}`,
      "# HELP api_outbox_oldest_pending_age_seconds Age of the oldest nonterminal event at the most recent successful sample.",
      "# TYPE api_outbox_oldest_pending_age_seconds gauge",
      `api_outbox_oldest_pending_age_seconds ${(oldestPendingAgeMs / 1000).toFixed(3)}`,
      "# HELP api_outbox_backlog_sample_timestamp_seconds Unix timestamp of the most recent successful backlog sample.",
      "# TYPE api_outbox_backlog_sample_timestamp_seconds gauge",
      `api_outbox_backlog_sample_timestamp_seconds ${backlogSampledAt / 1000}`,
      "# HELP api_outbox_batch_duration_ms Outbox batch dispatch duration in milliseconds.",
      "# TYPE api_outbox_batch_duration_ms histogram",
    ];
    lines.push(
      "# HELP api_identity_mail_deliveries_total Account-mail delivery attempts by purpose and outcome.",
      "# TYPE api_identity_mail_deliveries_total counter",
    );
    for (const metric of [...identityMail.values()].sort((a, b) =>
      a.purpose.localeCompare(b.purpose) || a.outcome.localeCompare(b.outcome))) {
      lines.push(`api_identity_mail_deliveries_total{purpose="${metric.purpose}",outcome="${metric.outcome}"} ${metric.count}`);
    }
    lines.push(
      "# HELP api_identity_mail_delivery_duration_ms Account-mail delivery duration in milliseconds.",
      "# TYPE api_identity_mail_delivery_duration_ms histogram",
    );
    for (const metric of [...identityMail.values()].sort((a, b) =>
      a.purpose.localeCompare(b.purpose) || a.outcome.localeCompare(b.outcome))) {
      HISTOGRAM_BUCKETS_MS.forEach((bound, index) => {
        lines.push(`api_identity_mail_delivery_duration_ms_bucket{purpose="${metric.purpose}",outcome="${metric.outcome}",le="${bound}"} ${metric.duration.buckets[index]}`);
      });
      lines.push(`api_identity_mail_delivery_duration_ms_bucket{purpose="${metric.purpose}",outcome="${metric.outcome}",le="+Inf"} ${metric.duration.count}`);
      lines.push(`api_identity_mail_delivery_duration_ms_sum{purpose="${metric.purpose}",outcome="${metric.outcome}"} ${metric.duration.sum.toFixed(3)}`);
      lines.push(`api_identity_mail_delivery_duration_ms_count{purpose="${metric.purpose}",outcome="${metric.outcome}"} ${metric.duration.count}`);
    }
    lines.push(
      "# HELP api_account_lifecycle_receipts_total Deactivation-receipt delivery attempts by outcome.",
      "# TYPE api_account_lifecycle_receipts_total counter",
    );
    for (const metric of [...accountLifecycleReceipts.values()].sort((a, b) => a.outcome.localeCompare(b.outcome))) {
      lines.push(`api_account_lifecycle_receipts_total{outcome="${metric.outcome}"} ${metric.count}`);
    }
    lines.push(
      "# HELP api_account_lifecycle_receipt_duration_ms Deactivation-receipt delivery duration in milliseconds.",
      "# TYPE api_account_lifecycle_receipt_duration_ms histogram",
    );
    for (const metric of [...accountLifecycleReceipts.values()].sort((a, b) => a.outcome.localeCompare(b.outcome))) {
      HISTOGRAM_BUCKETS_MS.forEach((bound, index) => {
        lines.push(`api_account_lifecycle_receipt_duration_ms_bucket{outcome="${metric.outcome}",le="${bound}"} ${metric.duration.buckets[index]}`);
      });
      lines.push(`api_account_lifecycle_receipt_duration_ms_bucket{outcome="${metric.outcome}",le="+Inf"} ${metric.duration.count}`);
      lines.push(`api_account_lifecycle_receipt_duration_ms_sum{outcome="${metric.outcome}"} ${metric.duration.sum.toFixed(3)}`);
      lines.push(`api_account_lifecycle_receipt_duration_ms_count{outcome="${metric.outcome}"} ${metric.duration.count}`);
    }
    HISTOGRAM_BUCKETS_MS.forEach((bound, index) => {
      lines.push(`api_outbox_batch_duration_ms_bucket{le="${bound}"} ${batchDuration.buckets[index]}`);
    });
    lines.push(
      `api_outbox_batch_duration_ms_bucket{le="+Inf"} ${batchDuration.count}`,
      `api_outbox_batch_duration_ms_sum ${batchDuration.sum.toFixed(3)}`,
      `api_outbox_batch_duration_ms_count ${batchDuration.count}`,
    );
    return lines.join("\n") + "\n";
  }

  return Object.freeze({
    recordBatch, recordBacklog, recordBatchFailure, recordBacklogReadFailure,
    recordIdentityMailDelivery, recordAccountLifecycleReceipt, render,
  });
}
