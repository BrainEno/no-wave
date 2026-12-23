import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_PHASE_GATES,
  auditPhaseGates,
  evaluatePhaseGate,
  formatPhaseGateAuditMarkdown,
} from "./phase-gate-auditor.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

test("auditPhaseGates reports all default Phase 1-3 required gates as met in current repository", () => {
  const report = auditPhaseGates(
    REPO_ROOT,
    DEFAULT_PHASE_GATES,
    "2026-12-23T05:00:00.000Z",
  );

  assert.equal(report.totalGates, DEFAULT_PHASE_GATES.length);
  assert.equal(
    report.allRequiredMet,
    true,
    `Missing required paths: ${JSON.stringify(
      report.results
        .filter((r) => r.status !== "met")
        .map((r) => ({ id: r.id, missing: r.missingRequired })),
    )}`,
  );
  assert.equal(report.unmetGates, 0);
  assert.equal(report.partialGates, 0);
});

test("evaluatePhaseGate classifies partial and unmet gates accurately", () => {
  const gate = DEFAULT_PHASE_GATES[0];
  assert.ok(gate);

  const partial = evaluatePhaseGate("/virtual-repo", gate, (absPath) =>
    absPath.endsWith("notion-import-metrics.ts"),
  );
  assert.equal(partial.status, "partial");
  assert.equal(partial.presentRequired.length, 1);
  assert.equal(partial.missingRequired.length, 2);

  const unmet = evaluatePhaseGate("/virtual-repo", gate, () => false);
  assert.equal(unmet.status, "unmet");
  assert.equal(unmet.presentRequired.length, 0);
  assert.equal(unmet.missingRequired.length, 3);
});

test("formatPhaseGateAuditMarkdown renders readable status table", () => {
  const report = auditPhaseGates(
    REPO_ROOT,
    DEFAULT_PHASE_GATES,
    "2026-12-23T05:00:00.000Z",
  );
  const md = formatPhaseGateAuditMarkdown(report);

  assert.match(md, /P1-durable-notion-import/);
  assert.match(md, /P2-postgres-import-parity/);
  assert.match(md, /\*\*MET\*\*/);
});
