import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  auditAdrDirectory,
  extractFirstHeading,
  formatAdrAuditSummary,
} from "./adr-index-auditor.ts";

const REPO_ADR_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "docs",
  "architecture",
  "decisions",
);

test("extractFirstHeading reads top H1 title", () => {
  assert.equal(
    extractFirstHeading("# ADR 0001: Baseline\n\nBody"),
    "ADR 0001: Baseline",
  );
  assert.equal(extractFirstHeading("No heading"), "");
});

test("auditAdrDirectory catches duplicate numbers, unindexed files, and dangling links", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nw-adr-audit-"));
  try {
    fs.writeFileSync(path.join(tmp, "0001-first.md"), "# ADR 0001\n");
    fs.writeFileSync(path.join(tmp, "0001-duplicate.md"), "# ADR 0001 dup\n");
    fs.writeFileSync(path.join(tmp, "0002-orphan.md"), "# ADR 0002\n");
    fs.writeFileSync(
      path.join(tmp, "README.md"),
      "- [0001](0001-first.md)\n- [9999](9999-missing.md)\n",
    );

    const report = auditAdrDirectory(tmp);
    assert.equal(report.passed, false);
    assert.deepEqual(report.duplicateNumbers, ["0001"]);
    assert.ok(report.unindexedFiles.includes("0002-orphan.md"));
    assert.deepEqual(report.danglingIndexLinks, ["9999-missing.md"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("live repository ADR directory passes uniqueness and index audit (#482)", () => {
  const report = auditAdrDirectory(REPO_ADR_DIR);
  assert.equal(report.passed, true, formatAdrAuditSummary(report));
  assert.ok(report.totalAdrs >= 40);
});
