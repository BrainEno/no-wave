import assert from "node:assert/strict";
import test from "node:test";

import { SqliteNotionImportJobStore } from "../persistence/notion-import-job-store.ts";
import {
  NotionImportWorker,
  classifyNotionImportError,
} from "./notion-import-worker.ts";

function makeStore() {
  return new SqliteNotionImportJobStore(":memory:");
}

test("worker imports multi-page job cleanly and updates metrics", async () => {
  const store = makeStore();
  let now = 1_700_000_000_000;
  try {
    const enqueued = store.enqueue({
      ownerId: "user-1",
      idempotencyKey: "k-happy",
      items: [
        { pageId: "11111111-1111-1111-1111-111111111111", titleHint: "Chapter 1" },
        { pageId: "22222222-2222-2222-2222-222222222222", titleHint: "Chapter 2" },
        { pageId: "33333333-3333-3333-3333-333333333333", titleHint: "Chapter 3" },
      ],
      nowMs: now,
    });
    assert.equal(enqueued.kind, "created");

    const importedPages: string[] = [];
    const worker = new NotionImportWorker({
      store,
      now: () => now,
      importer: async (item) => {
        importedPages.push(item.pageId);
        now += 100;
        if (item.seq === 1) return { kind: "skipped" };
        return { kind: "imported", articleId: `art-${item.seq}` };
      },
    });

    const result = await worker.runOnce();
    assert.equal(result.kind, "succeeded");
    assert.equal(importedPages.length, 3);

    const idle = await worker.runOnce();
    assert.equal(idle.kind, "idle");

    const metrics = worker.getMetrics();
    assert.equal(metrics.claimed, 1);
    assert.equal(metrics.succeeded, 1);
    assert.equal(metrics.itemsImported, 2);
    assert.equal(metrics.itemsSkipped, 1);
    assert.equal(metrics.queueDepth.succeeded, 1);

    const items = store.listJobItems(enqueued.job.id);
    assert.deepEqual(
      items.map((i) => ({ seq: i.seq, state: i.state, articleId: i.articleId })),
      [
        { seq: 0, state: "imported", articleId: "art-0" },
        { seq: 1, state: "skipped", articleId: null },
        { seq: 2, state: "imported", articleId: "art-2" },
      ],
    );
  } finally {
    store.close();
  }
});

test("mid-flight crash recovery resumes from checkpoint without double-importing", async () => {
  const store = makeStore();
  let now = 1_700_000_000_000;
  try {
    const enqueued = store.enqueue({
      ownerId: "user-crash",
      idempotencyKey: "k-crash",
      items: [
        { pageId: "aaaa1111-1111-1111-1111-111111111111", titleHint: "P1" },
        { pageId: "bbbb2222-2222-2222-2222-222222222222", titleHint: "P2" },
        { pageId: "cccc3333-3333-3333-3333-333333333333", titleHint: "P3" },
      ],
      nowMs: now,
    });
    assert.equal(enqueued.kind, "created");

    // Simulate Worker 1 claiming the job, completing item 0, and dying mid-flight.
    const claimed = store.claimNextRunnable(now, 10_000, "worker-1-lease");
    assert.ok(claimed);
    const afterItem0 = store.recordItemOutcome({
      jobId: claimed.job.id,
      seq: 0,
      leaseToken: "worker-1-lease",
      expectedVersion: claimed.job.version,
      nowMs: now + 500,
      leaseMs: 10_000,
      state: "imported",
      articleId: "art-from-worker-1",
    });
    assert.ok(afterItem0);

    // Advance clock past lease expiry so Worker 2 can reclaim.
    now += 20_000;
    const processedByWorker2: string[] = [];
    const worker2 = new NotionImportWorker({
      store,
      now: () => now,
      leaseMs: 10_000,
      importer: async (item) => {
        processedByWorker2.push(item.pageId);
        return { kind: "imported", articleId: `art-w2-${item.seq}` };
      },
    });

    const outcome = await worker2.runOnce();
    assert.equal(outcome.kind, "succeeded");
    assert.deepEqual(processedByWorker2, [
      "bbbb2222-2222-2222-2222-222222222222",
      "cccc3333-3333-3333-3333-333333333333",
    ]);

    const items = store.listJobItems(enqueued.job.id);
    assert.equal(items[0].articleId, "art-from-worker-1");
    assert.equal(items[1].articleId, "art-w2-1");
    assert.equal(items[2].articleId, "art-w2-2");
  } finally {
    store.close();
  }
});

test("stale worker is fenced out cleanly when lease is reclaimed mid-import", async () => {
  const store = makeStore();
  let now = 1_700_000_000_000;
  try {
    store.enqueue({
      ownerId: "user-fence",
      idempotencyKey: "k-fence",
      items: [
        { pageId: "dddd1111-1111-1111-1111-111111111111", titleHint: "Slow Page" },
      ],
      nowMs: now,
    });

    const worker1 = new NotionImportWorker({
      store,
      now: () => now,
      leaseMs: 5_000,
      importer: async () => {
        // Simulate a GC pause longer than leaseMs, during which worker 2 reclaims.
        now += 15_000;
        const stolen = store.claimNextRunnable(now, 10_000, "worker-2-lease");
        assert.ok(stolen, "worker 2 should reclaim expired lease");
        return { kind: "imported", articleId: "stale-art" };
      },
    });

    const res = await worker1.runOnce();
    assert.equal(res.kind, "lease_lost");
    assert.equal(worker1.getMetrics().leaseLost, 1);
  } finally {
    store.close();
  }
});

test("retryable failures back off to dead_letter and recover after owner requeue", async () => {
  const store = makeStore();
  let now = 1_700_000_000_000;
  try {
    const enqueued = store.enqueue({
      ownerId: "user-retry",
      idempotencyKey: "k-retry",
      items: [
        { pageId: "eeee1111-1111-1111-1111-111111111111", titleHint: "Flaky Page" },
      ],
      nowMs: now,
      maxAttempts: 2,
    });
    assert.equal(enqueued.kind, "created");

    let shouldFail = true;
    const worker = new NotionImportWorker({
      store,
      now: () => now,
      importer: async () => {
        if (shouldFail) {
          const err = Object.assign(new Error("Too Many Requests"), { status: 429 });
          throw err;
        }
        return { kind: "imported", articleId: "art-recovered" };
      },
    });

    const attempt1 = await worker.runOnce();
    assert.equal(attempt1.kind, "retried");
    assert.equal(attempt1.errorCode, "rate_limited");

    // Advance past backoff window for attempt 2 -> exhausts maxAttempts -> dead_letter.
    now = attempt1.nextRunAt + 1;
    const attempt2 = await worker.runOnce();
    assert.equal(attempt2.kind, "dead_letter");
    assert.equal(attempt2.errorCode, "rate_limited");
    assert.equal(worker.getMetrics().deadLettered, 1);

    // Owner requeues dead-lettered job; upstream recovers.
    shouldFail = false;
    const requeued = store.requeueFailedOwnerJob(enqueued.job.id, "user-retry", now + 10);
    assert.ok(requeued);
    now += 20;

    const attempt3 = await worker.runOnce();
    assert.equal(attempt3.kind, "succeeded");
    assert.equal(worker.getMetrics().succeeded, 1);
  } finally {
    store.close();
  }
});

test("unauthorized_token fails fast while single-item page_not_found allows partial success", async () => {
  const store = makeStore();
  let now = 1_700_000_000_000;
  try {
    store.enqueue({
      ownerId: "user-auth",
      idempotencyKey: "k-unauth",
      items: [
        { pageId: "ffff1111-1111-1111-1111-111111111111", titleHint: "P1" },
        { pageId: "ffff2222-2222-2222-2222-222222222222", titleHint: "P2" },
      ],
      nowMs: now,
    });

    let calls = 0;
    const unauthWorker = new NotionImportWorker({
      store,
      now: () => now,
      importer: async () => {
        calls += 1;
        return { kind: "failed", code: "unauthorized_token" };
      },
    });
    const res1 = await unauthWorker.runOnce();
    assert.equal(res1.kind, "failed");
    assert.equal(res1.errorCode, "unauthorized_token");
    assert.equal(calls, 1, "should stop immediately on unauthorized_token");

    // Second job: page 0 is 404, page 1 succeeds -> job finishes failed while preserving page 1 import.
    const partialJob = store.enqueue({
      ownerId: "user-partial",
      idempotencyKey: "k-partial",
      items: [
        { pageId: "aaaa9999-1111-1111-1111-111111111111", titleHint: "Missing" },
        { pageId: "bbbb9999-2222-2222-2222-222222222222", titleHint: "Valid" },
      ],
      nowMs: now + 100,
    });
    assert.equal(partialJob.kind, "created");
    const partialWorker = new NotionImportWorker({
      store,
      now: () => now + 100,
      importer: async (item) => {
        if (item.seq === 0) return { kind: "failed", code: "page_not_found" };
        return { kind: "imported", articleId: "art-ok" };
      },
    });
    const res2 = await partialWorker.runOnce();
    assert.equal(res2.kind, "failed");
    assert.equal(res2.errorCode, "page_not_found");
    const partialItems = store.listJobItems(partialJob.job.id);
    assert.equal(partialItems[0].state, "failed");
    assert.equal(partialItems[1].state, "imported");
    assert.equal(partialItems[1].articleId, "art-ok");
  } finally {
    store.close();
  }
});

test("proactive lease renewal keeps long-running jobs alive and start() drains on abort", async () => {
  const store = makeStore();
  let now = 1_700_000_000_000;
  try {
    store.enqueue({
      ownerId: "user-long",
      idempotencyKey: "k-long",
      items: [
        { pageId: "12341111-1111-1111-1111-111111111111", titleHint: "Long 1" },
        { pageId: "12342222-2222-2222-2222-222222222222", titleHint: "Long 2" },
      ],
      nowMs: now,
    });

    const worker = new NotionImportWorker({
      store,
      now: () => now,
      leaseMs: 10_000,
      leaseRenewThresholdMs: 4_000,
      pollIntervalMs: 10,
      importer: async (item) => {
        // Consume 7s of a 10s lease on each item; proactive renew must extend before item 2.
        now += 7_000;
        return { kind: "imported", articleId: `long-${item.seq}` };
      },
    });

    const controller = new AbortController();
    const loop = worker.start(controller.signal);

    // Wait briefly for the worker to drain the queued job, then abort cleanly.
    await new Promise((resolve) => setTimeout(resolve, 40));
    controller.abort();
    await loop;

    assert.equal(worker.getMetrics().succeeded, 1);
    assert.equal(worker.getMetrics().itemsImported, 2);
  } finally {
    store.close();
  }
});

test("classifyNotionImportError maps HTTP statuses and network error codes deterministically", () => {
  assert.equal(classifyNotionImportError({ status: 429 }), "rate_limited");
  assert.equal(classifyNotionImportError({ status: 401 }), "unauthorized_token");
  assert.equal(classifyNotionImportError({ status: 404 }), "page_not_found");
  assert.equal(classifyNotionImportError({ status: 413 }), "payload_too_large");
  assert.equal(classifyNotionImportError({ status: 503 }), "upstream_unavailable");
  assert.equal(classifyNotionImportError({ code: "ETIMEDOUT" }), "upstream_timeout");
  assert.equal(classifyNotionImportError({ code: "ECONNRESET" }), "network_error");
  assert.equal(classifyNotionImportError(new Error("boom")), "internal_error");
});

test("graceful abort mid-job releases lease without consuming retry attempts and resumes cleanly", async () => {
  const store = makeStore({ maxAttempts: 1 });
  const now = 1_700_000_000_000;
  try {
    const enqueued = store.enqueue({
      ownerId: "user-abort",
      idempotencyKey: "k-abort",
      items: [
        { pageId: "aaaa1111-1111-1111-1111-111111111111", titleHint: "Page 1" },
        { pageId: "bbbb2222-2222-2222-2222-222222222222", titleHint: "Page 2" },
      ],
      nowMs: now,
    });
    assert.equal(enqueued.kind, "created");

    const controller = new AbortController();
    const worker1 = new NotionImportWorker({
      store,
      now: () => now,
      importer: async (item) => {
        if (item.seq === 0) {
          controller.abort();
          return { kind: "imported", articleId: "art-1" };
        }
        throw new Error("should not reach page 2 after abort");
      },
    });

    const firstResult = await worker1.runOnce(controller.signal);
    assert.equal(firstResult.kind, "released");

    const midJob = store.getVisibleJob(enqueued.job.id, "user-abort");
    assert.ok(midJob);
    assert.equal(midJob.state, "queued");
    assert.equal(midJob.attempts, 0, "graceful abort must not burn retry budget");
    assert.equal(midJob.completed, 1);

    // Next worker resumes from item 1 and completes even with maxAttempts=1.
    const worker2 = new NotionImportWorker({
      store,
      now: () => now + 50,
      importer: async (item) => {
        assert.equal(item.seq, 1);
        return { kind: "imported", articleId: "art-2" };
      },
    });
    const secondResult = await worker2.runOnce();
    assert.equal(secondResult.kind, "succeeded");
    assert.equal(secondResult.imported, 2);
  } finally {
    store.close();
  }
});
