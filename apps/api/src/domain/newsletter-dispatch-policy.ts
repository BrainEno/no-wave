/**
 * Backend Newsletter Dispatch Policy, Idempotency & Circuit-Breaker Gate.
 *
 * Enforces:
 * - Deterministic idempotency key per (publicationId, issueNumber, recipientSegment)
 * - Bulk-sender safety circuit breaker (halts dispatch when recent hard bounce
 *   >= 5% or spam complaint >= 0.3%)
 * - Batch chunking and pacing schedule respecting provider hourly rate ceilings
 */

import { createHash } from 'node:crypto';

export interface DispatchGateInput {
  publicationId: string;
  issueNumber: number;
  segment: string;
  recipientCount: number;
  recentHardBounceRate: number;
  recentComplaintRate: number;
  hasValidUnsubscribeUrl: boolean;
  htmlByteLength: number;
  maxBatchSize?: number;
  maxRecipientsPerMinute?: number;
}

export interface DispatchBatchWindow {
  batchIndex: number;
  size: number;
  delaySeconds: number;
}

export interface DispatchGateDecision {
  allowed: boolean;
  idempotencyKey: string;
  blockReasons: string[];
  warnings: string[];
  batches: DispatchBatchWindow[];
  estimatedTotalSeconds: number;
}

const MAX_HTML_BYTES = 102 * 1024;
const HARD_BOUNCE_BREAKER = 0.05;
const COMPLAINT_BREAKER = 0.003;

export function buildNewsletterIdempotencyKey(
  publicationId: string,
  issueNumber: number,
  segment: string,
): string {
  const normalized = `${publicationId.trim().toLowerCase()}:issue:${Math.trunc(issueNumber)}:seg:${segment.trim().toLowerCase()}`;
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 24);
  return `nw_nl_${digest}`;
}

export function evaluateNewsletterDispatchGate(input: DispatchGateInput): DispatchGateDecision {
  const blockReasons: string[] = [];
  const warnings: string[] = [];
  const idempotencyKey = buildNewsletterIdempotencyKey(
    input.publicationId,
    input.issueNumber,
    input.segment,
  );

  if (!input.hasValidUnsubscribeUrl) {
    blockReasons.push('MISSING_RFC8058_UNSUBSCRIBE_URL');
  }
  if (input.recipientCount <= 0) {
    blockReasons.push('EMPTY_RECIPIENT_SET');
  }
  if (input.recentComplaintRate >= COMPLAINT_BREAKER) {
    blockReasons.push(
      `COMPLAINT_CIRCUIT_OPEN:${(input.recentComplaintRate * 100).toFixed(2)}%>=0.30%`,
    );
  } else if (input.recentComplaintRate >= 0.001) {
    warnings.push('ELEVATED_COMPLAINT_RATE');
  }

  if (input.recentHardBounceRate >= HARD_BOUNCE_BREAKER) {
    blockReasons.push(
      `HARD_BOUNCE_CIRCUIT_OPEN:${(input.recentHardBounceRate * 100).toFixed(2)}%>=5.00%`,
    );
  } else if (input.recentHardBounceRate >= 0.02) {
    warnings.push('ELEVATED_HARD_BOUNCE_RATE');
  }

  if (input.htmlByteLength >= MAX_HTML_BYTES) {
    warnings.push('GMAIL_HTML_CLIP_RISK');
  }

  if (blockReasons.length > 0) {
    return {
      allowed: false,
      idempotencyKey,
      blockReasons,
      warnings,
      batches: [],
      estimatedTotalSeconds: 0,
    };
  }

  const batchSize = Math.max(10, Math.min(input.maxBatchSize ?? 250, 1000));
  const perMinute = Math.max(batchSize, input.maxRecipientsPerMinute ?? 1000);
  const secondsPerBatch = Math.ceil((batchSize / perMinute) * 60);

  const batches: DispatchBatchWindow[] = [];
  let remaining = input.recipientCount;
  let batchIndex = 0;
  while (remaining > 0) {
    const size = Math.min(batchSize, remaining);
    batches.push({
      batchIndex,
      size,
      delaySeconds: batchIndex * secondsPerBatch,
    });
    remaining -= size;
    batchIndex += 1;
  }

  const estimatedTotalSeconds =
    batches.length > 0 ? batches[batches.length - 1].delaySeconds : 0;

  return {
    allowed: true,
    idempotencyKey,
    blockReasons: [],
    warnings,
    batches,
    estimatedTotalSeconds,
  };
}
