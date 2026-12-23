import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_NOTION_RETRY_POLICY,
  computeRetryBackoffMs,
  sanitizeNotionImportItemRef,
} from "../domain/notion-import-queue.ts";
import { SqliteNotionImportJobStore } from "./notion-import-job-store.ts";

const PAGE_A = "11111111-1111-4111-8111-111111111111";
const PAGE_B = "22222222-2222-4222-8222-222222222222";
const PAGE_C = "33333333-3333-4333-8333-333333333333";

test("enqueue enforces idempotency, owner concurrency quota, and secret hygiene", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:", {
    ...DEFAULT_NOTION_RETRY_POLICY,
    maxActiveJobsPerOwner: 2,
  });
  t.after(() => store.close());

  const now = 1_760_000_000_000;

  // Rejects secrets or signed URLs in title hints.
  assert.throws(
    () =>
      sanitizeNotionImportItemRef({
        pageId: PAGE_A,
        titleHint: "Bearer secret_abc123",
      }),
    /secrets/i,
  );

  const first = store.enqueue({
    ownerId: "author-1",
    idempotencyKey: "idem-a",
    items: [{ pageId: PAGE_A, titleHint: "第一章" }],
    nowMs: now,
  });
  assert.equal(first.kind, "created");

  // Same owner + idempotencyKey returns existing job without creating a duplicate.
  const duplicate = store.enqueue({
    ownerId: "author-1",
    idempotencyKey: "idem-a",
    items: [{ pageId: PAGE_A, titleHint: "第一章" }],
    nowMs: now + 1000,
  });
  assert.equal(duplicate.kind, "existing");
  if (first.kind === "created" && duplicate.kind === "existing") {
    assert.equal(duplicate.job.id, first.job.id);
  }

  // Second active job succeeds; third hits per-owner concurrency quota.
  const second = store.enqueue({
    ownerId: "author-1",
    idempotencyKey: "idem-b",
    items: [{ pageId: PAGE_B, titleHint: "第二章" }],
    nowMs: now + 2000,
  });
  assert.equal(second.kind, "created");

  const third = store.enqueue({
    ownerId: "author-1",
    idempotencyKey: "idem-c",
    items: [{ pageId: PAGE_C, titleHint: "第三章" }],
    nowMs: now + 3000,
  });
  assert.equal(third.kind, "quota_exceeded");
  if (third.kind === "quota_exceeded") {
    assert.equal(third.activeCount, 2);
    assert.equal(third.limit, 2);
  }

  // Different owner is unaffected by author-1's quota.
  const otherOwner = store.enqueue({
    ownerId: "author-2",
    idempotencyKey: "idem-a",
    items: [{ pageId: PAGE_A, titleHint: "另一作者" }],
    nowMs: now + 4000,
  });
  assert.equal(otherOwner.kind, "created");
});

test("owner visibility never discloses another owner's job or internal lease tokens", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:");
  t.after(() => store.close());

  const now = 1_760_000_000_000;
  const created = store.enqueue({
    ownerId: "author-1",
    idempotencyKey: "vis-1",
    items: [{ pageId: PAGE_A, titleHint: "草稿" }],
    nowMs: now,
  });
  assert.equal(created.kind, "created");
  if (created.kind !== "created") return;

  const claimed = store.claimNextRunnable(now, 30_000, "lease-secret-token");
  assert.ok(claimed);
  assert.equal(claimed.job.leaseToken, "lease-secret-token");

  const ownView = store.getVisibleJob(created.job.id, "author-1");
  assert.ok(ownView);
  assert.equal(ownView.leaseToken, null);
  assert.equal(ownView.state, "running");

  const otherView = store.getVisibleJob(created.job.id, "author-2");
  assert.equal(otherView, null);
});

test("atomic lease acquisition, expiry reclamation, and stale-worker fencing hold", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:");
  t.after(() => store.close());

  const t0 = 1_760_000_000_000;
  const created = store.enqueue({
    ownerId: "author-1",
    idempotencyKey: "lease-1",
    items: [
      { pageId: PAGE_A, titleHint: "第一篇" },
      { pageId: PAGE_B, titleHint: "第二篇" },
    ],
    nowMs: t0,
  });
  assert.equal(created.kind, "created");

  // Worker 1 claims the job.
  const claim1 = store.claimNextRunnable(t0, 10_000, "worker-1-lease");
  assert.ok(claim1);
  assert.equal(claim1.job.version, 1);
  assert.equal(claim1.items.length, 2);

  // While lease is active, Worker 2 gets nothing.
  assert.equal(store.claimNextRunnable(t0 + 5_000, 10_000, "worker-2-lease"), null);

  // Worker 1 finishes item 0 before crashing.
  const afterItem0 = store.recordItemOutcome({
    jobId: claim1.job.id,
    seq: 0,
    leaseToken: "worker-1-lease",
    expectedVersion: claim1.job.version,
    nowMs: t0 + 2_000,
    leaseMs: 10_000,
    state: "imported",
    articleId: "art-100",
  });
  assert.ok(afterItem0);
  assert.equal(afterItem0.completed, 1);
  assert.equal(afterItem0.version, 2);

  // Lease expires at t0 + 12_000; Worker 2 reclaims with a fresh token.
  const claim2 = store.claimNextRunnable(t0 + 15_000, 10_000, "worker-2-lease");
  assert.ok(claim2);
  assert.equal(claim2.job.version, 3);
  assert.equal(claim2.job.attempts, 2);
  assert.equal(claim2.items[0]!.state, "imported");
  assert.equal(claim2.items[1]!.state, "pending");

  // Stale Worker 1 cannot write item 1 or complete the job.
  assert.equal(
    store.recordItemOutcome({
      jobId: claim1.job.id,
      seq: 1,
      leaseToken: "worker-1-lease",
      expectedVersion: afterItem0.version,
      nowMs: t0 + 16_000,
      leaseMs: 10_000,
      state: "imported",
      articleId: "art-stale",
    }),
    null,
  );

  // Worker 2 finishes item 1 and completes the job.
  const afterItem1 = store.recordItemOutcome({
    jobId: claim2.job.id,
    seq: 1,
    leaseToken: "worker-2-lease",
    expectedVersion: claim2.job.version,
    nowMs: t0 + 16_000,
    leaseMs: 10_000,
    state: "imported",
    articleId: "art-101",
  });
  assert.ok(afterItem1);
  assert.equal(afterItem1.completed, 2);

  const done = store.completeJob(
    afterItem1.id,
    "worker-2-lease",
    afterItem1.version,
    t0 + 17_000,
    "succeeded",
  );
  assert.ok(done);
  assert.equal(done.state, "succeeded");
  assert.equal(done.leaseToken, null);
  assert.ok(done.finishedAt !== null);
});

test("retry backoff transitions to dead_letter after maxAttempts and supports owner requeue", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:", {
    ...DEFAULT_NOTION_RETRY_POLICY,
    maxAttempts: 2,
    baseDelayMs: 5_000,
  });
  t.after(() => store.close());

  let now = 1_760_000_000_000;
  const created = store.enqueue({
    ownerId: "author-1",
    idempotencyKey: "retry-1",
    items: [{ pageId: PAGE_A, titleHint: "重试测试" }],
    nowMs: now,
  });
  assert.equal(created.kind, "created");

  // Attempt 1 fails with rate_limited -> requeued with 5000ms backoff.
  const claim1 = store.claimNextRunnable(now, 10_000, "tok-1");
  assert.ok(claim1);
  const retry1 = store.scheduleRetry(
    claim1.job.id,
    "tok-1",
    claim1.job.version,
    now + 1_000,
    "rate_limited",
  );
  assert.ok(retry1);
  assert.equal(retry1.state, "queued");
  assert.equal(retry1.nextRunAt, now + 1_000 + computeRetryBackoffMs(1));

  // Not runnable before nextRunAt.
  assert.equal(store.claimNextRunnable(now + 2_000, 10_000, "tok-2"), null);

  // Attempt 2 runs and exhausts maxAttempts -> dead_letter.
  now = retry1.nextRunAt;
  const claim2 = store.claimNextRunnable(now, 10_000, "tok-2");
  assert.ok(claim2);
  const dead = store.scheduleRetry(
    claim2.job.id,
    "tok-2",
    claim2.job.version,
    now + 500,
    "upstream_unavailable",
  );
  assert.ok(dead);
  assert.equal(dead.state, "dead_letter");
  assert.equal(dead.lastErrorCode, "upstream_unavailable");
  assert.equal(store.countByState().dead_letter, 1);

  // Non-owner cannot requeue; owner can requeue cleanly.
  assert.equal(store.requeueFailedOwnerJob(dead.id, "other-author", now + 1_000), null);
  const requeued = store.requeueFailedOwnerJob(dead.id, "author-1", now + 1_000);
  assert.ok(requeued);
  assert.equal(requeued.state, "queued");
  assert.equal(requeued.attempts, 0);
});

test("expired crash-looped leases transition to dead_letter at maxAttempts instead of spinning infinitely", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:", {
    ...DEFAULT_NOTION_RETRY_POLICY,
    maxAttempts: 2,
  });
  t.after(() => store.close());

  let now = 1_760_000_000_000;
  const created = store.enqueue({
    ownerId: "author-crash",
    idempotencyKey: "crash-loop-1",
    items: [{ pageId: PAGE_A, titleHint: "崩溃恢复" }],
    nowMs: now,
  });
  assert.equal(created.kind, "created");

  // Worker 1 claims (attempt 1) and crashes without renewing.
  const c1 = store.claimNextRunnable(now, 5_000, "crash-1");
  assert.ok(c1);
  assert.equal(c1.job.attempts, 1);

  // Worker 2 reclaims after lease expiry (attempt 2 = maxAttempts) and also crashes.
  now += 6_000;
  const c2 = store.claimNextRunnable(now, 5_000, "crash-2");
  assert.ok(c2);
  assert.equal(c2.job.attempts, 2);

  // Worker 3 polls after second lease expires: must dead-letter instead of reclaiming attempt 3.
  now += 6_000;
  const c3 = store.claimNextRunnable(now, 5_000, "crash-3");
  assert.equal(c3, null);

  const visible = store.getVisibleJob(created.job.id, "author-crash");
  assert.ok(visible);
  assert.equal(visible.state, "dead_letter");
  assert.equal(visible.lastErrorCode, "lease_lost");
  assert.equal(visible.attempts, 2);
  assert.ok(visible.finishedAt !== null);
});

test("releaseLease returns a running job to queued without burning a retry attempt", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:");
  t.after(() => store.close());

  const now = 1_760_000_000_000;
  const created = store.enqueue({
    ownerId: "author-graceful",
    idempotencyKey: "graceful-1",
    items: [{ pageId: PAGE_A, titleHint: "优雅停机" }],
    nowMs: now,
  });
  assert.equal(created.kind, "created");

  const claimed = store.claimNextRunnable(now, 10_000, "graceful-tok-1");
  assert.ok(claimed);
  assert.equal(claimed.job.attempts, 1);

  const released = store.releaseLease(
    claimed.job.id,
    "graceful-tok-1",
    claimed.job.version,
    now + 1_000,
  );
  assert.ok(released);
  assert.equal(released.state, "queued");
  assert.equal(released.attempts, 0);
  assert.equal(released.leaseToken, null);
  assert.equal(released.nextRunAt, now + 1_000);
});
