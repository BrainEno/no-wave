/**
 * Moderation runtime gate & cross-provider parity auditor (#415 / ADR 0026).
 *
 * Evaluates whether a deployment configuration and persistence adapter pair
 * satisfy all ADR 0026 release invariants before `MODERATION_ENABLED` may be
 * flipped from its default-off state:
 *   - Default-off safety check
 *   - Minimum two distinct admin reviewers (required by appeal separation)
 *   - Optimistic concurrency (`expectedVersion`) enforcement
 *   - Idempotency key replay & conflict enforcement
 *   - Atomic last-hold release + draft demotion
 *   - Strict audit redaction (no report free text or reporter identity leaks)
 */

export type ModerationRuntimeConfigSnapshot = Readonly<{
  moderationEnabled: boolean;
  adminUserIds: readonly string[];
  appealWindowHours: number;
  maxReportsPerWindow: number;
  provider: "sqlite" | "postgres";
}>;

export type ModerationProviderCapabilities = Readonly<{
  provider: "sqlite" | "postgres";
  enforcesOptimisticVersion: boolean;
  enforcesIdempotencyKey: boolean;
  enforcesReviewerSeparation: boolean;
  atomicLastHoldReleaseDemotion: boolean;
  redactsAuditFreeText: boolean;
  blocksPublishDuringActiveHold: boolean;
}>;

export type ModerationGateSeverity = "blocker" | "warning" | "info";

export type ModerationGateFinding = Readonly<{
  code: string;
  severity: ModerationGateSeverity;
  message: string;
  remediation: string;
}>;

export type ModerationParityAuditReport = Readonly<{
  auditedAt: string;
  moderationEnabled: boolean;
  readyToEnable: boolean;
  blockerCount: number;
  warningCount: number;
  findings: readonly ModerationGateFinding[];
}>;

export const EXPECTED_PROVIDER_CAPABILITIES: Record<
  "sqlite" | "postgres",
  ModerationProviderCapabilities
> = Object.freeze({
  sqlite: Object.freeze({
    provider: "sqlite",
    enforcesOptimisticVersion: true,
    enforcesIdempotencyKey: true,
    enforcesReviewerSeparation: true,
    atomicLastHoldReleaseDemotion: true,
    redactsAuditFreeText: true,
    blocksPublishDuringActiveHold: true,
  }),
  postgres: Object.freeze({
    provider: "postgres",
    enforcesOptimisticVersion: true,
    enforcesIdempotencyKey: true,
    enforcesReviewerSeparation: true,
    atomicLastHoldReleaseDemotion: true,
    redactsAuditFreeText: true,
    blocksPublishDuringActiveHold: true,
  }),
});

export function normalizeAdminAllowlist(rawIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const id of rawIds) {
    const trimmed = id.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

export function auditModerationRuntimeConfig(
  config: ModerationRuntimeConfigSnapshot,
): readonly ModerationGateFinding[] {
  const findings: ModerationGateFinding[] = [];
  const admins = normalizeAdminAllowlist(config.adminUserIds);

  if (!config.moderationEnabled) {
    findings.push({
      code: "MOD_DEFAULT_OFF_ACTIVE",
      severity: "info",
      message: "MODERATION_ENABLED is false (default-off safety invariant preserved).",
      remediation:
        "Keep MODERATION_ENABLED=false until all release gates and reviewer onboarding are complete.",
    });
  }

  if (admins.length === 0) {
    findings.push({
      code: "MOD_ADMIN_ALLOWLIST_EMPTY",
      severity: "blocker",
      message: "ADMIN_USER_IDS is empty; no reviewer can inspect or decide moderation cases.",
      remediation: "Configure at least two distinct user IDs in ADMIN_USER_IDS.",
    });
  } else if (admins.length < 2) {
    findings.push({
      code: "MOD_SINGLE_REVIEWER_DEADLOCK",
      severity: "blocker",
      message:
        "Only 1 admin reviewer configured; ADR 0026 appeal separation forbids the original decider from resolving appeals.",
      remediation:
        "Add a second independent reviewer to ADMIN_USER_IDS so appeals cannot deadlock.",
    });
  }

  if (
    !Number.isFinite(config.appealWindowHours) ||
    config.appealWindowHours < 24 ||
    config.appealWindowHours > 720
  ) {
    findings.push({
      code: "MOD_APPEAL_WINDOW_OUT_OF_RANGE",
      severity: "blocker",
      message: `Appeal window (${config.appealWindowHours}h) is outside the approved 24h-720h bounds.`,
      remediation: "Set appeal window between 24 and 720 hours (recommended: 168h / 7 days).",
    });
  }

  if (
    !Number.isFinite(config.maxReportsPerWindow) ||
    config.maxReportsPerWindow < 1 ||
    config.maxReportsPerWindow > 100
  ) {
    findings.push({
      code: "MOD_RATE_LIMIT_UNBOUNDED",
      severity: "warning",
      message: `Report rate limit (${config.maxReportsPerWindow}) is outside recommended abuse-prevention bounds (1-100).`,
      remediation: "Configure a bounded per-account report quota to prevent brigading.",
    });
  }

  return Object.freeze(findings);
}

export function auditModerationProviderParity(
  sqliteCaps: ModerationProviderCapabilities,
  postgresCaps: ModerationProviderCapabilities,
): readonly ModerationGateFinding[] {
  const findings: ModerationGateFinding[] = [];
  const checks: Array<{
    key: keyof Omit<ModerationProviderCapabilities, "provider">;
    code: string;
    label: string;
  }> = [
    {
      key: "enforcesOptimisticVersion",
      code: "MOD_OPTIMISTIC_VERSION_GAP",
      label: "optimistic concurrency (expectedVersion 409 CONFLICT)",
    },
    {
      key: "enforcesIdempotencyKey",
      code: "MOD_IDEMPOTENCY_GAP",
      label: "Idempotency-Key replay and body-mismatch rejection",
    },
    {
      key: "enforcesReviewerSeparation",
      code: "MOD_REVIEWER_SEPARATION_GAP",
      label: "self-report / self-subject / appeal decider separation",
    },
    {
      key: "atomicLastHoldReleaseDemotion",
      code: "MOD_ATOMIC_RELEASE_GAP",
      label: "single-transaction last-hold release and draft demotion",
    },
    {
      key: "redactsAuditFreeText",
      code: "MOD_AUDIT_REDACTION_GAP",
      label: "audit log free-text and reporter-identity redaction",
    },
    {
      key: "blocksPublishDuringActiveHold",
      code: "MOD_HOLD_PUBLISH_BLOCK_GAP",
      label: "publish refusal (409 CONFLICT) while a visibility hold is active",
    },
  ];

  for (const check of checks) {
    const sqliteOk = sqliteCaps[check.key];
    const postgresOk = postgresCaps[check.key];
    if (!sqliteOk || !postgresOk) {
      const missingProviders = [
        !sqliteOk ? "sqlite" : null,
        !postgresOk ? "postgres" : null,
      ].filter(Boolean);
      findings.push({
        code: check.code,
        severity: "blocker",
        message: `Provider(s) [${missingProviders.join(", ")}] missing invariant: ${check.label}.`,
        remediation: `Implement and test ${check.label} across both SQLite and PostgreSQL moderation stores.`,
      });
    }
  }

  return Object.freeze(findings);
}

export function runModerationParityAudit(params: {
  config: ModerationRuntimeConfigSnapshot;
  sqliteCaps?: ModerationProviderCapabilities;
  postgresCaps?: ModerationProviderCapabilities;
  nowIso?: string;
}): ModerationParityAuditReport {
  const configFindings = auditModerationRuntimeConfig(params.config);
  const parityFindings = auditModerationProviderParity(
    params.sqliteCaps ?? EXPECTED_PROVIDER_CAPABILITIES.sqlite,
    params.postgresCaps ?? EXPECTED_PROVIDER_CAPABILITIES.postgres,
  );
  const findings = [...configFindings, ...parityFindings];
  const blockerCount = findings.filter((f) => f.severity === "blocker").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;

  return Object.freeze({
    auditedAt: params.nowIso ?? new Date().toISOString(),
    moderationEnabled: params.config.moderationEnabled,
    readyToEnable: blockerCount === 0,
    blockerCount,
    warningCount,
    findings: Object.freeze(findings),
  });
}

export function formatModerationAuditMarkdown(
  report: ModerationParityAuditReport,
): string {
  const lines = [
    `# Moderation Release-Gate & Parity Audit (${report.auditedAt})`,
    "",
    `- Runtime flag: \`MODERATION_ENABLED=${String(report.moderationEnabled)}\``,
    `- Ready to enable: **${report.readyToEnable ? "YES" : "NO"}**`,
    `- Blockers: ${report.blockerCount} | Warnings: ${report.warningCount}`,
    "",
    "| Code | Severity | Finding |",
    "| :--- | :--- | :--- |",
  ];

  for (const finding of report.findings) {
    lines.push(
      `| \`${finding.code}\` | ${finding.severity.toUpperCase()} | ${finding.message} |`,
    );
  }

  return lines.join("\n");
}
