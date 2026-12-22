import {
  DEFAULT_NOTION_RETRY_POLICY,
  sanitizeNotionImportItemRef,
  summarizeJobProgress,
  type DurableNotionImportItem,
  type DurableNotionImportJob,
  type DurableNotionJobState,
} from "../domain/notion-import-queue.ts";
import type { NotionImportJobStore } from "../persistence/notion-import-job-store.ts";

/**
 * Owner-scoped application service facade for durable Notion import jobs (#331).
 *
 * Enforces:
 *  - Input validation & secret-free item sanitization before hitting storage.
 *  - Owner visibility isolation (never reveals whether another owner's job exists).
 *  - Idempotency deduplication & per-owner active job quotas.
 *  - Queue health summary for ops/observability alert evaluators.
 */

export type NotionImportJobSummary = {
  job: DurableNotionImportJob;
  progress: {
    percent: number;
    remaining: number;
    terminal: boolean;
  };
};

export type NotionImportJobDetail = NotionImportJobSummary & {
  items: DurableNotionImportItem[];
};

export type SubmitNotionImportResult =
  | { kind: "created"; detail: NotionImportJobDetail }
  | { kind: "deduplicated"; detail: NotionImportJobDetail }
  | { kind: "quota_exceeded"; activeCount: number; limit: number }
  | { kind: "invalid_input"; reason: string };

export type NotionQueueHealthSummary = {
  counts: Record<DurableNotionJobState, number>;
  activeJobs: number;
  deadLetterJobs: number;
  healthy: boolean;
};

export type NotionImportServiceOptions = {
  store: NotionImportJobStore;
  now?: () => number;
  maxItemsPerJob?: number;
  deadLetterAlertThreshold?: number;
};

export class NotionImportService {
  private readonly store: NotionImportJobStore;
  private readonly now: () => number;
  private readonly maxItemsPerJob: number;
  private readonly deadLetterAlertThreshold: number;

  constructor(options: NotionImportServiceOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());
    this.maxItemsPerJob = options.maxItemsPerJob ?? DEFAULT_NOTION_RETRY_POLICY.maxItemsPerJob;
    this.deadLetterAlertThreshold = options.deadLetterAlertThreshold ?? 1;
  }

  submitImport(input: {
    ownerId: string;
    idempotencyKey: string;
    items: ReadonlyArray<{ pageId: string; titleHint?: string }>;
    maxAttempts?: number;
  }): SubmitNotionImportResult {
    const ownerId = input.ownerId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    if (!ownerId) {
      return { kind: "invalid_input", reason: "ownerId is required" };
    }
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return { kind: "invalid_input", reason: "idempotencyKey must be 1..128 characters" };
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      return { kind: "invalid_input", reason: "At least one Notion page item is required" };
    }
    if (input.items.length > this.maxItemsPerJob) {
      return {
        kind: "invalid_input",
        reason: `Item count exceeds maximum of ${this.maxItemsPerJob}`,
      };
    }

    const seenPageIds = new Set<string>();
    const sanitizedItems = [];
    for (const raw of input.items) {
      try {
        const clean = sanitizeNotionImportItemRef(raw);
        if (seenPageIds.has(clean.pageId)) {
          continue;
        }
        seenPageIds.add(clean.pageId);
        sanitizedItems.push(clean);
      } catch (error) {
        return {
          kind: "invalid_input",
          reason: error instanceof Error ? error.message : "Invalid item reference",
        };
      }
    }

    if (sanitizedItems.length === 0) {
      return { kind: "invalid_input", reason: "No valid unique Notion pages provided" };
    }

    const result = this.store.enqueue({
      ownerId,
      idempotencyKey,
      items: sanitizedItems,
      nowMs: this.now(),
      maxAttempts: input.maxAttempts,
    });

    if (result.kind === "quota_exceeded") {
      return result;
    }

    const items = this.store.listJobItems(result.job.id);
    const detail: NotionImportJobDetail = {
      job: result.job,
      progress: summarizeJobProgress(result.job),
      items,
    };

    return result.kind === "created"
      ? { kind: "created", detail }
      : { kind: "deduplicated", detail };
  }

  getJob(jobId: string, actorId: string): NotionImportJobDetail | null {
    const job = this.store.getVisibleJob(jobId, actorId);
    if (!job) return null;
    return {
      job,
      progress: summarizeJobProgress(job),
      items: this.store.listJobItems(job.id),
    };
  }

  listJobs(actorId: string, limit = 20): NotionImportJobSummary[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return this.store.listOwnerJobs(actorId, safeLimit).map((job) => ({
      job,
      progress: summarizeJobProgress(job),
    }));
  }

  cancelJob(jobId: string, actorId: string): NotionImportJobDetail | null {
    const cancelled = this.store.cancelOwnerJob(jobId, actorId, this.now());
    if (!cancelled) return null;
    return {
      job: cancelled,
      progress: summarizeJobProgress(cancelled),
      items: this.store.listJobItems(cancelled.id),
    };
  }

  requeueJob(jobId: string, actorId: string): NotionImportJobDetail | null {
    const requeued = this.store.requeueFailedOwnerJob(jobId, actorId, this.now());
    if (!requeued) return null;
    return {
      job: requeued,
      progress: summarizeJobProgress(requeued),
      items: this.store.listJobItems(requeued.id),
    };
  }

  getQueueHealth(): NotionQueueHealthSummary {
    const counts = this.store.countByState();
    const activeJobs = counts.queued + counts.running;
    const deadLetterJobs = counts.dead_letter;
    return {
      counts,
      activeJobs,
      deadLetterJobs,
      healthy: deadLetterJobs < this.deadLetterAlertThreshold,
    };
  }
}
