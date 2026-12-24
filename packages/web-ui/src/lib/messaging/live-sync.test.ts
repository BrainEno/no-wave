import assert from "node:assert/strict";
import test from "node:test";
import {
  computeNextSyncIntervalMs,
  createLiveSyncController,
  formatSyncStatusLabel,
} from "./live-sync.ts";

test("computeNextSyncIntervalMs steps up on idle and backs off exponentially on errors", () => {
  const base = {
    baseIntervalMs: 4_000,
    maxIdleIntervalMs: 30_000,
    maxErrorBackoffMs: 60_000,
    idleStepThreshold: 3,
  };
  assert.equal(computeNextSyncIntervalMs({ ...base, consecutiveErrors: 0, consecutiveNoChange: 0 }), 4_000);
  assert.equal(computeNextSyncIntervalMs({ ...base, consecutiveErrors: 0, consecutiveNoChange: 2 }), 4_000);
  assert.equal(computeNextSyncIntervalMs({ ...base, consecutiveErrors: 0, consecutiveNoChange: 3 }), 6_000);
  assert.equal(computeNextSyncIntervalMs({ ...base, consecutiveErrors: 0, consecutiveNoChange: 30 }), 30_000);
  assert.equal(computeNextSyncIntervalMs({ ...base, consecutiveErrors: 1, consecutiveNoChange: 0 }), 8_000);
  assert.equal(computeNextSyncIntervalMs({ ...base, consecutiveErrors: 2, consecutiveNoChange: 0 }), 16_000);
  assert.equal(computeNextSyncIntervalMs({ ...base, consecutiveErrors: 6, consecutiveNoChange: 0 }), 60_000);
});

test("createLiveSyncController supports start, pause, resume, error backoff, and recovery", async () => {
  const scheduled: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  let nowMs = 1_000_000;
  let outcomes: Array<{ ok: boolean; changed?: boolean }> = [
    { ok: true, changed: false },
    { ok: false },
    { ok: true, changed: true },
  ];
  const statuses: string[] = [];

  const controller = createLiveSyncController(
    async () => outcomes.shift() ?? { ok: true, changed: false },
    {
      baseIntervalMs: 2_000,
      maxIdleIntervalMs: 12_000,
      maxErrorBackoffMs: 32_000,
      idleStepThreshold: 2,
      now: () => nowMs,
      setTimer: (fn, ms) => {
        const entry = { fn, ms, cleared: false };
        scheduled.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: (handle) => {
        (handle as unknown as { cleared: boolean }).cleared = true;
      },
      onStatusChange: (snap) => statuses.push(snap.status),
    },
  );

  controller.start();
  assert.equal(controller.snapshot().status, "idle");
  assert.equal(scheduled.length, 1);

  const first = await controller.triggerNow();
  assert.deepEqual(first, { ok: true, changed: false });
  assert.equal(controller.snapshot().successCount, 1);
  assert.equal(controller.snapshot().consecutiveNoChange, 1);
  assert.equal(controller.snapshot().lastSyncedAt, nowMs);

  nowMs += 5_000;
  const second = await controller.triggerNow();
  assert.deepEqual(second, { ok: false });
  assert.equal(controller.snapshot().status, "backoff");
  assert.equal(controller.snapshot().consecutiveErrors, 1);
  assert.equal(controller.snapshot().currentIntervalMs, 4_000);

  controller.pause();
  assert.equal(controller.snapshot().status, "paused");
  assert.equal(await controller.triggerNow(), null);

  nowMs += 5_000;
  controller.resume(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(controller.snapshot().status, "idle");
  assert.equal(controller.snapshot().consecutiveErrors, 0);
  assert.equal(controller.snapshot().consecutiveNoChange, 0);
  assert.equal(controller.snapshot().successCount, 2);

  controller.stop();
  assert.equal(controller.snapshot().status, "stopped");
  assert.ok(statuses.includes("syncing"));
  assert.ok(statuses.includes("backoff"));
});

test("formatSyncStatusLabel returns localized status copy", () => {
  const base = {
    pollCount: 1,
    successCount: 1,
    errorCount: 0,
    consecutiveErrors: 0,
    consecutiveNoChange: 0,
    currentIntervalMs: 4_000,
    lastSyncedAt: 1000,
    lastErrorAt: null,
  };
  assert.equal(formatSyncStatusLabel("zh-CN", { ...base, status: "idle" }), "实时同步");
  assert.equal(formatSyncStatusLabel("zh-CN", { ...base, status: "backoff" }), "重连中…");
  assert.equal(formatSyncStatusLabel("en", { ...base, status: "syncing" }), "Syncing…");
  assert.equal(formatSyncStatusLabel("en", { ...base, status: "paused" }), "Paused");
});
