import type { SocialObservabilitySnapshot } from "./social-observability.ts";

/**
 * Windowed delta bridge connecting cumulative Prometheus-style
 * `SocialObservabilitySnapshot` counters to alert-evaluator window samples.
 *
 * Computes per-counter safe deltas so process restarts / counter resets
 * never emit negative deltas or hide new errors.
 */

export type SocialWindowSample = Readonly<{
  messagingOperations: number;
  messagingErrors: number;
  socialGraphErrors: number;
  commentMutations: number;
  commentErrors: number;
  windowStartMs: number;
  windowEndMs: number;
}>;

export type SocialDeltaTracker = Readonly<{
  sample: (current: SocialObservabilitySnapshot, nowMs?: number) => SocialWindowSample;
  reset: () => void;
}>;

function safeDelta(current: number, previous: number): number {
  if (current < previous) return current;
  return current - previous;
}

export function computeSocialSnapshotDelta(
  previous: SocialObservabilitySnapshot | null,
  current: SocialObservabilitySnapshot,
  windowStartMs: number,
  windowEndMs: number,
): SocialWindowSample {
  if (!previous) {
    const messagingOperations =
      current.messaging.conversationsCreated +
      current.messaging.messagesSent +
      current.messaging.messagesRevoked +
      current.messaging.readMarks +
      current.messaging.errors;
    const commentMutations =
      current.comments.created +
      current.comments.replied +
      current.comments.edited +
      current.comments.deleted +
      current.comments.errors;
    return Object.freeze({
      messagingOperations,
      messagingErrors: current.messaging.errors,
      socialGraphErrors: current.socialGraph.errors,
      commentMutations,
      commentErrors: current.comments.errors,
      windowStartMs,
      windowEndMs,
    });
  }

  const msgErrors = safeDelta(current.messaging.errors, previous.messaging.errors);
  const messagingOperations =
    safeDelta(current.messaging.conversationsCreated, previous.messaging.conversationsCreated) +
    safeDelta(current.messaging.messagesSent, previous.messaging.messagesSent) +
    safeDelta(current.messaging.messagesRevoked, previous.messaging.messagesRevoked) +
    safeDelta(current.messaging.readMarks, previous.messaging.readMarks) +
    msgErrors;

  const commentErrors = safeDelta(current.comments.errors, previous.comments.errors);
  const commentMutations =
    safeDelta(current.comments.created, previous.comments.created) +
    safeDelta(current.comments.replied, previous.comments.replied) +
    safeDelta(current.comments.edited, previous.comments.edited) +
    safeDelta(current.comments.deleted, previous.comments.deleted) +
    commentErrors;

  return Object.freeze({
    messagingOperations,
    messagingErrors: msgErrors,
    socialGraphErrors: safeDelta(current.socialGraph.errors, previous.socialGraph.errors),
    commentMutations,
    commentErrors,
    windowStartMs,
    windowEndMs,
  });
}

export function createSocialDeltaTracker(initialTimeMs = Date.now()): SocialDeltaTracker {
  let previous: SocialObservabilitySnapshot | null = null;
  let lastTimestampMs = initialTimeMs;

  return Object.freeze({
    sample(current, nowMs = Date.now()) {
      const result = computeSocialSnapshotDelta(previous, current, lastTimestampMs, nowMs);
      previous = current;
      lastTimestampMs = nowMs;
      return result;
    },
    reset() {
      previous = null;
    },
  });
}
