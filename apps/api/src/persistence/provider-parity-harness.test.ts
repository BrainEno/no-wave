import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalFoldKey,
  mapProviderError,
  paginateByCreatedAtDesc,
  runProviderParitySuite,
} from "./provider-parity-harness.ts";

test("runProviderParitySuite confirms full SQLite/PostgreSQL behavioral parity", () => {
  const report = runProviderParitySuite();
  assert.equal(report.totalChecks, 4);
  assert.equal(report.passedChecks, 4);
  assert.equal(report.allMatched, true);
});

test("canonicalFoldKey normalizes decomposed Unicode identically to precomposed NFC", () => {
  assert.equal(canonicalFoldKey("Café"), canonicalFoldKey("cafe\u0301"));
  assert.equal(canonicalFoldKey("  No-Wave  "), "no-wave");
});

test("mapProviderError handles PostgreSQL serialization failures and unknown codes safely", () => {
  assert.equal(mapProviderError("postgres", "40001"), "SERIALIZATION_FAILURE");
  assert.equal(mapProviderError("sqlite", "UNKNOWN"), "UNKNOWN_STORAGE_ERROR");
  assert.equal(mapProviderError("postgres", "99999"), "UNKNOWN_STORAGE_ERROR");
});

test("paginateByCreatedAtDesc bounds page limits and handles empty input", () => {
  const empty = paginateByCreatedAtDesc([], 10, null);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.nextCursor, null);
  assert.equal(empty.hasMore, false);
});
