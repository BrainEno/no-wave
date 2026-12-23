import assert from "node:assert/strict";
import test from "node:test";
import {
  WritingRecoveryTelemetryBuffer,
  sanitizeTelemetryErrorCode,
} from "./writing-recovery-telemetry.ts";

test("sanitizeTelemetryErrorCode strips unsafe characters and bounds length", () => {
  assert.equal(sanitizeTelemetryErrorCode("QuotaExceededError"), "QUOTAEXCEEDEDERROR");
  assert.equal(sanitizeTelemetryErrorCode("  err/bad msg!  "), "ERR_BAD_MSG_");
  assert.equal(sanitizeTelemetryErrorCode(null), null);
  assert.equal(sanitizeTelemetryErrorCode(""), null);
});

test("WritingRecoveryTelemetryBuffer enforces ring capacity and computes accurate counters", () => {
  const buf = new WritingRecoveryTelemetryBuffer(8);
  const baseMs = Date.parse("2026-12-23T08:00:00.000Z");

  for (let i = 0; i < 10; i += 1) {
    buf.record({
      kind: "snapshot_written",
      timestampMs: baseMs + i * 1000,
      durationMs: 12 + i,
      byteSize: 2048 + i * 100,
    });
  }

  buf.record({
    kind: "quota_pressure",
    timestampMs: baseMs + 11_000,
    errorCode: "QUOTA_EXCEEDED",
  });
  buf.record({
    kind: "restore_applied",
    timestampMs: baseMs + 12_000,
  });

  const records = buf.getRecords();
  assert.equal(records.length, 8);
  assert.equal(records[0]?.seq, 5);

  const summary = buf.summarize();
  assert.equal(summary.totalEvents, 12);
  assert.equal(summary.retainedEvents, 8);
  assert.equal(summary.writesSucceeded, 6);
  assert.equal(summary.quotaPressureCount, 1);
  assert.equal(summary.restoresApplied, 1);
  assert.equal(summary.maxWriteDurationMs, 21);
  assert.equal(summary.lastEventAtMs, baseMs + 12_000);

  buf.clear();
  assert.equal(buf.getRecords().length, 0);
});
