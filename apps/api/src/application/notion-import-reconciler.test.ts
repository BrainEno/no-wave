import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_NOTION_RETRY_POLICY } from "../domain/notion-import-queue.ts";
import { SqliteNotionImportJobStore } from "../persistence/notion-import-job-store.ts";
import { reconcileNotionImportQueue } from "./notion-import-reconciler.ts";

const PAGE_A = "11111111-2222-3333-4444-555555555555";
const PAGE_B = "66666666-7777-8888-9999-aaaaaaaaaaaa";

test("dryRun reconciler detects expired leases and aged dead-letter jobs without mutating state", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:", {
    ...DEFAULT_NOTION_RETRY_POLICY,
    maxAttempts: 1,
  });
  t.after(() => store.close());

  const t0 = 1_760_000_000_000;
  const j1 = store.enqueue({
    ownerId: "owner-1",
    idempotencyKey: "stuck-1",
    items: [{ pageId: PAGE_A, titleHint: "卡住任务" }],
    nowMs: t0,
  });
  assert.equal(j1.kind, "created");
  const c1 = store.claimNextRunnable(t0, 5_000, "tok-1");
  assert.ok(c1);

  const j2 = store.enqueue({
    ownerId: "owner-2",
    idempotencyKey: "dl-1",
    items: [{ pageId: PAGE_B, titleHint: "死信任务" }],
    nowMs: t0 + 10,
  });
  assert.equal(j2.kind, "created");
  const c2 = store.claimNextRunnable(t0 + 10, 5_000, "tok-2");
  assert.ok(c2);
  store.scheduleRetry(c2.job.id, "tok-2", c2.job.version, t0 + 100, "upstream_unavailable");

  // Audit 2 hours later in dryRun mode
  const report = reconcileNotionImportQueue(store, {
    nowMs: t0 + 7_200_000,
    ownerIds: ["owner-1", "owner-2"],
    deadLetterMaxAgeMs: 3_600_000,
    dryRun: true,
  });

  assert.equal(report.dryRun, true);
  assert.equal(report.inspectedJobs, 2);
  assert.equal(report.requeuedJobIds.length, 0);
  const kinds = report.anomalies.map((a) => a.kind);
  assert.ok(kinds.includes("expired_lease"));
  assert.ok(kinds.includes("dead_letter_aged"));
  assert.equal(store.countByState().dead_letter, 1);
});

test("reconciler with dryRun=false enforces maxRequeuePerRun cap on aged dead-letter jobs", (t) => {
  const store = new SqliteNotionImportJobStore(":memory:", {
    ...DEFAULT_NOTION_RETRY_POLICY,
    maxAttempts: 1,
    maxActiveJobsPerOwner: 5,
  });
  t.after(() => store.close());

  const t0 = 1_760_000_000_000;
  for (let i = 0; i < 3; i += 1) {
    store.enqueue({
      ownerId: "owner-batch",
      idempotencyKey: `dl-${i}`,
      items: [{ pageId: PAGE_A, titleHint: `DL ${i}` }],
      nowMs: t0 + i * 10,
    });
    const claimed = store.claimNextRunnable(t0 + i * 10, 5_000, `tok-${i}`);
    assert.ok(claimed);
    store.scheduleRetry(
      claimed.job.id,
      `tok-${i}`,
      claimed.job.version,
      t0 + i * 10 + 5,
      "rate_limited",
    );
  }
  assert.equal(store.countByState().dead_letter, 3);

  const report = reconcileNotionImportQueue(store, {
    nowMs: t0 + 4_000_000,
    ownerIds: ["owner-batch"],
    deadLetterMaxAgeMs: 1_000_000,
    dryRun: false,
    maxRequeuePerRun: 2,
  });

  assert.equal(report.dryRun, false);
  assert.equal(report.requeuedJobIds.length, 2);
  assert.equal(store.countByState().queued, 2);
  assert.equal(store.countByState().dead_letter, 1);
});
