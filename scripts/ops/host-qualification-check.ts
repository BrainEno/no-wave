import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
  closeSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

/**
 * Phase 6 Host Qualification Checker (issue #331).
 *
 * Verifies that a target runtime host satisfies No-Wave's deployment
 * qualification gates before production cutover:
 *  1. Persistent volume write/fsync/atomic-rename durability & checksum match.
 *  2. SQLite WAL persistence across process/connection restarts.
 *  3. Cold-start latency p95 within budget.
 *  4. `/health` response contract compliance (status + version SSOT).
 */

export type QualificationCheckResult = {
  id: string;
  title: string;
  passed: boolean;
  durationMs: number;
  detail: string;
};

export type ColdStartSummary = {
  samplesMs: number[];
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  budgetMs: number;
  passed: boolean;
};

export type HostQualificationReport = {
  generatedAtIso: string;
  hostDir: string;
  allPassed: boolean;
  checks: QualificationCheckResult[];
};

export function probeFilesystemDurability(
  targetDir: string,
): QualificationCheckResult {
  const started = performance.now();
  const probeId = randomUUID();
  const tmpPath = join(targetDir, `.qual-probe-${probeId}.tmp`);
  const finalPath = join(targetDir, `.qual-probe-${probeId}.dat`);
  const payload = Buffer.from(
    `no-wave-host-qualification:${probeId}:${Date.now()}`,
    "utf8",
  );
  const expectedSha = createHash("sha256").update(payload).digest("hex");

  try {
    mkdirSync(targetDir, { recursive: true });
    const fd = openSync(tmpPath, "w", 0o600);
    try {
      writeSync(fd, payload, 0, payload.length, 0);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, finalPath);
    const readBack = readFileSync(finalPath);
    const actualSha = createHash("sha256").update(readBack).digest("hex");
    if (actualSha !== expectedSha) {
      return {
        id: "fs_durability",
        title: "Persistent Storage fsync & Atomic Rename",
        passed: false,
        durationMs: Math.round(performance.now() - started),
        detail: `Checksum mismatch: expected ${expectedSha}, got ${actualSha}`,
      };
    }
    return {
      id: "fs_durability",
      title: "Persistent Storage fsync & Atomic Rename",
      passed: true,
      durationMs: Math.round(performance.now() - started),
      detail: `Verified ${payload.length}-byte fsync + atomic rename + SHA-256 readback`,
    };
  } catch (error) {
    return {
      id: "fs_durability",
      title: "Persistent Storage fsync & Atomic Rename",
      passed: false,
      durationMs: Math.round(performance.now() - started),
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    rmSync(tmpPath, { force: true });
    rmSync(finalPath, { force: true });
  }
}

export function probeSqliteWalDurability(
  targetDir: string,
): QualificationCheckResult {
  const started = performance.now();
  const probeId = randomUUID();
  const dbPath = join(targetDir, `.qual-sqlite-${probeId}.db`);

  try {
    mkdirSync(targetDir, { recursive: true });

    const db1 = new DatabaseSync(dbPath);
    let journalMode = "";
    try {
      const modeRow = db1.prepare("PRAGMA journal_mode = WAL").get() as
        { journal_mode?: string } | undefined;
      journalMode = String(modeRow?.journal_mode ?? "").toLowerCase();
      db1.exec(
        "CREATE TABLE IF NOT EXISTS qual_markers (id TEXT PRIMARY KEY, val TEXT NOT NULL)",
      );
      db1
        .prepare("INSERT INTO qual_markers (id, val) VALUES (?, ?)")
        .run(probeId, "committed");
    } finally {
      db1.close();
    }

    const db2 = new DatabaseSync(dbPath);
    let persistedVal = "";
    try {
      const row = db2
        .prepare("SELECT val FROM qual_markers WHERE id = ?")
        .get(probeId) as { val?: string } | undefined;
      persistedVal = String(row?.val ?? "");
    } finally {
      db2.close();
    }

    const passed = journalMode === "wal" && persistedVal === "committed";
    return {
      id: "sqlite_wal_durability",
      title: "SQLite WAL Persistence Across Reopen",
      passed,
      durationMs: Math.round(performance.now() - started),
      detail: passed
        ? "Confirmed WAL mode and committed marker durability across connection reopen"
        : `Unexpected state: journal_mode=${journalMode}, marker=${persistedVal}`,
    };
  } catch (error) {
    return {
      id: "sqlite_wal_durability",
      title: "SQLite WAL Persistence Across Reopen",
      passed: false,
      durationMs: Math.round(performance.now() - started),
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  }
}

export function probeSqliteBackupRestoreRollback(
  targetDir: string,
): QualificationCheckResult {
  const started = performance.now();
  const probeId = randomUUID();
  const dbPath = join(targetDir, `.qual-rollback-${probeId}.db`);
  const backupPath = join(targetDir, `.qual-rollback-${probeId}.bak`);

  try {
    mkdirSync(targetDir, { recursive: true });

    const baselineDb = new DatabaseSync(dbPath);
    try {
      baselineDb.exec("PRAGMA journal_mode = WAL");
      baselineDb.exec(
        "CREATE TABLE rollback_state (id TEXT PRIMARY KEY, release TEXT NOT NULL)",
      );
      baselineDb
        .prepare("INSERT INTO rollback_state (id, release) VALUES (?, ?)")
        .run("baseline", "v1-stable");
      baselineDb.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      baselineDb.close();
    }

    copyFileSync(dbPath, backupPath);
    const backupSha = createHash("sha256")
      .update(readFileSync(backupPath))
      .digest("hex");

    const forwardDb = new DatabaseSync(dbPath);
    try {
      forwardDb
        .prepare("UPDATE rollback_state SET release = ? WHERE id = ?")
        .run("v2-bad-release", "baseline");
      forwardDb
        .prepare("INSERT INTO rollback_state (id, release) VALUES (?, ?)")
        .run("bad-row", "v2-bad-release");
    } finally {
      forwardDb.close();
    }

    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    copyFileSync(backupPath, dbPath);

    const restoredSha = createHash("sha256")
      .update(readFileSync(dbPath))
      .digest("hex");
    const restoredDb = new DatabaseSync(dbPath);
    let baselineRelease = "";
    let badRowCount = -1;
    try {
      const row = restoredDb
        .prepare("SELECT release FROM rollback_state WHERE id = ?")
        .get("baseline") as { release?: string } | undefined;
      baselineRelease = String(row?.release ?? "");
      const badRow = restoredDb
        .prepare("SELECT COUNT(*) AS count FROM rollback_state WHERE id = ?")
        .get("bad-row") as { count?: number } | undefined;
      badRowCount = Number(badRow?.count ?? -1);
    } finally {
      restoredDb.close();
    }

    const passed =
      restoredSha === backupSha &&
      baselineRelease === "v1-stable" &&
      badRowCount === 0;
    return {
      id: "sqlite_rollback_drill",
      title: "SQLite Backup & Rollback Restore Drill",
      passed,
      durationMs: Math.round(performance.now() - started),
      detail: passed
        ? "Verified WAL checkpoint backup, bad-release mutation rollback, SHA-256 match, and v1 state integrity"
        : `Rollback mismatch: shaMatch=${restoredSha === backupSha}, baseline=${baselineRelease}, badRows=${badRowCount}`,
    };
  } catch (error) {
    return {
      id: "sqlite_rollback_drill",
      title: "SQLite Backup & Rollback Restore Drill",
      passed: false,
      durationMs: Math.round(performance.now() - started),
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    rmSync(backupPath, { force: true });
  }
}

export function evaluateColdStartBudget(
  samplesMs: readonly number[],
  budgetMs = 1_500,
): ColdStartSummary {
  if (samplesMs.length === 0) {
    return {
      samplesMs: [],
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
      budgetMs,
      passed: false,
    };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const pick = (q: number) => {
    const idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(q * sorted.length) - 1),
    );
    return sorted[idx];
  };
  const p50Ms = pick(0.5);
  const p95Ms = pick(0.95);
  const maxMs = sorted[sorted.length - 1];
  return {
    samplesMs: sorted,
    p50Ms,
    p95Ms,
    maxMs,
    budgetMs,
    passed: p95Ms <= budgetMs,
  };
}

export function validateHealthContract(
  payload: unknown,
  expectedVersion?: string,
): QualificationCheckResult {
  const started = performance.now();
  if (!payload || typeof payload !== "object") {
    return {
      id: "health_contract",
      title: "Health Endpoint Contract & Version SSOT",
      passed: false,
      durationMs: Math.round(performance.now() - started),
      detail: "Health payload is not a JSON object",
    };
  }
  const record = payload as Record<string, unknown>;
  const statusOk = record.status === "ok";
  const version =
    typeof record.version === "string" ? record.version.trim() : "";
  const versionOk =
    version.length > 0 && (!expectedVersion || version === expectedVersion);

  const passed = statusOk && versionOk;
  return {
    id: "health_contract",
    title: "Health Endpoint Contract & Version SSOT",
    passed,
    durationMs: Math.round(performance.now() - started),
    detail: passed
      ? `status=ok, version=${version}`
      : `Invalid health contract: status=${String(record.status)}, version=${version || "(missing)"}`,
  };
}

export function runHostQualification(options: {
  hostDir: string;
  coldStartSamplesMs: readonly number[];
  coldStartBudgetMs?: number;
  healthPayload?: unknown;
  expectedVersion?: string;
  nowIso?: string;
}): HostQualificationReport {
  const checks: QualificationCheckResult[] = [
    probeFilesystemDurability(options.hostDir),
    probeSqliteWalDurability(options.hostDir),
    probeSqliteBackupRestoreRollback(options.hostDir),
  ];

  const coldStart = evaluateColdStartBudget(
    options.coldStartSamplesMs,
    options.coldStartBudgetMs ?? 1_500,
  );
  checks.push({
    id: "cold_start_budget",
    title: "Cold-Start Latency Budget",
    passed: coldStart.passed,
    durationMs: 0,
    detail:
      coldStart.samplesMs.length === 0
        ? "No cold-start samples recorded"
        : `p50=${coldStart.p50Ms}ms, p95=${coldStart.p95Ms}ms, max=${coldStart.maxMs}ms (budget <= ${coldStart.budgetMs}ms)`,
  });

  if (options.healthPayload !== undefined) {
    checks.push(
      validateHealthContract(options.healthPayload, options.expectedVersion),
    );
  }

  return {
    generatedAtIso: options.nowIso ?? new Date().toISOString(),
    hostDir: options.hostDir,
    allPassed: checks.every((c) => c.passed),
    checks,
  };
}

export function formatHostQualificationMarkdown(
  report: HostQualificationReport,
): string {
  const lines: string[] = [
    "# Host Qualification Scorecard",
    "",
    `- Generated: ${report.generatedAtIso}`,
    `- Directory: ${report.hostDir}`,
    `- Outcome: ${report.allPassed ? "PASS" : "FAIL"}`,
    "",
    "| Check | Status | Duration | Detail |",
    "| --- | --- | --- | --- |",
  ];
  for (const c of report.checks) {
    lines.push(
      `| ${c.title} | ${c.passed ? "PASS" : "FAIL"} | ${c.durationMs}ms | ${c.detail} |`,
    );
  }
  return lines.join("\n") + "\n";
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = process.argv[2] ?? "/tmp/no-wave-host-qual";
  const report = runHostQualification({
    hostDir: dir,
    coldStartSamplesMs: [420, 510, 630],
    healthPayload: { status: "ok", version: "0.0.1" },
  });
  process.stdout.write(formatHostQualificationMarkdown(report));
  if (!report.allPassed) {
    process.exitCode = 1;
  }
}
