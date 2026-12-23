/**
 * Automated Phase-Gate Evidence Auditor (#331).
 *
 * Evaluates No-Wave's Phase 1 / Phase 2 / Phase 3 operational readiness gates
 * against concrete workspace evidence (existence of runbooks, drill scripts,
 * contract tests, and parity stores) so phase-gate disposition docs stay
 * grounded in executable facts rather than stale prose.
 */

import fs from "node:fs";
import path from "node:path";

export type PhaseGateId =
  | "P1-durable-notion-import"
  | "P1-observability-alert-rules"
  | "P1-backup-restore-drill"
  | "P1-recovery-drill-scenarios"
  | "P2-postgres-import-parity"
  | "P2-moderation-default-off"
  | "P3-docs-health-gate";

export type PhaseGateStatus = "met" | "partial" | "unmet";

export type PhaseGateDefinition = Readonly<{
  id: PhaseGateId;
  phase: "Phase 1" | "Phase 2" | "Phase 3";
  title: string;
  requiredPaths: readonly string[];
  optionalPaths?: readonly string[];
  notes: string;
}>;

export type PhaseGateCheckResult = Readonly<{
  id: PhaseGateId;
  phase: "Phase 1" | "Phase 2" | "Phase 3";
  title: string;
  status: PhaseGateStatus;
  presentRequired: readonly string[];
  missingRequired: readonly string[];
  presentOptional: readonly string[];
  notes: string;
}>;

export type PhaseGateAuditReport = Readonly<{
  repoRoot: string;
  auditedAt: string;
  totalGates: number;
  metGates: number;
  partialGates: number;
  unmetGates: number;
  allRequiredMet: boolean;
  results: readonly PhaseGateCheckResult[];
}>;

export const DEFAULT_PHASE_GATES: readonly PhaseGateDefinition[] =
  Object.freeze([
    {
      id: "P1-durable-notion-import",
      phase: "Phase 1",
      title: "持久化 Notion 导入任务存储与重试指标",
      requiredPaths: [
        "apps/api/src/persistence/notion-import-job-store-contract.ts",
        "apps/api/src/application/notion-import-metrics.ts",
        "apps/api/src/application/notion-import-reconciler.ts",
      ],
      notes: "确保导入队列具备租约、死信、指标和可回放对账能力。",
    },
    {
      id: "P1-observability-alert-rules",
      phase: "Phase 1",
      title: "可观测性告警规则与迟滞评估器",
      requiredPaths: [
        "scripts/ops/alert-rules.ts",
        "scripts/ops/alert-drill-runner.ts",
        "scripts/ops/alert-drill-runner.test.ts",
        "docs/operations/api-observability.md",
      ],
      notes:
        "覆盖 HTTP 5xx、DB 健康、Outbox 积压/死信、邮件失败率与 Notion 队列。",
    },
    {
      id: "P1-backup-restore-drill",
      phase: "Phase 1",
      title: "宿主机资格校验与运维监控演练",
      requiredPaths: [
        "scripts/ops/host-qualification-check.ts",
        "docs/operations/host-qualification.md",
        "docs/operations/operational-monitor.md",
      ],
      notes: "验证只读运维监控、离线告警交接与宿主机资格检查基线。",
    },
    {
      id: "P1-recovery-drill-scenarios",
      phase: "Phase 1",
      title: "多故障恢复演练剧本套件",
      requiredPaths: [
        "scripts/ops/recovery-drill-scenarios.ts",
        "scripts/ops/recovery-drill-scenarios.test.ts",
      ],
      notes: "通过 6 组故障注入轨迹验证告警触发与恢复消警。",
    },
    {
      id: "P2-postgres-import-parity",
      phase: "Phase 2",
      title: "PostgreSQL 与 SQLite 导入存储契约对齐",
      requiredPaths: [
        "apps/api/src/persistence/notion-import-job-store-postgres.ts",
        "apps/api/src/persistence/notion-import-job-store-postgres.test.ts",
      ],
      notes:
        "为 PostgreSQL 生产迁移提供 FOR UPDATE SKIP LOCKED 对等实现与契约验证。",
    },
    {
      id: "P2-moderation-default-off",
      phase: "Phase 2",
      title: "内容审核能力与默认关闭保护",
      requiredPaths: [
        "docs/operations/moderation-review.md",
        "docs/architecture/moderation-threat-model.md",
      ],
      optionalPaths: [
        "apps/api/src/application/moderation-parity-audit.ts",
        "packages/web-ui/src/lib/moderation-capability.ts",
      ],
      notes:
        "保持 MODERATION_ENABLED 默认关闭，同时具备开启前对等审计与演练能力。",
    },
    {
      id: "P3-docs-health-gate",
      phase: "Phase 3",
      title: "文档治理与内部链接健康门禁",
      requiredPaths: ["README.md", "README.zh-CN.md", "docs/README.md"],
      optionalPaths: ["scripts/check-docs-health.ts"],
      notes: "保持 README 精简、docs/README.md 角色导航清晰且无死链。",
    },
  ]);

export function evaluatePhaseGate(
  repoRoot: string,
  gate: PhaseGateDefinition,
  existsFn: (absPath: string) => boolean = (p) => fs.existsSync(p),
): PhaseGateCheckResult {
  const presentRequired: string[] = [];
  const missingRequired: string[] = [];

  for (const relPath of gate.requiredPaths) {
    if (existsFn(path.join(repoRoot, relPath))) {
      presentRequired.push(relPath);
    } else {
      missingRequired.push(relPath);
    }
  }

  const presentOptional: string[] = [];
  for (const relPath of gate.optionalPaths ?? []) {
    if (existsFn(path.join(repoRoot, relPath))) {
      presentOptional.push(relPath);
    }
  }

  let status: PhaseGateStatus;
  if (missingRequired.length === 0) {
    status = "met";
  } else if (presentRequired.length > 0) {
    status = "partial";
  } else {
    status = "unmet";
  }

  return Object.freeze({
    id: gate.id,
    phase: gate.phase,
    title: gate.title,
    status,
    presentRequired: Object.freeze(presentRequired),
    missingRequired: Object.freeze(missingRequired),
    presentOptional: Object.freeze(presentOptional),
    notes: gate.notes,
  });
}

export function auditPhaseGates(
  repoRoot: string,
  gates: readonly PhaseGateDefinition[] = DEFAULT_PHASE_GATES,
  nowIso: string = new Date().toISOString(),
  existsFn?: (absPath: string) => boolean,
): PhaseGateAuditReport {
  const results = gates.map((gate) =>
    evaluatePhaseGate(repoRoot, gate, existsFn),
  );
  const metGates = results.filter((r) => r.status === "met").length;
  const partialGates = results.filter((r) => r.status === "partial").length;
  const unmetGates = results.filter((r) => r.status === "unmet").length;

  return Object.freeze({
    repoRoot,
    auditedAt: nowIso,
    totalGates: results.length,
    metGates,
    partialGates,
    unmetGates,
    allRequiredMet: metGates === results.length,
    results: Object.freeze(results),
  });
}

export function formatPhaseGateAuditMarkdown(
  report: PhaseGateAuditReport,
): string {
  const lines: string[] = [
    `# Phase-Gate Evidence Audit (${report.auditedAt})`,
    "",
    `- Met: ${report.metGates}/${report.totalGates}`,
    `- Partial: ${report.partialGates}`,
    `- Unmet: ${report.unmetGates}`,
    "",
    "| Gate ID | Phase | Title | Status | Missing Required |",
    "| :--- | :--- | :--- | :--- | :--- |",
  ];

  for (const r of report.results) {
    lines.push(
      `| \`${r.id}\` | ${r.phase} | ${r.title} | **${r.status.toUpperCase()}** | ${r.missingRequired.join(", ") || "none"} |`,
    );
  }

  return lines.join("\n");
}
