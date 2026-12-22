/**
 * Domain contract for durable Notion import background jobs (issue #331).
 *
 * Complements the pure status transitions in `application/notion-import-job.ts`
 * with retry/backoff policy, dead-letter classification, lease bounds, and
 * strict payload hygiene: raw OAuth tokens, Notion API secrets, and signed
 * media URLs are forbidden from durable job records.
 */

export const NOTION_JOB_STATES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "dead_letter",
  "cancelled",
] as const;
export type DurableNotionJobState = (typeof NOTION_JOB_STATES)[number];

export const NOTION_ITEM_STATES = [
  "pending",
  "imported",
  "failed",
  "skipped",
] as const;
export type NotionImportItemState = (typeof NOTION_ITEM_STATES)[number];

export const NOTION_FAILURE_CODES = [
  "rate_limited",
  "upstream_timeout",
  "upstream_unavailable",
  "network_error",
  "unauthorized_token",
  "page_not_found",
  "invalid_block_structure",
  "payload_too_large",
  "lease_lost",
  "internal_error",
] as const;
export type NotionImportFailureCode = (typeof NOTION_FAILURE_CODES)[number];

export const RETRYABLE_NOTION_FAILURE_CODES: ReadonlySet<NotionImportFailureCode> =
  new Set<NotionImportFailureCode>([
    "rate_limited",
    "upstream_timeout",
    "upstream_unavailable",
    "network_error",
    "lease_lost",
  ]);

export type NotionImportItemRef = {
  /** External Notion page ID (UUID / 32-hex identifier). */
  pageId: string;
  /** Sanitized display title for progress UI (never raw URLs or secrets). */
  titleHint: string;
};

export type DurableNotionImportItem = {
  jobId: string;
  seq: number;
  pageId: string;
  titleHint: string;
  state: NotionImportItemState;
  articleId: string | null;
  failureCode: NotionImportFailureCode | null;
  attempts: number;
  updatedAt: number;
};

export type DurableNotionImportJob = {
  id: string;
  ownerId: string;
  idempotencyKey: string;
  state: DurableNotionJobState;
  version: number;
  completed: number;
  failed: number;
  total: number;
  attempts: number;
  maxAttempts: number;
  leaseToken: string | null;
  leaseExpiresAt: number | null;
  nextRunAt: number;
  lastErrorCode: NotionImportFailureCode | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
};

export type NotionImportRetryPolicy = {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  leaseDurationMs: number;
  maxActiveJobsPerOwner: number;
  maxItemsPerJob: number;
};

export const DEFAULT_NOTION_RETRY_POLICY: NotionImportRetryPolicy = Object.freeze({
  maxAttempts: 4,
  baseDelayMs: 5_000,
  maxDelayMs: 300_000,
  leaseDurationMs: 30_000,
  maxActiveJobsPerOwner: 3,
  maxItemsPerJob: 100,
});

const NOTION_PAGE_ID_PATTERN = /^[0-9a-fA-F-]{8,64}$/;
const FORBIDDEN_SECRET_PATTERN = /(?:secret_|ntn_|Bearer\s+|https?:\/\/[^\s]*X-Amz-Signature)/i;

export function isRetryableNotionFailure(code: NotionImportFailureCode): boolean {
  return RETRYABLE_NOTION_FAILURE_CODES.has(code);
}

/**
 * Deterministic exponential backoff capped at `policy.maxDelayMs`.
 * Accepts an explicit jitter ratio `[0, 1]` so tests stay deterministic.
 */
export function computeRetryBackoffMs(
  attempt: number,
  policy: Pick<NotionImportRetryPolicy, "baseDelayMs" | "maxDelayMs"> = DEFAULT_NOTION_RETRY_POLICY,
  jitterRatio = 0,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = policy.baseDelayMs * Math.pow(2, safeAttempt - 1);
  const capped = Math.min(policy.maxDelayMs, raw);
  const clampedJitter = Math.max(0, Math.min(1, jitterRatio));
  return Math.round(capped * (1 + clampedJitter * 0.25));
}

export function isActiveNotionJobState(state: DurableNotionJobState): boolean {
  return state === "queued" || state === "running";
}

export function isTerminalNotionJobState(state: DurableNotionJobState): boolean {
  return (
    state === "succeeded" ||
    state === "failed" ||
    state === "dead_letter" ||
    state === "cancelled"
  );
}

/**
 * Validate and sanitize a single Notion page reference before durable storage.
 * Rejects malformed IDs or strings carrying bearer tokens / signed URLs.
 */
export function sanitizeNotionImportItemRef(
  raw: { pageId: string; titleHint?: string },
): NotionImportItemRef {
  const pageId = raw.pageId.trim();
  if (!NOTION_PAGE_ID_PATTERN.test(pageId)) {
    throw new Error(`Invalid Notion pageId: ${pageId}`);
  }
  const titleHint = (raw.titleHint ?? "").trim().slice(0, 160);
  if (FORBIDDEN_SECRET_PATTERN.test(titleHint) || FORBIDDEN_SECRET_PATTERN.test(pageId)) {
    throw new Error("Durable Notion import records must never contain secrets or signed URLs");
  }
  return {
    pageId,
    titleHint: titleHint.length > 0 ? titleHint : pageId,
  };
}

/**
 * Redacts internal lease tokens before returning job status to an owner.
 * Returns `null` when the caller is not the job owner (preventing existence leaks).
 */
export function toOwnerVisibleJob(
  job: DurableNotionImportJob | null,
  actorId: string,
): DurableNotionImportJob | null {
  if (!job || job.ownerId !== actorId) return null;
  return { ...job, leaseToken: null };
}

export function summarizeJobProgress(job: DurableNotionImportJob): {
  percent: number;
  remaining: number;
  terminal: boolean;
} {
  const processed = Math.min(job.total, job.completed + job.failed);
  const percent =
    job.total === 0 ? 100 : Math.min(100, Math.round((processed / job.total) * 100));
  return {
    percent,
    remaining: Math.max(0, job.total - processed),
    terminal: isTerminalNotionJobState(job.state),
  };
}
