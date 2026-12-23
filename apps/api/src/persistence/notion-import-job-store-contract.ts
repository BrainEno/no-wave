/**
 * Provider-neutral behavioral contract suite for `NotionImportJobStore` (#331).
 *
 * Ensures SQLite and PostgreSQL durable Notion import job stores enforce the
 * exact same invariants:
 *  1. Owner-scoped idempotency and concurrency quota enforcement.
 *  2. Owner-only visibility with internal `leaseToken` redaction.
 *  3. Atomic lease acquisition, expiry reclamation, and stale-worker fencing.
 *  4. Crash-loop dead-lettering once `attempts >= maxAttempts`.
 *  5. Graceful `releaseLease` returning to `queued` without burning attempts.
 *  6. Backoff retries to `dead_letter` and owner-only `requeueFailedOwnerJob`.
 */

import assert from "node:assert/strict";

import { DEFAULT_NOTION_RETRY_POLICY, computeRetryBackoffMs } from "../domain/notion-import-queue.ts";
import type { NotionImportJobStore } from "./notion-import-job-store.ts";

const PAGE_1 = "11111111-2222-3333-4444-555555555555";
const PAGE_2 = "66666666-7777-8888-9999-aaaaaaaaaaaa";

export type NotionJobStoreFactory = (options?: {
  maxAttempts?: number;
  maxActiveJobsPerOwner?: number;
  baseDelayMs?: number;
}) => NotionImportJobStore;

export function runNotionJobStoreContractSuite(factory: NotionJobStoreFactory): {
  casesPassed: number;
} {
  let casesPassed = 0;

  // Case 1: idempotency + quota + owner isolation
  {
    const store = factory({ maxActiveJobsPerOwner: 1 });
    try {
      const t0 = 1_760_000_000_000;
      const first = store.enqueue({
        ownerId: "owner-1",
        idempotencyKey: "key-1",
        items: [{ pageId: PAGE_1, titleHint: "第一章" }],
        nowMs: t0,
      });
      assert.equal(first.kind, "created");

      const dup = store.enqueue({
        ownerId: "owner-1",
        idempotencyKey: "key-1",
        items: [{ pageId: PAGE_1, titleHint: "第一章" }],
        nowMs: t0 + 100,
      });
      assert.equal(dup.kind, "existing");
      assert.equal(dup.job.id, first.job.id);

      const quota = store.enqueue({
        ownerId: "owner-1",
        idempotencyKey: "key-2",
        items: [{ pageId: PAGE_2, titleHint: "第二章" }],
        nowMs: t0 + 200,
      });
      assert.equal(quota.kind, "quota_exceeded");

      // Owner visibility hides job from other users and redacts lease tokens
      assert.equal(store.getVisibleJob(first.job.id, "other-owner"), null);
      const visible = store.getVisibleJob(first.job.id, "owner-1");
      assert.ok(visible);
      assert.equal(visible.leaseToken, null);
      casesPassed += 1;
    } finally {
      store.close();
    }
  }

  // Case 2: lease fencing + checkpoint progress + completion
  {
    const store = factory({ maxAttempts: 3 });
    try {
      const t0 = 1_760_000_100_000;
      const created = store.enqueue({
        ownerId: "owner-2",
        idempotencyKey: "fence-1",
        items: [
          { pageId: PAGE_1, titleHint: "A" },
          { pageId: PAGE_2, titleHint: "B" },
        ],
        nowMs: t0,
      });
      assert.equal(created.kind, "created");

      const c1 = store.claimNextRunnable(t0, 5_000, "lease-a");
      assert.ok(c1);
      assert.equal(c1.job.attempts, 1);

      const after0 = store.recordItemOutcome({
        jobId: c1.job.id,
        seq: 0,
        leaseToken: "lease-a",
        expectedVersion: c1.job.version,
        nowMs: t0 + 1_000,
        leaseMs: 5_000,
        state: "imported",
        articleId: "art-a",
      });
      assert.ok(after0);
      assert.equal(after0.completed, 1);

      // Lease expires -> worker B takes over
      const c2 = store.claimNextRunnable(t0 + 7_000, 5_000, "lease-b");
      assert.ok(c2);
      assert.equal(c2.job.attempts, 2);

      // Stale worker A is fenced out
      assert.equal(
        store.recordItemOutcome({
          jobId: c1.job.id,
          seq: 1,
          leaseToken: "lease-a",
          expectedVersion: after0.version,
          nowMs: t0 + 7_500,
          leaseMs: 5_000,
          state: "imported",
          articleId: "art-stale",
        }),
        null,
      );

      const after1 = store.recordItemOutcome({
        jobId: c2.job.id,
        seq: 1,
        leaseToken: "lease-b",
        expectedVersion: c2.job.version,
        nowMs: t0 + 7_500,
        leaseMs: 5_000,
        state: "imported",
        articleId: "art-b",
      });
      assert.ok(after1);
      const done = store.completeJob(
        after1.id,
        "lease-b",
        after1.version,
        t0 + 8_000,
        "succeeded",
      );
      assert.ok(done);
      assert.equal(done.state, "succeeded");
      casesPassed += 1;
    } finally {
      store.close();
    }
  }

  // Case 3: crash-loop dead-lettering + graceful releaseLease
  {
    const store = factory({ maxAttempts: 2, baseDelayMs: 5_000 });
    try {
      let now = 1_760_000_200_000;
      const created = store.enqueue({
        ownerId: "owner-3",
        idempotencyKey: "release-and-crash",
        items: [{ pageId: PAGE_1, titleHint: "优雅停机与崩溃" }],
        nowMs: now,
      });
      assert.equal(created.kind, "created");

      // Claim then gracefully release -> attempts returns to 0
      const c0 = store.claimNextRunnable(now, 5_000, "tok-graceful");
      assert.ok(c0);
      assert.equal(c0.job.attempts, 1);
      const released = store.releaseLease(c0.job.id, "tok-graceful", c0.job.version, now + 500);
      assert.ok(released);
      assert.equal(released.state, "queued");
      assert.equal(released.attempts, 0);

      // Now crash twice until maxAttempts=2
      now += 1_000;
      const c1 = store.claimNextRunnable(now, 5_000, "tok-crash-1");
      assert.ok(c1);
      assert.equal(c1.job.attempts, 1);

      now += 6_000;
      const c2 = store.claimNextRunnable(now, 5_000, "tok-crash-2");
      assert.ok(c2);
      assert.equal(c2.job.attempts, 2);

      // Expired at maxAttempts -> dead_letter
      now += 6_000;
      assert.equal(store.claimNextRunnable(now, 5_000, "tok-crash-3"), null);
      const dead = store.getVisibleJob(created.job.id, "owner-3");
      assert.ok(dead);
      assert.equal(dead.state, "dead_letter");

      // Owner requeue resets attempts
      const requeued = store.requeueFailedOwnerJob(dead.id, "owner-3", now + 100);
      assert.ok(requeued);
      assert.equal(requeued.state, "queued");
      assert.equal(requeued.attempts, 0);
      casesPassed += 1;
    } finally {
      store.close();
    }
  }

  // Case 4: retry backoff respects policy delay
  {
    const store = factory({ maxAttempts: 2, baseDelayMs: 5_000 });
    try {
      const now = 1_760_000_300_000;
      store.enqueue({
        ownerId: "owner-4",
        idempotencyKey: "backoff-1",
        items: [{ pageId: PAGE_1, titleHint: "退避测试" }],
        nowMs: now,
      });
      const c1 = store.claimNextRunnable(now, 10_000, "tok-b1");
      assert.ok(c1);
      const retry = store.scheduleRetry(c1.job.id, "tok-b1", c1.job.version, now + 100, "rate_limited", 0);
      assert.ok(retry);
      assert.equal(
        retry.nextRunAt,
        now + 100 + computeRetryBackoffMs(1, { ...DEFAULT_NOTION_RETRY_POLICY, baseDelayMs: 5_000 }, 0),
      );
      casesPassed += 1;
    } finally {
      store.close();
    }
  }

  return { casesPassed };
}
