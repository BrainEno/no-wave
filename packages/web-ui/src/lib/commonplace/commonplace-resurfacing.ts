/**
 * Literary Spaced Resurfacing Engine (Readwise-style Daily Commonplace Digest).
 *
 * Uses a calm, non-gamified literary resurfacing curve (`1d -> 3d -> 7d -> 21d -> 60d`)
 * designed for serious reading rather than flashcard drilling:
 * - Balances daily review sessions across distinct works/authors so one long book
 *   never dominates the reader's morning digest.
 * - Prioritizes overdue passages, favorites, and passages with reader margin notes.
 */

import type { CommonplaceEntry, PassageReviewState } from "./commonplace-store.ts";

export const RESURFACING_INTERVALS_DAYS = [1, 3, 7, 21, 60] as const;
const DAY_MS = 86_400_000;

export type ResurfacingAction = "keep" | "resurface_soon" | "archive" | "restore";

export interface DailyDigestSummary {
  readonly dueCount: number;
  readonly archivedCount: number;
  readonly reviewedTotal: number;
  readonly selected: readonly CommonplaceEntry[];
}

/** Computes the next review state after a reader takes an action on a passage. */
export function applyResurfacingAction(
  current: PassageReviewState,
  action: ResurfacingAction,
  nowMs: number = Date.now(),
): PassageReviewState {
  switch (action) {
    case "keep": {
      const nextStepIdx = Math.min(
        RESURFACING_INTERVALS_DAYS.length - 1,
        current.reviewCount + 1,
      );
      const nextInterval = RESURFACING_INTERVALS_DAYS[nextStepIdx]!;
      return {
        reviewCount: current.reviewCount + 1,
        intervalDays: nextInterval,
        lastReviewedAt: nowMs,
        nextReviewAt: nowMs + nextInterval * DAY_MS,
        status: "active",
      };
    }
    case "resurface_soon":
      return {
        reviewCount: current.reviewCount,
        intervalDays: 1,
        lastReviewedAt: nowMs,
        nextReviewAt: nowMs + DAY_MS,
        status: "active",
      };
    case "archive":
      return {
        ...current,
        lastReviewedAt: nowMs,
        status: "archived",
      };
    case "restore":
      return {
        ...current,
        status: "active",
        nextReviewAt: nowMs,
      };
  }
}

function priorityScore(entry: CommonplaceEntry, nowMs: number): number {
  const overdueDays = Math.max(0, (nowMs - entry.review.nextReviewAt) / DAY_MS);
  let score = Math.min(overdueDays, 90);
  if (entry.favorite) score += 12;
  if (entry.passage.note.trim().length > 0) score += 6;
  if (entry.review.reviewCount === 0) score += 4;
  return score;
}

/**
 * Selects up to `limit` due passages for the reader's Daily Commonplace Digest,
 * enforcing work-level diversity (round-robin across works before taking a second
 * quote from the same work).
 */
export function buildDailyResurfacingDigest(
  entries: readonly CommonplaceEntry[],
  options: { nowMs?: number; limit?: number } = {},
): DailyDigestSummary {
  const nowMs = options.nowMs ?? Date.now();
  const limit = Math.max(1, Math.min(options.limit ?? 5, 25));

  let archivedCount = 0;
  let reviewedTotal = 0;
  const due: CommonplaceEntry[] = [];

  for (const entry of entries) {
    if (entry.review.status === "archived") {
      archivedCount += 1;
      continue;
    }
    if (entry.review.reviewCount > 0) {
      reviewedTotal += 1;
    }
    if (entry.review.nextReviewAt <= nowMs) {
      due.push(entry);
    }
  }

  due.sort(
    (a, b) =>
      priorityScore(b, nowMs) - priorityScore(a, nowMs) ||
      a.review.nextReviewAt - b.review.nextReviewAt ||
      a.key.localeCompare(b.key),
  );

  // Round-robin by work slug so the digest represents diverse readings.
  const buckets = new Map<string, CommonplaceEntry[]>();
  for (const entry of due) {
    const list = buckets.get(entry.slug);
    if (list) list.push(entry);
    else buckets.set(entry.slug, [entry]);
  }

  const selected: CommonplaceEntry[] = [];
  const queue = [...buckets.values()];
  while (selected.length < limit && queue.length > 0) {
    for (let i = 0; i < queue.length && selected.length < limit; i += 1) {
      const next = queue[i]!.shift();
      if (next) selected.push(next);
    }
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i]!.length === 0) queue.splice(i, 1);
    }
  }

  return {
    dueCount: due.length,
    archivedCount,
    reviewedTotal,
    selected,
  };
}
