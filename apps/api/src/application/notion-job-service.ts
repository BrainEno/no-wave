import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { notionJobSettings } from "../infrastructure/notion-job-settings.ts";
import { parseNotionBundle } from "./notion-bundle.ts";
import { MAX_NOTION_JOB_PAYLOAD_BYTES } from "./notion-import-job-payload.ts";
import { assertNotionImportPlan, notionBundleHash } from "./notion-import-plan.ts";
import { importNotionBundle, MAX_IMPORT_PAGES, type NotionImportDeps } from "./notion-import.ts";
import type { NotionImageCopier } from "./notion-import-images.ts";
import {
  NotionJobError, NOTION_JOB_LEASE_MS, assertNotionJobContent, mergeRetriedNotionJobReport,
  notionJobHash, notionJobRequestKey, notionJobReportSucceeded, safeNotionJobReport,
  type NotionJobPayload, type ClaimedNotionJob, type NotionJobsPersistencePort,
  type SafeNotionJobReport, type NotionJobState,
} from "./notion-durable-jobs.ts";

export type NotionJobExecutionMetricSample = Readonly<{
  outcome: NotionJobState | "requeued" | "unavailable";
  executionDurationMs: number;
  endToEndDurationMs: number;
  retried: boolean;
  deadLettered: boolean;
}>;

/** A one-shot approved input, not a Notion client, scheduler or new import planner. */
export function createNotionJobService({ store, deps, env = process.env }: {
  store: NotionJobsPersistencePort; deps: NotionImportDeps; env?: NodeJS.ProcessEnv;
}) {
  const settings = notionJobSettings(env);
  if (!settings) return null;
  const { keyring, defaultMaxAttempts } = settings;
  return Object.freeze({
    async start(input: { actorId: string; bundle: unknown; planToken: unknown; idempotencyKey: unknown; maxAttempts?: number }) {
      const requestKeyHash = notionJobRequestKey(input.actorId, input.idempotencyKey);
      assertNotionJobContent(input.bundle);
      let json: string;
      try { json = JSON.stringify(input.bundle); } catch { throw new NotionJobError("IMPORT_JOB_INPUT_INVALID"); }
      if (typeof json !== "string" || Buffer.byteLength(json) > MAX_NOTION_JOB_PAYLOAD_BYTES) throw new NotionJobError("IMPORT_JOB_INPUT_INVALID");
      const bundle = parseNotionBundle(input.bundle);
      if (bundle.pages.length > MAX_IMPORT_PAGES) throw new NotionJobError("IMPORT_JOB_INPUT_INVALID");
      const plan = deps.verifyNotionImportPlan(input.planToken);
      const now = Date.now();
      assertNotionImportPlan(plan, { actorId: input.actorId, bundleHash: notionBundleHash(input.bundle),
        generation: await deps.getImportPlanGeneration(), now });
      const id = randomUUID(), expiresAt = plan.expiresAt;
      const context = { jobId: id, ownerId: input.actorId, expiresAt };
      const bytes = Buffer.from(json), planBytes = Buffer.from(String(input.planToken));
      try {
        return await store.enqueueNotionImportJob({
          id, ownerId: input.actorId, total: bundle.pages.length,
          expiresAt, requestKeyHash, fingerprint: notionJobHash(JSON.stringify([plan.bundleHash, input.planToken])),
          payload: keyring.seal({ ...context, bundle: bytes, plan: planBytes, now }),
          maxAttempts: input.maxAttempts ?? defaultMaxAttempts,
        });
      } finally { bytes.fill(0); planBytes.fill(0); }
    },
    open(claim: ClaimedNotionJob): { bundle: unknown; planToken: string } {
      const expected = { jobId: claim.fence.jobId, ownerId: claim.fence.ownerId, expiresAt: claim.status.expiresAt };
      let opened: { bundle: Buffer; plan: Buffer };
      try { opened = keyring.open(JSON.parse(claim.payload) as NotionJobPayload, expected, Date.now()); }
      catch { throw new NotionJobError("IMPORT_JOB_INPUT_INVALID"); }
      try {
        const decoder = new TextDecoder("utf-8", { fatal: true });
        return { bundle: JSON.parse(decoder.decode(opened.bundle)) as unknown, planToken: decoder.decode(opened.plan) };
      } catch { throw new NotionJobError("IMPORT_JOB_INPUT_INVALID"); }
      finally { opened.bundle.fill(0); opened.plan.fill(0); }
    },
  });
}
export type NotionJobService = NonNullable<ReturnType<typeof createNotionJobService>>;
export type NotionJobImageCopier = (url: string, previousSrc: string | undefined, ownerId: string) => ReturnType<NotionImageCopier>;

function computeRetryBackoffMs(attemptCount: number, baseMs: number, maxMs: number): number {
  const exp = Math.max(0, attemptCount - 1);
  return Math.min(maxMs, Math.max(0, Math.round(baseMs * Math.pow(2, exp))));
}

function classifyErrorCode(error: unknown): string {
  if (error instanceof NotionJobError) return error.code;
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(error.name)) {
    return error.name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase().slice(0, 64);
  }
  return "EXECUTION_ERROR";
}

/** Physical ownership lasts until all work and heartbeat calls settle; no detached writes. */
export async function executeNextNotionJob({
  jobs, store, deps, copyImage, signal, onOutcome, onMetrics,
  executionDeadlineAt, leaseMs = NOTION_JOB_LEASE_MS, backoffBaseMs = 1_000, backoffMaxMs = 30_000,
}: {
  jobs: NotionJobService; store: NotionJobsPersistencePort; deps: NotionImportDeps;
  copyImage?: NotionJobImageCopier; signal?: AbortSignal; executionDeadlineAt?: number;
  leaseMs?: number; backoffBaseMs?: number; backoffMaxMs?: number;
  onOutcome?: (state: NotionJobState | "unavailable") => void;
  onMetrics?: (sample: NotionJobExecutionMetricSample) => void;
}): Promise<boolean> {
  if (executionDeadlineAt !== undefined && (!Number.isSafeInteger(executionDeadlineAt) || executionDeadlineAt <= 0)) throw new RangeError("Invalid import execution deadline.");
  if (signal?.aborted || executionDeadlineAt !== undefined && Date.now() >= executionDeadlineAt) return false;
  const claim = await store.claimNotionImportJob({ leaseMs });
  if (!claim) return false;
  const startedPerf = performance.now();
  const { fence } = claim;
  const priorReport = claim.status.report;
  const writeFence = executionDeadlineAt === undefined ? fence : { ...fence, notAfter: executionDeadlineAt };
  let lost = false, importing = false, stopping = false;
  let report: SafeNotionJobReport | undefined = priorReport ?? undefined;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> = Promise.resolve();
  let retried = false;
  let deadLettered = false;
  let metricOutcome: NotionJobExecutionMetricSample["outcome"] = "unavailable";

  function assertRunning(): void {
    if (lost || signal?.aborted || executionDeadlineAt !== undefined && Date.now() >= executionDeadlineAt) throw new NotionJobError("IMPORT_JOB_LEASE_LOST");
  }
  function renew(progress?: SafeNotionJobReport): Promise<void> {
    const next = pending.then(async () => {
      assertRunning();
      if (!await store.heartbeatNotionImportJob({ fence, leaseMs, ...(progress ? { report: progress } : {}) })) {
        lost = true;
        throw new NotionJobError("IMPORT_JOB_LEASE_LOST");
      }
    });
    // Retain the physical promise even on failure; there is never an overlapping heartbeat.
    pending = next.catch(() => { lost = true; });
    return next;
  }
  function schedule(): void {
    if (stopping) return;
    heartbeat = setTimeout(() => {
      renew().catch(() => { lost = true; }).finally(schedule);
    }, Math.max(250, Math.floor(leaseMs / 3)));
    heartbeat.unref();
  }
  schedule();
  try {
    const input = jobs.open(claim);
    const fencedDeps: NotionImportDeps = { ...deps, commitNotionImportWork: async workInput => {
      assertRunning();
      return deps.commitNotionImportWork({ ...workInput, jobFence: writeFence });
    } };
    let attempts = 0;
    const copies = new Map<string, Awaited<ReturnType<NotionImageCopier>>>();
    const boundedCopy: NotionImageCopier = async (url, previous) => {
      await renew();
      const cached = copies.get(url);
      if (cached) return cached;
      if (attempts >= 8) return { ok: false, reason: "image copy limit reached; preview and retry the import" };
      attempts += 1;
      const copied = await (copyImage ?? (async () => ({ ok: false as const, reason: "media storage is not configured" })))(url, previous, fence.ownerId);
      await renew();
      // Cache failures too: repeated blocks cannot spend another network attempt.
      copies.set(url, copied);
      return copied;
    };
    importing = true;
    const result = await importNotionBundle({ actorId: fence.ownerId, ...input, apply: true, deps: fencedDeps,
      copyImage: boundedCopy, beforeWork: () => renew(), allowIdempotentSkipOnRetry: claim.attemptCount > 1,
      onProgress: async pages => {
        const merged = mergeRetriedNotionJobReport(priorReport, safeNotionJobReport(pages));
        if (!report || merged.pages.length >= report.pages.length) {
          report = merged;
          await renew(report);
        }
      },
    });
    report = mergeRetriedNotionJobReport(priorReport, safeNotionJobReport(result.pages));
    stopping = true;
    clearTimeout(heartbeat);
    await pending;
    assertRunning();
    const succeeded = notionJobReportSucceeded(report, claim.status.total);
    if (succeeded) {
      await store.finishNotionImportJob({ fence, state: "succeeded", report });
      metricOutcome = "succeeded";
    } else if (claim.maxAttempts > 1) {
      // Partial/transient page or image failure with retry budget: requeue with backoff or move to DLQ.
      // Only pass report if it is strictly non-regressing relative to prior persisted report.
      const retryReport = !priorReport || report.pages.length >= priorReport.pages.length ? report : undefined;
      const hasImageFailure = report.pages.some(p => p.issueCodes.includes("image-copy-failed"));
      const retryResult = await store.retryOrDeadLetterNotionImportJob({
        fence,
        errorCode: hasImageFailure ? "IMAGE_COPY_FAILED" : "PARTIAL_IMPORT_FAILURE",
        backoffMs: computeRetryBackoffMs(claim.attemptCount, backoffBaseMs, backoffMaxMs),
        ...(retryReport ? { report: retryReport } : {}),
      });
      if (retryResult.action === "requeued") {
        retried = true;
        metricOutcome = "requeued";
      } else if (retryResult.action === "dead_lettered") {
        deadLettered = true;
        metricOutcome = "dead_letter";
      } else {
        metricOutcome = "interrupted";
      }
    } else {
      await store.finishNotionImportJob({ fence, state: "failed", report });
      metricOutcome = "failed";
    }
  } catch (error) {
    stopping = true;
    clearTimeout(heartbeat);
    await pending;
    const safeReport = report && (!priorReport || report.pages.length >= priorReport.pages.length) ? report : undefined;
    if (signal?.aborted) {
      // Explicit shutdown policy: release lease cleanly instead of leaving an orphaned running job.
      const released = await store.releaseNotionImportJobOnShutdown({ fence, ...(safeReport ? { report: safeReport } : {}) });
      if (released.action === "requeued") {
        retried = true;
        metricOutcome = "requeued";
      } else {
        metricOutcome = released.action === "interrupted" ? "interrupted" : "cancelled";
      }
    } else if (error instanceof NotionJobError && error.code === "IMPORT_JOB_INPUT_INVALID") {
      // Corrupted ciphertext / invalid payload is non-retryable.
      await store.finishNotionImportJob({ fence, state: "failed", ...(safeReport ? { report: safeReport } : {}) });
      metricOutcome = "failed";
    } else if (claim.maxAttempts > 1 && !lost) {
      const retryResult = await store.retryOrDeadLetterNotionImportJob({
        fence,
        errorCode: classifyErrorCode(error),
        backoffMs: computeRetryBackoffMs(claim.attemptCount, backoffBaseMs, backoffMaxMs),
        ...(safeReport ? { report: safeReport } : {}),
      });
      if (retryResult.action === "requeued") {
        retried = true;
        metricOutcome = "requeued";
      } else if (retryResult.action === "dead_lettered") {
        deadLettered = true;
        metricOutcome = "dead_letter";
      } else {
        metricOutcome = "interrupted";
      }
    } else {
      // Legacy maxAttempts=1 or already-lost lease: never replay a possibly committed work without retry policy.
      await store.finishNotionImportJob({ fence, state: importing ? "interrupted" : "failed", ...(safeReport ? { report: safeReport } : {}) });
      metricOutcome = importing ? "interrupted" : "failed";
    }
  } finally {
    stopping = true;
    clearTimeout(heartbeat);
    await pending;
  }
  const executionDurationMs = Math.max(0, Math.round(performance.now() - startedPerf));
  const endToEndDurationMs = Math.max(0, Date.now() - claim.status.createdAt);
  if (onOutcome || onMetrics) {
    let observedState: NotionJobState | "unavailable" = "unavailable";
    try {
      const status = await store.getMyNotionImportJob({ actorId: fence.ownerId, jobId: fence.jobId });
      observedState = status?.state ?? "unavailable";
    } catch {
      observedState = "unavailable";
    }
    onOutcome?.(observedState);
    onMetrics?.({
      outcome: retried ? "requeued" : deadLettered ? "dead_letter" : observedState === "unavailable" ? metricOutcome : observedState,
      executionDurationMs,
      endToEndDurationMs,
      retried,
      deadLettered,
    });
  }
  return true;
}
