import assert from "node:assert/strict";
import test from "node:test";
import { runModerationOpsDrill } from "./moderation-drill.ts";

test("ADR 0026 moderation ops drill passes all 6 lifecycle invariant checks", () => {
  const report = runModerationOpsDrill("2026-12-23T06:15:00.000Z");

  assert.equal(report.totalChecks, 6);
  assert.equal(report.passedChecks, 6);
  assert.equal(report.allPassed, true);

  for (const check of report.checks) {
    assert.equal(check.passed, true, `${check.id} failed: ${check.detail}`);
  }
});
