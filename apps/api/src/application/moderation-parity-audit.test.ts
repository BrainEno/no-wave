import assert from "node:assert/strict";
import test from "node:test";
import {
  EXPECTED_PROVIDER_CAPABILITIES,
  auditModerationProviderParity,
  formatModerationAuditMarkdown,
  normalizeAdminAllowlist,
  runModerationParityAudit,
} from "./moderation-parity-audit.ts";

test("normalizeAdminAllowlist trims whitespace and deduplicates reviewers", () => {
  assert.deepEqual(
    normalizeAdminAllowlist([" admin-1 ", "", "admin-2", "admin-1", "   "]),
    ["admin-1", "admin-2"],
  );
});

test("audit blocks enablement when fewer than two distinct reviewers are configured", () => {
  const report = runModerationParityAudit({
    config: {
      moderationEnabled: false,
      adminUserIds: ["solo-admin", "solo-admin"],
      appealWindowHours: 168,
      maxReportsPerWindow: 10,
      provider: "sqlite",
    },
    nowIso: "2026-12-23T06:00:00.000Z",
  });

  assert.equal(report.readyToEnable, false);
  assert.equal(report.blockerCount, 1);
  assert.ok(
    report.findings.some((f) => f.code === "MOD_SINGLE_REVIEWER_DEADLOCK"),
  );
  assert.ok(report.findings.some((f) => f.code === "MOD_DEFAULT_OFF_ACTIVE"));
});

test("audit passes with two reviewers, valid bounds, and full SQLite/PostgreSQL parity", () => {
  const report = runModerationParityAudit({
    config: {
      moderationEnabled: false,
      adminUserIds: ["admin-a", "admin-b"],
      appealWindowHours: 168,
      maxReportsPerWindow: 15,
      provider: "postgres",
    },
    nowIso: "2026-12-23T06:00:00.000Z",
  });

  assert.equal(report.readyToEnable, true);
  assert.equal(report.blockerCount, 0);
  assert.equal(report.warningCount, 0);

  const md = formatModerationAuditMarkdown(report);
  assert.match(md, /Ready to enable: \*\*YES\*\*/);
  assert.match(md, /MODERATION_ENABLED=false/);
});

test("auditModerationProviderParity flags any asymmetry between SQLite and PostgreSQL", () => {
  const findings = auditModerationProviderParity(
    EXPECTED_PROVIDER_CAPABILITIES.sqlite,
    {
      ...EXPECTED_PROVIDER_CAPABILITIES.postgres,
      atomicLastHoldReleaseDemotion: false,
      redactsAuditFreeText: false,
    },
  );

  assert.equal(findings.length, 2);
  assert.ok(findings.some((f) => f.code === "MOD_ATOMIC_RELEASE_GAP"));
  assert.ok(findings.some((f) => f.code === "MOD_AUDIT_REDACTION_GAP"));
});
