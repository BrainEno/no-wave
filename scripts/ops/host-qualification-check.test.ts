import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  evaluateColdStartBudget,
  formatHostQualificationMarkdown,
  probeFilesystemDurability,
  probeSqliteBackupRestoreRollback,
  probeSqliteWalDurability,
  runHostQualification,
  validateHealthContract,
} from "./host-qualification-check.ts";

test("filesystem, SQLite WAL durability, and rollback restore probes pass on writable directory and clean up", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-wave-qual-"));
  try {
    const fsRes = probeFilesystemDurability(dir);
    assert.equal(fsRes.passed, true, fsRes.detail);
    assert.equal(fsRes.id, "fs_durability");

    const sqliteRes = probeSqliteWalDurability(dir);
    assert.equal(sqliteRes.passed, true, sqliteRes.detail);
    assert.equal(sqliteRes.id, "sqlite_wal_durability");

    const rollbackRes = probeSqliteBackupRestoreRollback(dir);
    assert.equal(rollbackRes.passed, true, rollbackRes.detail);
    assert.equal(rollbackRes.id, "sqlite_rollback_drill");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("evaluateColdStartBudget computes p50/p95/max accurately and enforces budget", () => {
  const empty = evaluateColdStartBudget([], 1500);
  assert.equal(empty.passed, false);

  const fast = evaluateColdStartBudget([300, 420, 510, 610, 900], 1500);
  assert.equal(fast.passed, true);
  assert.equal(fast.p50Ms, 510);
  assert.equal(fast.p95Ms, 900);
  assert.equal(fast.maxMs, 900);

  const slow = evaluateColdStartBudget([400, 700, 1200, 1850], 1500);
  assert.equal(slow.passed, false);
  assert.equal(slow.p95Ms, 1850);
});

test("validateHealthContract verifies status=ok and version SSOT", () => {
  assert.equal(validateHealthContract(null).passed, false);
  assert.equal(
    validateHealthContract({ status: "degraded", version: "1.0.0" }).passed,
    false,
  );
  assert.equal(
    validateHealthContract({ status: "ok", version: "" }).passed,
    false,
  );
  assert.equal(
    validateHealthContract({ status: "ok", version: "1.2.3" }, "1.2.4").passed,
    false,
  );
  assert.equal(
    validateHealthContract({ status: "ok", version: "1.2.3" }, "1.2.3").passed,
    true,
  );
});

test("runHostQualification produces a complete passing scorecard and Markdown report", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-wave-qual-full-"));
  try {
    const report = runHostQualification({
      hostDir: dir,
      coldStartSamplesMs: [350, 480, 620, 810],
      coldStartBudgetMs: 1500,
      healthPayload: { status: "ok", version: "0.0.1" },
      expectedVersion: "0.0.1",
      nowIso: "2026-12-22T00:00:00.000Z",
    });

    assert.equal(report.allPassed, true);
    assert.equal(report.checks.length, 5);

    const md = formatHostQualificationMarkdown(report);
    assert.match(md, /Host Qualification Scorecard/);
    assert.match(md, /Outcome: PASS/);
    assert.match(md, /SQLite WAL Persistence Across Reopen/);
    assert.match(md, /SQLite Backup & Rollback Restore Drill/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
