import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_NOTION_BACKOFF_POLICY,
  classifyNotionImportError,
  computeBackoffDelayMs,
  planNotionImportRetry,
} from "./notion-import-backoff.ts";

test("classifyNotionImportError separates transient and permanent poison-pill errors", () => {
  assert.equal(classifyNotionImportError({ httpStatus: 429 }), "rate_limited");
  assert.equal(classifyNotionImportError({ httpStatus: 503 }), "upstream_5xx");
  assert.equal(
    classifyNotionImportError({ errorCode: "ECONNRESET" }),
    "transient_network",
  );
  assert.equal(classifyNotionImportError({ httpStatus: 401 }), "auth_revoked");
  assert.equal(
    classifyNotionImportError({ httpStatus: 413 }),
    "payload_too_large",
  );
  assert.equal(
    classifyNotionImportError({ httpStatus: 422 }),
    "schema_invalid",
  );
});

test("computeBackoffDelayMs respects exponential growth, max cap, jitter, and Retry-After floor", () => {
  const d1 = computeBackoffDelayMs({ attemptNumber: 1, randomUnit: 0.5 });
  const d2 = computeBackoffDelayMs({ attemptNumber: 2, randomUnit: 0.5 });
  const d3 = computeBackoffDelayMs({ attemptNumber: 3, randomUnit: 0.5 });

  assert.equal(d1, 5_000);
  assert.equal(d2, 10_000);
  assert.equal(d3, 20_000);

  const withRetryAfter = computeBackoffDelayMs({
    attemptNumber: 1,
    retryAfterSeconds: 45,
    randomUnit: 0.5,
  });
  assert.equal(withRetryAfter, 45_000);

  const capped = computeBackoffDelayMs({
    attemptNumber: 20,
    randomUnit: 1,
  });
  assert.equal(capped, DEFAULT_NOTION_BACKOFF_POLICY.maxDelayMs);
});

test("planNotionImportRetry immediately dead-letters permanent failures without retrying", () => {
  const decision = planNotionImportRetry({
    currentAttempts: 1,
    nowMs: Date.parse("2026-12-23T07:00:00.000Z"),
    httpStatus: 401,
    message: "Notion token revoked",
  });

  assert.equal(decision.action, "dead_letter");
  assert.equal(decision.retryable, false);
  assert.equal(decision.failureClass, "auth_revoked");
  assert.equal(decision.nextRunAtIso, null);
});

test("planNotionImportRetry schedules bounded retry until maxAttempts is exhausted", () => {
  const nowMs = Date.parse("2026-12-23T07:00:00.000Z");

  const firstRetry = planNotionImportRetry({
    currentAttempts: 0,
    nowMs,
    httpStatus: 503,
    randomUnit: 0.5,
  });
  assert.equal(firstRetry.action, "retry");
  assert.equal(firstRetry.nextAttemptNumber, 1);
  assert.equal(firstRetry.delayMs, 5_000);

  const secondRetry = planNotionImportRetry({
    currentAttempts: 1,
    nowMs,
    httpStatus: 503,
    randomUnit: 0.5,
  });
  assert.equal(secondRetry.action, "retry");
  assert.equal(secondRetry.nextAttemptNumber, 2);
  assert.equal(secondRetry.delayMs, 10_000);
  assert.equal(secondRetry.nextRunAtIso, "2026-12-23T07:00:10.000Z");

  const exhausted = planNotionImportRetry({
    currentAttempts: DEFAULT_NOTION_BACKOFF_POLICY.maxAttempts,
    nowMs,
    httpStatus: 503,
    randomUnit: 0.5,
  });
  assert.equal(exhausted.action, "dead_letter");
  assert.match(exhausted.reason, /Retry budget exhausted/);
});
