import assert from "node:assert/strict";
import test from "node:test";

import { SqliteNotionImportJobStore } from "../persistence/notion-import-job-store.ts";
import { NotionImportService } from "./notion-import-service.ts";
import { NotionImportWorker } from "./notion-import-worker.ts";

test("service validates input, deduplicates pages, and enforces secret hygiene", () => {
  const store = new SqliteNotionImportJobStore(":memory:");
  let now = 1_700_000_000_000;
  const service = new NotionImportService({ store, now: () => now, maxItemsPerJob: 2 });

  try {
    assert.equal(
      service.submitImport({ ownerId: "", idempotencyKey: "k", items: [] }).kind,
      "invalid_input",
    );
    assert.equal(
      service.submitImport({ ownerId: "u1", idempotencyKey: "", items: [] }).kind,
      "invalid_input",
    );
    assert.equal(
      service.submitImport({ ownerId: "u1", idempotencyKey: "k1", items: [] }).kind,
      "invalid_input",
    );
    assert.equal(
      service.submitImport({
        ownerId: "u1",
        idempotencyKey: "k-too-many",
        items: [
          { pageId: "11111111-1111-1111-1111-111111111111" },
          { pageId: "22222222-2222-2222-2222-222222222222" },
          { pageId: "33333333-3333-3333-3333-333333333333" },
        ],
      }).kind,
      "invalid_input",
    );
    assert.equal(
      service.submitImport({
        ownerId: "u1",
        idempotencyKey: "k-secret",
        items: [
          {
            pageId: "11111111-1111-1111-1111-111111111111",
            titleHint: "Bearer secret_abc123",
          },
        ],
      }).kind,
      "invalid_input",
    );

    // Duplicate pageIds within the same submission collapse to one item.
    const created = service.submitImport({
      ownerId: "u1",
      idempotencyKey: "k-dedupe",
      items: [
        { pageId: "11111111-1111-1111-1111-111111111111", titleHint: "First" },
        { pageId: "11111111-1111-1111-1111-111111111111", titleHint: "Duplicate" },
      ],
    });
    assert.equal(created.kind, "created");
    assert.equal(created.detail.items.length, 1);
    assert.equal(created.detail.progress.percent, 0);
    assert.equal(created.detail.progress.remaining, 1);

    // Same idempotency key returns deduplicated result.
    const dup = service.submitImport({
      ownerId: "u1",
      idempotencyKey: "k-dedupe",
      items: [{ pageId: "11111111-1111-1111-1111-111111111111" }],
    });
    assert.equal(dup.kind, "deduplicated");
    assert.equal(dup.detail.job.id, created.detail.job.id);
  } finally {
    store.close();
  }
});

test("service isolates owner reads, cancel, requeue, and reports queue health", async () => {
  const store = new SqliteNotionImportJobStore(":memory:");
  let now = 1_700_000_000_000;
  const service = new NotionImportService({
    store,
    now: () => now,
    deadLetterAlertThreshold: 1,
  });

  try {
    const sub = service.submitImport({
      ownerId: "owner-a",
      idempotencyKey: "k-a1",
      items: [{ pageId: "aaaa1111-1111-1111-1111-111111111111", titleHint: "Essay" }],
      maxAttempts: 1,
    });
    assert.equal(sub.kind, "created");

    // Cross-owner isolation.
    assert.equal(service.getJob(sub.detail.job.id, "owner-b"), null);
    assert.equal(service.cancelJob(sub.detail.job.id, "owner-b"), null);
    assert.equal(service.listJobs("owner-b").length, 0);
    assert.equal(service.listJobs("owner-a").length, 1);

    // Healthy before any dead-letter.
    const healthBefore = service.getQueueHealth();
    assert.equal(healthBefore.healthy, true);
    assert.equal(healthBefore.activeJobs, 1);

    // Exhaust retries via worker -> dead_letter -> health becomes unhealthy.
    const worker = new NotionImportWorker({
      store,
      now: () => now,
      importer: async () => ({ kind: "failed", code: "upstream_unavailable" }),
    });
    const run = await worker.runOnce();
    assert.equal(run.kind, "dead_letter");

    const healthDegraded = service.getQueueHealth();
    assert.equal(healthDegraded.healthy, false);
    assert.equal(healthDegraded.deadLetterJobs, 1);

    // Owner B cannot requeue Owner A's job; Owner A can.
    assert.equal(service.requeueJob(sub.detail.job.id, "owner-b"), null);
    const requeued = service.requeueJob(sub.detail.job.id, "owner-a");
    assert.ok(requeued);
    assert.equal(requeued.job.state, "queued");

    // Owner A cancels the requeued job.
    const cancelled = service.cancelJob(sub.detail.job.id, "owner-a");
    assert.ok(cancelled);
    assert.equal(cancelled.job.state, "cancelled");
    assert.equal(cancelled.progress.terminal, true);
  } finally {
    store.close();
  }
});
