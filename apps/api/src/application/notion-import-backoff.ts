/**
 * Deterministic retry policy, error classification, and dead-letter planner
 * for durable Notion import jobs (#331).
 *
 * Separates transient failures (HTTP 429 rate limits, network resets, 5xx
 * upstream outages) from permanent poison-pill errors (revoked OAuth tokens,
 * malformed Notion block schema, oversized payloads) so workers never burn
 * retry budgets on unrecoverable jobs.
 */

export type NotionImportFailureClass =
  | "rate_limited"
  | "transient_network"
  | "upstream_5xx"
  | "auth_revoked"
  | "schema_invalid"
  | "payload_too_large"
  | "unknown";

export type NotionRetryPolicy = Readonly<{
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  backoffMultiplier: number;
  jitterRatio: number;
}>;

export type RetryDecision = Readonly<{
  failureClass: NotionImportFailureClass;
  retryable: boolean;
  action: "retry" | "dead_letter";
  nextAttemptNumber: number;
  delayMs: number;
  nextRunAtIso: string | null;
  reason: string;
}>;

export const DEFAULT_NOTION_BACKOFF_POLICY: NotionRetryPolicy = Object.freeze({
  maxAttempts: 4,
  baseDelayMs: 5_000,
  maxDelayMs: 300_000, // 5 minutes (aligned with domain/notion-import-queue.ts)
  backoffMultiplier: 2,
  jitterRatio: 0.2,
});

export function classifyNotionImportError(params: {
  httpStatus?: number | null;
  errorCode?: string | null;
  message?: string | null;
}): NotionImportFailureClass {
  const status = params.httpStatus ?? null;
  const code = (params.errorCode ?? "").toUpperCase().trim();
  const msg = (params.message ?? "").toLowerCase();

  if (status === 429 || code === "RATE_LIMITED" || msg.includes("rate limit")) {
    return "rate_limited";
  }
  if (
    status === 401 ||
    status === 403 ||
    code === "UNAUTHORIZED" ||
    code === "RESTRICTED_RESOURCE" ||
    msg.includes("token revoked")
  ) {
    return "auth_revoked";
  }
  if (
    status === 413 ||
    code === "PAYLOAD_TOO_LARGE" ||
    msg.includes("payload too large") ||
    msg.includes("exceeds max")
  ) {
    return "payload_too_large";
  }
  if (
    status === 400 ||
    status === 422 ||
    code === "VALIDATION_ERROR" ||
    code === "SCHEMA_INVALID" ||
    msg.includes("invalid block")
  ) {
    return "schema_invalid";
  }
  if (status !== null && status >= 500 && status <= 599) {
    return "upstream_5xx";
  }
  if (
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "EAI_AGAIN" ||
    code === "ABORT_ERR" ||
    msg.includes("timeout") ||
    msg.includes("network")
  ) {
    return "transient_network";
  }
  return "unknown";
}

export function isRetryableFailureClass(
  failureClass: NotionImportFailureClass,
): boolean {
  switch (failureClass) {
    case "rate_limited":
    case "transient_network":
    case "upstream_5xx":
    case "unknown":
      return true;
    case "auth_revoked":
    case "schema_invalid":
    case "payload_too_large":
      return false;
  }
}

/**
 * Deterministic bounded exponential backoff with symmetric jitter.
 * `randomUnit` must be in [0, 1] (injected for deterministic unit tests).
 */
export function computeBackoffDelayMs(params: {
  attemptNumber: number;
  policy?: NotionRetryPolicy;
  retryAfterSeconds?: number | null;
  randomUnit?: number;
}): number {
  const policy = params.policy ?? DEFAULT_NOTION_BACKOFF_POLICY;
  const attempt = Math.max(1, Math.floor(params.attemptNumber));
  const rawExp =
    policy.baseDelayMs * Math.pow(policy.backoffMultiplier, attempt - 1);
  const capped = Math.min(policy.maxDelayMs, rawExp);

  const unit = Math.min(1, Math.max(0, params.randomUnit ?? 0.5));
  const jitterSpan = capped * policy.jitterRatio;
  const jitterOffset = (unit * 2 - 1) * jitterSpan;
  const jittered = Math.max(
    policy.baseDelayMs,
    Math.min(policy.maxDelayMs, Math.round(capped + jitterOffset)),
  );

  if (
    typeof params.retryAfterSeconds === "number" &&
    Number.isFinite(params.retryAfterSeconds) &&
    params.retryAfterSeconds > 0
  ) {
    const serverFloorMs = Math.min(
      policy.maxDelayMs,
      Math.ceil(params.retryAfterSeconds * 1000),
    );
    return Math.max(jittered, serverFloorMs);
  }

  return jittered;
}

export function planNotionImportRetry(params: {
  currentAttempts: number;
  nowMs: number;
  httpStatus?: number | null;
  errorCode?: string | null;
  message?: string | null;
  retryAfterSeconds?: number | null;
  policy?: NotionRetryPolicy;
  randomUnit?: number;
}): RetryDecision {
  const policy = params.policy ?? DEFAULT_NOTION_BACKOFF_POLICY;
  const failureClass = classifyNotionImportError(params);
  const retryable = isRetryableFailureClass(failureClass);
  const nextAttemptNumber = Math.max(1, params.currentAttempts + 1);

  if (!retryable) {
    return Object.freeze({
      failureClass,
      retryable: false,
      action: "dead_letter",
      nextAttemptNumber,
      delayMs: 0,
      nextRunAtIso: null,
      reason: `Non-retryable failure class "${failureClass}" promoted directly to dead_letter.`,
    });
  }

  if (params.currentAttempts >= policy.maxAttempts) {
    return Object.freeze({
      failureClass,
      retryable: true,
      action: "dead_letter",
      nextAttemptNumber,
      delayMs: 0,
      nextRunAtIso: null,
      reason: `Retry budget exhausted (${params.currentAttempts}/${policy.maxAttempts}) for "${failureClass}".`,
    });
  }

  const delayMs = computeBackoffDelayMs({
    attemptNumber: nextAttemptNumber,
    policy,
    retryAfterSeconds: params.retryAfterSeconds,
    randomUnit: params.randomUnit,
  });

  return Object.freeze({
    failureClass,
    retryable: true,
    action: "retry",
    nextAttemptNumber,
    delayMs,
    nextRunAtIso: new Date(params.nowMs + delayMs).toISOString(),
    reason: `Scheduled retry #${nextAttemptNumber} in ${delayMs}ms after "${failureClass}".`,
  });
}
