/**
 * Durable Platform Governance Closed-Loop Store (SQLite & PostgreSQL).
 *
 * Implements persistence for migration `0050_platform_governance_closed_loop.sql`
 * (PostgreSQL) and `sqlite/0036_platform_governance_closed_loop.sql` (SQLite),
 * plus read-only self-service & aggregate queries over ADR 0026 moderation tables.
 */

import { randomUUID } from "node:crypto";
import {
  DEFAULT_GOVERNANCE_BRIGHT_LINES,
  DEFAULT_GOVERNANCE_POLICY,
  GOVERNANCE_DAY_MS,
  classifyOpenCaseSla,
  computeMedianHours,
  computeRatePercent,
  computeSlaAgingBuckets,
  hasEligibleIndependentReviewer,
  type GovernanceBrightLineRule,
  type GovernanceEscalationKind,
  type GovernanceEscalationSeverity,
  type GovernanceEscalationStatus,
  type GovernanceHoldReassessmentOutcome,
  type GovernancePolicyConfig,
  type GovernanceSlaAgingBuckets,
  type GovernanceTransparencyMetrics,
  type ValidatedGovernancePolicyInput,
} from "../domain/governance-policy.ts";
import {
  ModerationConflictError,
  ModerationNotFoundError,
} from "../domain/errors.ts";
import type {
  ModerationAppealStatus,
  ModerationCaseStatus,
  ModerationDecisionAction,
  ModerationReasonCategory,
  ModerationReasonCode,
  ModerationTargetType,
} from "../domain/moderation.ts";
import type { PgDatabase, PgRow } from "./postgres-driver.ts";
import { type SqliteRow, type SqliteRunner } from "./sqlite.ts";

export interface SubjectModerationDecisionItem {
  readonly decisionId: string;
  readonly caseId: string;
  readonly targetType: ModerationTargetType;
  readonly targetId: string;
  readonly action: ModerationDecisionAction;
  readonly reasonCategory: ModerationReasonCategory;
  readonly createdAt: string;
  readonly noticeSentAt: string | null;
  readonly appealDeadline: string | null;
  readonly appealId: string | null;
  readonly appealStatus: ModerationAppealStatus | null;
  readonly holdId: string | null;
  readonly holdActive: boolean;
}

export interface ReporterModerationReportItem {
  readonly reportId: string;
  readonly caseId: string;
  readonly targetType: ModerationTargetType;
  readonly targetId: string;
  readonly reason: ModerationReasonCode;
  readonly caseStatus: ModerationCaseStatus;
  readonly createdAt: string;
}

export interface GovernanceHoldRecord {
  readonly holdId: string;
  readonly caseId: string;
  readonly targetType: ModerationTargetType;
  readonly targetId: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly releasedAt: string | null;
  readonly reassessmentCount: number;
  readonly lastReassessedAt: string | null;
  readonly nextReviewAt: string;
  readonly overdueForReassessment: boolean;
  readonly lastOutcome: GovernanceHoldReassessmentOutcome | null;
  readonly lastRationale: string | null;
}

export interface GovernanceHoldContext {
  readonly holdId: string;
  readonly caseId: string;
  readonly targetType: ModerationTargetType;
  readonly targetId: string;
  readonly active: boolean;
  readonly subjectId: string | null;
  readonly originalReviewerId: string | null;
  readonly reporterIds: readonly string[];
}

export interface GovernanceHoldReassessmentRecord {
  readonly id: string;
  readonly holdId: string;
  readonly caseId: string;
  readonly reviewerId: string;
  readonly outcome: GovernanceHoldReassessmentOutcome;
  readonly rationale: string;
  readonly nextReviewAt: string | null;
  readonly createdAt: string;
  readonly holdReleased: boolean;
  readonly articleDemotedToDraft: boolean;
  readonly idempotentReplay: boolean;
}

export interface GovernanceEscalationRecord {
  readonly id: string;
  readonly caseId: string | null;
  readonly holdId: string | null;
  readonly appealId: string | null;
  readonly kind: GovernanceEscalationKind;
  readonly severity: GovernanceEscalationSeverity;
  readonly status: GovernanceEscalationStatus;
  readonly dedupeKey: string;
  readonly summary: string;
  readonly acknowledgedBy: string | null;
  readonly acknowledgedAt: string | null;
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  readonly resolutionNote: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GovernanceEscalationSweepResult {
  readonly createdCount: number;
  readonly totalOpen: number;
  readonly createdIds: readonly string[];
}

export interface GlobalModerationAuditRecord {
  readonly id: string;
  readonly actorId: string;
  readonly action: string;
  readonly caseId: string | null;
  readonly createdAt: string;
}

export interface GovernanceTransparencySnapshotRecord {
  readonly id: string;
  readonly periodLabel: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly metrics: GovernanceTransparencyMetrics;
  readonly publishedBy: string;
  readonly createdAt: string;
}

export interface GovernanceOverviewSnapshot {
  readonly policy: GovernancePolicyConfig;
  readonly liveMetrics: GovernanceTransparencyMetrics;
  readonly slaAgingBuckets: GovernanceSlaAgingBuckets;
  readonly activeHoldsDueForReassessment: number;
  readonly openEscalations: readonly GovernanceEscalationRecord[];
  readonly recentHolds: readonly GovernanceHoldRecord[];
  readonly recentAudit: readonly GlobalModerationAuditRecord[];
  readonly snapshots: readonly GovernanceTransparencySnapshotRecord[];
}

export interface GovernanceStore {
  listMyModerationDecisions(input: {
    subjectId: string;
    limit: number;
    offset: number;
  }): Promise<SubjectModerationDecisionItem[]>;
  listMyModerationReports(input: {
    reporterId: string;
    limit: number;
    offset: number;
  }): Promise<ReporterModerationReportItem[]>;
  listGovernanceHolds(input: {
    activeOnly: boolean;
    nowMs: number;
    defaultIntervalDays: number;
    limit: number;
    offset: number;
  }): Promise<GovernanceHoldRecord[]>;
  getHoldContext(input: { holdId: string }): Promise<GovernanceHoldContext | null>;
  reassessModerationHold(input: {
    holdId: string;
    caseId: string;
    reviewerId: string;
    outcome: GovernanceHoldReassessmentOutcome;
    rationale: string;
    nextReviewAtMs: number | null;
    idempotencyKeyHash: string;
    requestHash: string;
    nowMs: number;
  }): Promise<GovernanceHoldReassessmentRecord>;
  listEscalations(input: {
    status: GovernanceEscalationStatus | null;
    limit: number;
    offset: number;
  }): Promise<GovernanceEscalationRecord[]>;
  runEscalationSweep(input: {
    nowMs: number;
    policy: GovernancePolicyConfig;
    administrators: ReadonlySet<string>;
  }): Promise<GovernanceEscalationSweepResult>;
  updateEscalationStatus(input: {
    escalationId: string;
    actorId: string;
    status: "acknowledged" | "resolved";
    note: string | null;
    nowMs: number;
  }): Promise<GovernanceEscalationRecord>;
  listGlobalAuditEntries(input: {
    actorId: string | null;
    action: string | null;
    caseId: string | null;
    limit: number;
    offset: number;
  }): Promise<GlobalModerationAuditRecord[]>;
  getActiveGovernancePolicy(): Promise<GovernancePolicyConfig>;
  saveGovernancePolicyVersion(
    input: ValidatedGovernancePolicyInput & { actorId: string; nowMs: number },
  ): Promise<GovernancePolicyConfig>;
  computeTransparencyMetrics(input: {
    periodStartMs: number | null;
    periodEndMs: number | null;
  }): Promise<GovernanceTransparencyMetrics>;
  listTransparencySnapshots(limit: number): Promise<GovernanceTransparencySnapshotRecord[]>;
  publishTransparencySnapshot(input: {
    periodLabel: string;
    periodStartMs: number;
    periodEndMs: number;
    metrics: GovernanceTransparencyMetrics;
    publishedBy: string;
    nowMs: number;
  }): Promise<GovernanceTransparencySnapshotRecord>;
  getGovernanceOverview(input: {
    nowMs: number;
    administrators: ReadonlySet<string>;
  }): Promise<GovernanceOverviewSnapshot>;
}

const msToIso = (value: unknown): string => new Date(Number(value)).toISOString();
const msToIsoOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : new Date(Number(value)).toISOString();

function parseBrightLines(raw: unknown): readonly GovernanceBrightLineRule[] {
  if (typeof raw !== "string") return DEFAULT_GOVERNANCE_BRIGHT_LINES;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_GOVERNANCE_BRIGHT_LINES;
    return parsed as GovernanceBrightLineRule[];
  } catch {
    return DEFAULT_GOVERNANCE_BRIGHT_LINES;
  }
}

function mapPolicyRow(row: Record<string, unknown>): GovernancePolicyConfig {
  return {
    version: Number(row.version),
    holdReassessmentIntervalDays: Number(row.hold_reassessment_interval_days),
    caseSlaWarningDays: Number(row.case_sla_warning_days),
    caseEscalationDays: Number(row.case_escalation_days),
    appealWindowDays: Number(row.appeal_window_days),
    evidenceRetentionDays: Number(row.evidence_retention_days),
    auditRetentionDays: Number(row.audit_retention_days),
    rubricSummary: String(row.rubric_summary),
    brightLines: parseBrightLines(row.bright_lines_json),
    updatedBy: String(row.updated_by),
    createdAt: msToIso(row.created_at),
  };
}

function mapEscalationRow(row: Record<string, unknown>): GovernanceEscalationRecord {
  return {
    id: String(row.id),
    caseId: row.case_id == null ? null : String(row.case_id),
    holdId: row.hold_id == null ? null : String(row.hold_id),
    appealId: row.appeal_id == null ? null : String(row.appeal_id),
    kind: String(row.kind) as GovernanceEscalationKind,
    severity: String(row.severity) as GovernanceEscalationSeverity,
    status: String(row.status) as GovernanceEscalationStatus,
    dedupeKey: String(row.dedupe_key),
    summary: String(row.summary),
    acknowledgedBy: row.acknowledged_by == null ? null : String(row.acknowledged_by),
    acknowledgedAt: msToIsoOrNull(row.acknowledged_at),
    resolvedBy: row.resolved_by == null ? null : String(row.resolved_by),
    resolvedAt: msToIsoOrNull(row.resolved_at),
    resolutionNote: row.resolution_note == null ? null : String(row.resolution_note),
    createdAt: msToIso(row.created_at),
    updatedAt: msToIso(row.updated_at),
  };
}

function mapSnapshotRow(row: Record<string, unknown>): GovernanceTransparencySnapshotRecord {
  const metrics = JSON.parse(String(row.metrics_json)) as GovernanceTransparencyMetrics;
  return {
    id: String(row.id),
    periodLabel: String(row.period_label),
    periodStart: msToIso(row.period_start),
    periodEnd: msToIso(row.period_end),
    metrics,
    publishedBy: String(row.published_by),
    createdAt: msToIso(row.created_at),
  };
}

function mapHoldRow(
  row: Record<string, unknown>,
  nowMs: number,
  defaultIntervalDays: number,
): GovernanceHoldRecord {
  const createdAtMs = Number(row.created_at);
  const active = Number(row.active) === 1;
  const nextReviewMs =
    row.latest_next_review_at != null
      ? Number(row.latest_next_review_at)
      : createdAtMs + defaultIntervalDays * GOVERNANCE_DAY_MS;
  return {
    holdId: String(row.id),
    caseId: String(row.case_id),
    targetType: String(row.target_type) as ModerationTargetType,
    targetId: String(row.target_id),
    active,
    createdAt: msToIso(createdAtMs),
    releasedAt: msToIsoOrNull(row.released_at),
    reassessmentCount: Number(row.reassessment_count ?? 0),
    lastReassessedAt: msToIsoOrNull(row.last_reassessed_at),
    nextReviewAt: msToIso(nextReviewMs),
    overdueForReassessment: active && nextReviewMs <= nowMs,
    lastOutcome:
      row.last_outcome == null
        ? null
        : (String(row.last_outcome) as GovernanceHoldReassessmentOutcome),
    lastRationale: row.last_rationale == null ? null : String(row.last_rationale),
  };
}

/* -------------------------------------------------------------------------- */
/* SQLite Implementation                                                      */
/* -------------------------------------------------------------------------- */

export function createSqliteGovernanceStore(db: SqliteRunner): GovernanceStore {
  const all = (sql: string, ...params: unknown[]): SqliteRow[] =>
    db.prepare(sql).all(...params);
  const get = (sql: string, ...params: unknown[]): SqliteRow | undefined =>
    db.prepare(sql).get(...params);
  const run = (sql: string, ...params: unknown[]) =>
    db.prepare(sql).run(...params);

  const getActiveGovernancePolicy = async (): Promise<GovernancePolicyConfig> => {
    const row = get("SELECT * FROM governance_policies ORDER BY version DESC LIMIT 1");
    return row ? mapPolicyRow(row) : DEFAULT_GOVERNANCE_POLICY;
  };

  const listMyModerationDecisions: GovernanceStore["listMyModerationDecisions"] = async ({
    subjectId,
    limit,
    offset,
  }) => {
    const rows = all(
      `SELECT d.id AS decision_id, d.case_id, c.target_type, c.target_id, d.action,
              d.reason_category, d.created_at, d.notice_sent_at, d.appeal_deadline,
              (SELECT a.id FROM moderation_appeals a WHERE a.decision_id = d.id ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS appeal_id,
              (SELECT a.status FROM moderation_appeals a WHERE a.decision_id = d.id ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS appeal_status,
              (SELECT h.id FROM moderation_holds h WHERE h.case_id = d.case_id ORDER BY h.active DESC, h.created_at DESC, h.id DESC LIMIT 1) AS hold_id,
              (SELECT h.active FROM moderation_holds h WHERE h.case_id = d.case_id ORDER BY h.active DESC, h.created_at DESC, h.id DESC LIMIT 1) AS hold_active
       FROM moderation_decisions d
       JOIN moderation_cases c ON c.id = d.case_id
       WHERE c.subject_id = ?
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT ? OFFSET ?`,
      subjectId,
      limit,
      offset,
    );
    return rows.map((row) => ({
      decisionId: String(row.decision_id),
      caseId: String(row.case_id),
      targetType: String(row.target_type) as ModerationTargetType,
      targetId: String(row.target_id),
      action: String(row.action) as ModerationDecisionAction,
      reasonCategory: String(row.reason_category) as ModerationReasonCategory,
      createdAt: msToIso(row.created_at),
      noticeSentAt: msToIsoOrNull(row.notice_sent_at),
      appealDeadline: msToIsoOrNull(row.appeal_deadline),
      appealId: row.appeal_id == null ? null : String(row.appeal_id),
      appealStatus:
        row.appeal_status == null ? null : (String(row.appeal_status) as ModerationAppealStatus),
      holdId: row.hold_id == null ? null : String(row.hold_id),
      holdActive: Number(row.hold_active ?? 0) === 1,
    }));
  };

  const listMyModerationReports: GovernanceStore["listMyModerationReports"] = async ({
    reporterId,
    limit,
    offset,
  }) => {
    const rows = all(
      `SELECT r.id AS report_id, r.case_id, r.target_type, r.target_id, r.reason,
              c.status AS case_status, r.created_at
       FROM moderation_reports r
       JOIN moderation_cases c ON c.id = r.case_id
       WHERE r.reporter_id = ?
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ? OFFSET ?`,
      reporterId,
      limit,
      offset,
    );
    return rows.map((row) => ({
      reportId: String(row.report_id),
      caseId: String(row.case_id),
      targetType: String(row.target_type) as ModerationTargetType,
      targetId: String(row.target_id),
      reason: String(row.reason) as ModerationReasonCode,
      caseStatus: String(row.case_status) as ModerationCaseStatus,
      createdAt: msToIso(row.created_at),
    }));
  };

  const listGovernanceHolds: GovernanceStore["listGovernanceHolds"] = async ({
    activeOnly,
    nowMs,
    defaultIntervalDays,
    limit,
    offset,
  }) => {
    const whereClause = activeOnly ? "WHERE h.active = 1" : "";
    const rows = all(
      `SELECT h.id, h.case_id, h.target_type, h.target_id, h.active, h.created_at, h.released_at,
              (SELECT COUNT(*) FROM governance_hold_reassessments r WHERE r.hold_id = h.id) AS reassessment_count,
              (SELECT r.created_at FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_reassessed_at,
              (SELECT r.next_review_at FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS latest_next_review_at,
              (SELECT r.outcome FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_outcome,
              (SELECT r.rationale FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_rationale
       FROM moderation_holds h
       ${whereClause}
       ORDER BY h.active DESC, h.created_at ASC, h.id ASC
       LIMIT ? OFFSET ?`,
      limit,
      offset,
    );
    return rows.map((row) => mapHoldRow(row, nowMs, defaultIntervalDays));
  };

  const getHoldContext: GovernanceStore["getHoldContext"] = async ({ holdId }) => {
    const hold = get(
      `SELECT h.id, h.case_id, h.target_type, h.target_id, h.active, c.subject_id,
              (SELECT d.reviewer_id FROM moderation_decisions d WHERE d.case_id = h.case_id ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS original_reviewer_id
       FROM moderation_holds h
       JOIN moderation_cases c ON c.id = h.case_id
       WHERE h.id = ?`,
      holdId,
    );
    if (!hold) return null;
    const reporters = all(
      "SELECT DISTINCT reporter_id FROM moderation_reports WHERE case_id = ?",
      String(hold.case_id),
    ).map((r) => String(r.reporter_id));
    return {
      holdId: String(hold.id),
      caseId: String(hold.case_id),
      targetType: String(hold.target_type) as ModerationTargetType,
      targetId: String(hold.target_id),
      active: Number(hold.active) === 1,
      subjectId: hold.subject_id == null ? null : String(hold.subject_id),
      originalReviewerId:
        hold.original_reviewer_id == null ? null : String(hold.original_reviewer_id),
      reporterIds: reporters,
    };
  };

  const reassessModerationHold: GovernanceStore["reassessModerationHold"] = async (input) => {
    const reassessmentId = randomUUID();
    let articleDemotedToDraft = false;
    let replayed: GovernanceHoldReassessmentRecord | null = null;

    run("BEGIN IMMEDIATE");
    try {
      const existing = get(
        `SELECT * FROM governance_hold_reassessments
         WHERE reviewer_id = ? AND idempotency_key_hash = ?`,
        input.reviewerId,
        input.idempotencyKeyHash,
      );
      if (existing) {
        if (String(existing.request_hash) !== input.requestHash) {
          throw new ModerationConflictError(
            "Idempotency-Key already used with a different reassessment payload.",
          );
        }
        replayed = {
          id: String(existing.id),
          holdId: String(existing.hold_id),
          caseId: String(existing.case_id),
          reviewerId: String(existing.reviewer_id),
          outcome: String(existing.outcome) as GovernanceHoldReassessmentOutcome,
          rationale: String(existing.rationale),
          nextReviewAt: msToIsoOrNull(existing.next_review_at),
          createdAt: msToIso(existing.created_at),
          holdReleased: String(existing.outcome) === "released",
          articleDemotedToDraft: false,
          idempotentReplay: true,
        };
        run("COMMIT");
        return replayed;
      }

      const hold = get(
        "SELECT id, case_id, target_type, target_id, active FROM moderation_holds WHERE id = ?",
        input.holdId,
      );
      if (!hold) throw new ModerationNotFoundError("The moderation hold was not found.");
      if (Number(hold.active) !== 1) {
        throw new ModerationConflictError("The moderation hold is already released.");
      }

      run(
        `INSERT INTO governance_hold_reassessments (
           id, hold_id, case_id, reviewer_id, outcome, rationale, next_review_at,
           idempotency_key_hash, request_hash, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        reassessmentId,
        input.holdId,
        input.caseId,
        input.reviewerId,
        input.outcome,
        input.rationale,
        input.nextReviewAtMs,
        input.idempotencyKeyHash,
        input.requestHash,
        input.nowMs,
      );

      if (input.outcome === "released") {
        const holdRes = run(
          "UPDATE moderation_holds SET active = 0, released_at = ? WHERE id = ? AND active = 1",
          input.nowMs,
          input.holdId,
        );
        if (Number(holdRes.changes ?? 0) === 0) {
          throw new ModerationConflictError("The moderation hold is already released.");
        }
        if (String(hold.target_type) === "article") {
          const remaining = get(
            "SELECT COUNT(*) AS remaining FROM moderation_holds WHERE target_type = 'article' AND target_id = ? AND active = 1",
            String(hold.target_id),
          );
          if (Number(remaining?.remaining ?? 0) === 0) {
            const res = run(
              "UPDATE articles SET status = 'draft', published_at = NULL, updated_at = ? WHERE id = ? AND status = 'published' AND deleted_at IS NULL",
              new Date(input.nowMs).toISOString(),
              String(hold.target_id),
            );
            articleDemotedToDraft = Number(res.changes ?? 0) > 0;
          }
        }
      }

      // Auto-resolve any active hold_reassessment_due escalation for this hold
      run(
        `UPDATE governance_escalations
         SET status = 'resolved', resolved_by = ?, resolved_at = ?, resolution_note = ?, updated_at = ?
         WHERE hold_id = ? AND kind = 'hold_reassessment_due' AND status IN ('open', 'acknowledged')`,
        input.reviewerId,
        input.nowMs,
        `Reassessed hold (${input.outcome})`,
        input.nowMs,
        input.holdId,
      );

      run(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES (?, ?, ?, ?, ?)",
        randomUUID(),
        input.reviewerId,
        `hold.reassess.${input.outcome}`,
        input.caseId,
        input.nowMs,
      );
      run("COMMIT");
    } catch (error) {
      run("ROLLBACK");
      throw error;
    }

    return {
      id: reassessmentId,
      holdId: input.holdId,
      caseId: input.caseId,
      reviewerId: input.reviewerId,
      outcome: input.outcome,
      rationale: input.rationale,
      nextReviewAt: msToIsoOrNull(input.nextReviewAtMs),
      createdAt: msToIso(input.nowMs),
      holdReleased: input.outcome === "released",
      articleDemotedToDraft,
      idempotentReplay: false,
    };
  };

  const listEscalations: GovernanceStore["listEscalations"] = async ({ status, limit, offset }) => {
    const rows = status
      ? all(
          `SELECT * FROM governance_escalations WHERE status = ?
           ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, created_at DESC, id DESC
           LIMIT ? OFFSET ?`,
          status,
          limit,
          offset,
        )
      : all(
          `SELECT * FROM governance_escalations
           ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
                    CASE severity WHEN 'critical' THEN 0 ELSE 1 END,
                    created_at DESC, id DESC
           LIMIT ? OFFSET ?`,
          limit,
          offset,
        );
    return rows.map(mapEscalationRow);
  };

  const runEscalationSweep: GovernanceStore["runEscalationSweep"] = async ({
    nowMs,
    policy,
    administrators,
  }) => {
    const createdIds: string[] = [];
    const insertIfAbsent = (params: {
      caseId: string | null;
      holdId: string | null;
      appealId: string | null;
      kind: GovernanceEscalationKind;
      severity: GovernanceEscalationSeverity;
      dedupeKey: string;
      summary: string;
    }) => {
      const id = randomUUID();
      const res = run(
        `INSERT INTO governance_escalations (
           id, case_id, hold_id, appeal_id, kind, severity, status, dedupe_key, summary, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)
         ON CONFLICT (dedupe_key) WHERE status IN ('open', 'acknowledged') DO NOTHING`,
        id,
        params.caseId,
        params.holdId,
        params.appealId,
        params.kind,
        params.severity,
        params.dedupeKey,
        params.summary,
        nowMs,
        nowMs,
      );
      if (Number(res.changes ?? 0) > 0) {
        createdIds.push(id);
      }
    };

    // 1. Open cases exceeding SLA warning or 180-day mandatory escalation
    const openCases = all("SELECT id, created_at FROM moderation_cases WHERE status = 'open'");
    for (const row of openCases) {
      const caseId = String(row.id);
      const createdAtMs = Number(row.created_at);
      const sla = classifyOpenCaseSla(createdAtMs, nowMs, policy);
      if (sla === "overdue_180d") {
        const ageDays = Math.floor((nowMs - createdAtMs) / GOVERNANCE_DAY_MS);
        insertIfAbsent({
          caseId,
          holdId: null,
          appealId: null,
          kind: "case_180d_overdue",
          severity: "critical",
          dedupeKey: `case_180d_overdue:${caseId}`,
          summary: `Open moderation case ${caseId} has aged ${ageDays} days (>= ${policy.caseEscalationDays}d mandatory escalation threshold).`,
        });
      } else if (sla === "warning") {
        const ageDays = Math.floor((nowMs - createdAtMs) / GOVERNANCE_DAY_MS);
        insertIfAbsent({
          caseId,
          holdId: null,
          appealId: null,
          kind: "case_sla_warning",
          severity: "warning",
          dedupeKey: `case_sla_warning:${caseId}`,
          summary: `Open moderation case ${caseId} has aged ${ageDays} days (>= ${policy.caseSlaWarningDays}d SLA warning threshold).`,
        });
      }
    }

    // 2. Pending appeals with zero eligible independent reviewers (ADR 0026 T06)
    const pendingAppeals = all(
      `SELECT a.id AS appeal_id, a.case_id, a.subject_id, d.reviewer_id
       FROM moderation_appeals a
       JOIN moderation_decisions d ON d.id = a.decision_id
       WHERE a.status = 'pending'`,
    );
    for (const row of pendingAppeals) {
      const caseId = String(row.case_id);
      const appealId = String(row.appeal_id);
      const reporterIds = all(
        "SELECT DISTINCT reporter_id FROM moderation_reports WHERE case_id = ?",
        caseId,
      ).map((r) => String(r.reporter_id));
      const eligible = hasEligibleIndependentReviewer({
        administrators,
        originalReviewerId: String(row.reviewer_id),
        subjectId: row.subject_id == null ? null : String(row.subject_id),
        reporterIds,
      });
      if (!eligible) {
        insertIfAbsent({
          caseId,
          holdId: null,
          appealId,
          kind: "appeal_no_independent_reviewer",
          severity: "critical",
          dedupeKey: `appeal_no_independent_reviewer:${appealId}`,
          summary: `Pending appeal ${appealId} on case ${caseId} has no eligible independent administrator in ADMIN_USER_IDS.`,
        });
      }
    }

    // 3. Active holds due for reassessment (ADR 0026 P9)
    const activeHolds = await listGovernanceHolds({
      activeOnly: true,
      nowMs,
      defaultIntervalDays: policy.holdReassessmentIntervalDays,
      limit: 500,
      offset: 0,
    });
    for (const hold of activeHolds) {
      if (hold.overdueForReassessment) {
        insertIfAbsent({
          caseId: hold.caseId,
          holdId: hold.holdId,
          appealId: null,
          kind: "hold_reassessment_due",
          severity: "warning",
          dedupeKey: `hold_reassessment_due:${hold.holdId}`,
          summary: `Active visibility hold ${hold.holdId} on ${hold.targetType} reached its reassessment date (${hold.nextReviewAt.slice(0, 10)}).`,
        });
      }
    }

    const totalOpenRow = get(
      "SELECT COUNT(*) AS count FROM governance_escalations WHERE status IN ('open', 'acknowledged')",
    );
    return {
      createdCount: createdIds.length,
      totalOpen: Number(totalOpenRow?.count ?? 0),
      createdIds,
    };
  };

  const updateEscalationStatus: GovernanceStore["updateEscalationStatus"] = async ({
    escalationId,
    actorId,
    status,
    note,
    nowMs,
  }) => {
    run("BEGIN IMMEDIATE");
    try {
      const existing = get("SELECT * FROM governance_escalations WHERE id = ?", escalationId);
      if (!existing) throw new ModerationNotFoundError("The governance escalation was not found.");
      if (String(existing.status) === "resolved") {
        throw new ModerationConflictError("The governance escalation is already resolved.");
      }
      if (status === "acknowledged") {
        const res = run(
          `UPDATE governance_escalations
           SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ?, updated_at = ?
           WHERE id = ? AND status != 'resolved'`,
          actorId,
          nowMs,
          nowMs,
          escalationId,
        );
        if (Number(res.changes ?? 0) === 0) {
          throw new ModerationConflictError("The governance escalation is already resolved.");
        }
      } else {
        const res = run(
          `UPDATE governance_escalations
           SET status = 'resolved', resolved_by = ?, resolved_at = ?, resolution_note = ?, updated_at = ?
           WHERE id = ? AND status != 'resolved'`,
          actorId,
          nowMs,
          note,
          nowMs,
          escalationId,
        );
        if (Number(res.changes ?? 0) === 0) {
          throw new ModerationConflictError("The governance escalation is already resolved.");
        }
      }
      run(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES (?, ?, ?, ?, ?)",
        randomUUID(),
        actorId,
        `escalation.${status}`,
        existing.case_id == null ? null : String(existing.case_id),
        nowMs,
      );
      const updated = get("SELECT * FROM governance_escalations WHERE id = ?", escalationId);
      run("COMMIT");
      return mapEscalationRow(updated!);
    } catch (error) {
      run("ROLLBACK");
      throw error;
    }
  };

  const listGlobalAuditEntries: GovernanceStore["listGlobalAuditEntries"] = async ({
    actorId,
    action,
    caseId,
    limit,
    offset,
  }) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (actorId) {
      clauses.push("actor_id = ?");
      params.push(actorId);
    }
    if (action) {
      clauses.push("action = ?");
      params.push(action);
    }
    if (caseId) {
      clauses.push("case_id = ?");
      params.push(caseId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = all(
      `SELECT id, actor_id, action, case_id, created_at
       FROM moderation_audit
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    return rows.map((row) => ({
      id: String(row.id),
      actorId: String(row.actor_id),
      action: String(row.action),
      caseId: row.case_id == null ? null : String(row.case_id),
      createdAt: msToIso(row.created_at),
    }));
  };

  const saveGovernancePolicyVersion: GovernanceStore["saveGovernancePolicyVersion"] = async (
    input,
  ) => {
    const id = randomUUID();
    run("BEGIN IMMEDIATE");
    try {
      const current = get("SELECT MAX(version) AS max_ver FROM governance_policies");
      const nextVersion = Number(current?.max_ver ?? 0) + 1;
      run(
        `INSERT INTO governance_policies (
           id, version, hold_reassessment_interval_days, case_sla_warning_days, case_escalation_days,
           appeal_window_days, evidence_retention_days, audit_retention_days,
           rubric_summary, bright_lines_json, updated_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        nextVersion,
        input.holdReassessmentIntervalDays,
        input.caseSlaWarningDays,
        input.caseEscalationDays,
        input.appealWindowDays,
        input.evidenceRetentionDays,
        input.auditRetentionDays,
        input.rubricSummary,
        JSON.stringify(input.brightLines),
        input.actorId,
        input.nowMs,
      );
      run(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES (?, ?, ?, NULL, ?)",
        randomUUID(),
        input.actorId,
        `governance.policy.v${nextVersion}`,
        input.nowMs,
      );
      const saved = get("SELECT * FROM governance_policies WHERE id = ?", id);
      run("COMMIT");
      return mapPolicyRow(saved!);
    } catch (error) {
      run("ROLLBACK");
      throw error;
    }
  };

  const computeTransparencyMetrics: GovernanceStore["computeTransparencyMetrics"] = async ({
    periodStartMs,
    periodEndMs,
  }) => {
    const timeFilter = (col: string): { clause: string; params: unknown[] } => {
      const parts: string[] = [];
      const params: unknown[] = [];
      if (periodStartMs !== null) {
        parts.push(`${col} >= ?`);
        params.push(periodStartMs);
      }
      if (periodEndMs !== null) {
        parts.push(`${col} <= ?`);
        params.push(periodEndMs);
      }
      return {
        clause: parts.length > 0 ? `WHERE ${parts.join(" AND ")}` : "",
        params,
      };
    };

    const rFilter = timeFilter("created_at");
    const reportsByTargetType: Record<string, number> = {};
    for (const row of all(
      `SELECT target_type, COUNT(*) AS cnt FROM moderation_reports ${rFilter.clause} GROUP BY target_type`,
      ...rFilter.params,
    )) {
      reportsByTargetType[String(row.target_type)] = Number(row.cnt);
    }
    const reportsByReason: Record<string, number> = {};
    let totalReports = 0;
    for (const row of all(
      `SELECT reason, COUNT(*) AS cnt FROM moderation_reports ${rFilter.clause} GROUP BY reason`,
      ...rFilter.params,
    )) {
      const cnt = Number(row.cnt);
      reportsByReason[String(row.reason)] = cnt;
      totalReports += cnt;
    }

    const cFilter = timeFilter("created_at");
    const caseCounts: Record<string, number> = { open: 0, decided: 0, appealed: 0, closed: 0 };
    let totalCases = 0;
    for (const row of all(
      `SELECT status, COUNT(*) AS cnt FROM moderation_cases ${cFilter.clause} GROUP BY status`,
      ...cFilter.params,
    )) {
      const cnt = Number(row.cnt);
      caseCounts[String(row.status)] = cnt;
      totalCases += cnt;
    }

    const dFilter = timeFilter("d.created_at");
    let decisionsNoAction = 0;
    let decisionsVisibilityHold = 0;
    const decisionsByCategory: Record<string, number> = {};
    const decisionDurationsMs: number[] = [];
    for (const row of all(
      `SELECT d.action, d.reason_category, d.created_at AS decided_at, c.created_at AS case_created_at
       FROM moderation_decisions d
       JOIN moderation_cases c ON c.id = d.case_id
       ${dFilter.clause}`,
      ...dFilter.params,
    )) {
      if (String(row.action) === "visibility_hold") decisionsVisibilityHold += 1;
      else decisionsNoAction += 1;
      const cat = String(row.reason_category);
      decisionsByCategory[cat] = (decisionsByCategory[cat] ?? 0) + 1;
      decisionDurationsMs.push(Math.max(0, Number(row.decided_at) - Number(row.case_created_at)));
    }
    const decisionsTotal = decisionsNoAction + decisionsVisibilityHold;

    const hFilter = timeFilter("created_at");
    let activeHolds = 0;
    let releasedHolds = 0;
    for (const row of all(
      `SELECT active, COUNT(*) AS cnt FROM moderation_holds ${hFilter.clause} GROUP BY active`,
      ...hFilter.params,
    )) {
      if (Number(row.active) === 1) activeHolds = Number(row.cnt);
      else releasedHolds = Number(row.cnt);
    }

    const hrFilter = timeFilter("created_at");
    let holdReassessmentsRenewed = 0;
    let holdReassessmentsReleased = 0;
    for (const row of all(
      `SELECT outcome, COUNT(*) AS cnt FROM governance_hold_reassessments ${hrFilter.clause} GROUP BY outcome`,
      ...hrFilter.params,
    )) {
      if (String(row.outcome) === "released") holdReassessmentsReleased = Number(row.cnt);
      else holdReassessmentsRenewed = Number(row.cnt);
    }

    const aFilter = timeFilter("created_at");
    let appealsPending = 0;
    let appealsUpheld = 0;
    let appealsReversed = 0;
    for (const row of all(
      `SELECT status, COUNT(*) AS cnt FROM moderation_appeals ${aFilter.clause} GROUP BY status`,
      ...aFilter.params,
    )) {
      const s = String(row.status);
      if (s === "pending") appealsPending = Number(row.cnt);
      else if (s === "upheld") appealsUpheld = Number(row.cnt);
      else if (s === "reversed") appealsReversed = Number(row.cnt);
    }
    const appealsTotal = appealsPending + appealsUpheld + appealsReversed;
    const resolvedAppeals = appealsUpheld + appealsReversed;

    const eFilter = timeFilter("created_at");
    const escWhere =
      eFilter.clause.length > 0
        ? `${eFilter.clause} AND status IN ('open', 'acknowledged')`
        : "WHERE status IN ('open', 'acknowledged')";
    const escRow = get(
      `SELECT COUNT(*) AS open_cnt,
              COALESCE(SUM(CASE WHEN severity = 'critical' THEN 1 ELSE 0 END), 0) AS critical_cnt
       FROM governance_escalations
       ${escWhere}`,
      ...eFilter.params,
    );

    return {
      totalReports,
      totalCases,
      openCases: caseCounts.open ?? 0,
      decidedCases: caseCounts.decided ?? 0,
      appealedCases: caseCounts.appealed ?? 0,
      closedCases: caseCounts.closed ?? 0,
      decisionsTotal,
      decisionsNoAction,
      decisionsVisibilityHold,
      holdRatePercent: computeRatePercent(decisionsVisibilityHold, decisionsTotal),
      activeHolds,
      releasedHolds,
      holdReassessmentsTotal: holdReassessmentsRenewed + holdReassessmentsReleased,
      holdReassessmentsRenewed,
      holdReassessmentsReleased,
      appealsTotal,
      appealsPending,
      appealsUpheld,
      appealsReversed,
      appealReversalRatePercent: computeRatePercent(appealsReversed, resolvedAppeals),
      medianDecisionHours: computeMedianHours(decisionDurationsMs),
      openEscalations: Number(escRow?.open_cnt ?? 0),
      criticalEscalations: Number(escRow?.critical_cnt ?? 0),
      reportsByTargetType,
      reportsByReason,
      decisionsByCategory,
    };
  };

  const listTransparencySnapshots: GovernanceStore["listTransparencySnapshots"] = async (limit) => {
    const rows = all(
      "SELECT * FROM governance_transparency_snapshots ORDER BY period_end DESC, created_at DESC LIMIT ?",
      limit,
    );
    return rows.map(mapSnapshotRow);
  };

  const publishTransparencySnapshot: GovernanceStore["publishTransparencySnapshot"] = async (
    input,
  ) => {
    const id = randomUUID();
    run("BEGIN IMMEDIATE");
    try {
      const dup = get(
        "SELECT id FROM governance_transparency_snapshots WHERE period_label = ?",
        input.periodLabel,
      );
      if (dup) {
        throw new ModerationConflictError(
          `Transparency snapshot '${input.periodLabel}' already exists.`,
        );
      }
      run(
        `INSERT INTO governance_transparency_snapshots (
           id, period_label, period_start, period_end, metrics_json, published_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.periodLabel,
        input.periodStartMs,
        input.periodEndMs,
        JSON.stringify(input.metrics),
        input.publishedBy,
        input.nowMs,
      );
      run(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES (?, ?, ?, NULL, ?)",
        randomUUID(),
        input.publishedBy,
        "governance.transparency.publish",
        input.nowMs,
      );
      const saved = get("SELECT * FROM governance_transparency_snapshots WHERE id = ?", id);
      run("COMMIT");
      return mapSnapshotRow(saved!);
    } catch (error) {
      run("ROLLBACK");
      throw error;
    }
  };

  const getGovernanceOverview: GovernanceStore["getGovernanceOverview"] = async ({ nowMs }) => {
    const policy = await getActiveGovernancePolicy();
    const liveMetrics = await computeTransparencyMetrics({ periodStartMs: null, periodEndMs: null });
    const openCaseTimes = all("SELECT created_at FROM moderation_cases WHERE status = 'open'").map(
      (r) => Number(r.created_at),
    );
    const slaAgingBuckets = computeSlaAgingBuckets(openCaseTimes, nowMs);
    const recentHolds = await listGovernanceHolds({
      activeOnly: false,
      nowMs,
      defaultIntervalDays: policy.holdReassessmentIntervalDays,
      limit: 50,
      offset: 0,
    });
    const activeHoldsDueForReassessment = recentHolds.filter(
      (h) => h.overdueForReassessment,
    ).length;
    const openEscalations = await listEscalations({ status: null, limit: 50, offset: 0 });
    const recentAudit = await listGlobalAuditEntries({
      actorId: null,
      action: null,
      caseId: null,
      limit: 50,
      offset: 0,
    });
    const snapshots = await listTransparencySnapshots(12);
    return {
      policy,
      liveMetrics,
      slaAgingBuckets,
      activeHoldsDueForReassessment,
      openEscalations,
      recentHolds,
      recentAudit,
      snapshots,
    };
  };

  return {
    listMyModerationDecisions,
    listMyModerationReports,
    listGovernanceHolds,
    getHoldContext,
    reassessModerationHold,
    listEscalations,
    runEscalationSweep,
    updateEscalationStatus,
    listGlobalAuditEntries,
    getActiveGovernancePolicy,
    saveGovernancePolicyVersion,
    computeTransparencyMetrics,
    listTransparencySnapshots,
    publishTransparencySnapshot,
    getGovernanceOverview,
  };
}

/* -------------------------------------------------------------------------- */
/* PostgreSQL Implementation                                                  */
/* -------------------------------------------------------------------------- */

export function createPostgresGovernanceStore(pg: PgDatabase): GovernanceStore {
  const query = async (sql: string, params: unknown[] = []): Promise<PgRow[]> =>
    pg.unsafe(sql, params);

  const getActiveGovernancePolicy = async (): Promise<GovernancePolicyConfig> => {
    const rows = await query("SELECT * FROM governance_policies ORDER BY version DESC LIMIT 1");
    return rows[0] ? mapPolicyRow(rows[0]) : DEFAULT_GOVERNANCE_POLICY;
  };

  const listMyModerationDecisions: GovernanceStore["listMyModerationDecisions"] = async ({
    subjectId,
    limit,
    offset,
  }) => {
    const rows = await query(
      `SELECT d.id AS decision_id, d.case_id, c.target_type, c.target_id, d.action,
              d.reason_category, d.created_at, d.notice_sent_at, d.appeal_deadline,
              (SELECT a.id FROM moderation_appeals a WHERE a.decision_id = d.id ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS appeal_id,
              (SELECT a.status FROM moderation_appeals a WHERE a.decision_id = d.id ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS appeal_status,
              (SELECT h.id FROM moderation_holds h WHERE h.case_id = d.case_id ORDER BY h.active DESC, h.created_at DESC, h.id DESC LIMIT 1) AS hold_id,
              (SELECT h.active FROM moderation_holds h WHERE h.case_id = d.case_id ORDER BY h.active DESC, h.created_at DESC, h.id DESC LIMIT 1) AS hold_active
       FROM moderation_decisions d
       JOIN moderation_cases c ON c.id = d.case_id
       WHERE c.subject_id = $1
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT $2 OFFSET $3`,
      [subjectId, limit, offset],
    );
    return rows.map((row) => ({
      decisionId: String(row.decision_id),
      caseId: String(row.case_id),
      targetType: String(row.target_type) as ModerationTargetType,
      targetId: String(row.target_id),
      action: String(row.action) as ModerationDecisionAction,
      reasonCategory: String(row.reason_category) as ModerationReasonCategory,
      createdAt: msToIso(row.created_at),
      noticeSentAt: msToIsoOrNull(row.notice_sent_at),
      appealDeadline: msToIsoOrNull(row.appeal_deadline),
      appealId: row.appeal_id == null ? null : String(row.appeal_id),
      appealStatus:
        row.appeal_status == null ? null : (String(row.appeal_status) as ModerationAppealStatus),
      holdId: row.hold_id == null ? null : String(row.hold_id),
      holdActive: Number(row.hold_active ?? 0) === 1,
    }));
  };

  const listMyModerationReports: GovernanceStore["listMyModerationReports"] = async ({
    reporterId,
    limit,
    offset,
  }) => {
    const rows = await query(
      `SELECT r.id AS report_id, r.case_id, r.target_type, r.target_id, r.reason,
              c.status AS case_status, r.created_at
       FROM moderation_reports r
       JOIN moderation_cases c ON c.id = r.case_id
       WHERE r.reporter_id = $1
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT $2 OFFSET $3`,
      [reporterId, limit, offset],
    );
    return rows.map((row) => ({
      reportId: String(row.report_id),
      caseId: String(row.case_id),
      targetType: String(row.target_type) as ModerationTargetType,
      targetId: String(row.target_id),
      reason: String(row.reason) as ModerationReasonCode,
      caseStatus: String(row.case_status) as ModerationCaseStatus,
      createdAt: msToIso(row.created_at),
    }));
  };

  const listGovernanceHolds: GovernanceStore["listGovernanceHolds"] = async ({
    activeOnly,
    nowMs,
    defaultIntervalDays,
    limit,
    offset,
  }) => {
    const whereClause = activeOnly ? "WHERE h.active = 1" : "";
    const rows = await query(
      `SELECT h.id, h.case_id, h.target_type, h.target_id, h.active, h.created_at, h.released_at,
              (SELECT COUNT(*) FROM governance_hold_reassessments r WHERE r.hold_id = h.id) AS reassessment_count,
              (SELECT r.created_at FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_reassessed_at,
              (SELECT r.next_review_at FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS latest_next_review_at,
              (SELECT r.outcome FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_outcome,
              (SELECT r.rationale FROM governance_hold_reassessments r WHERE r.hold_id = h.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_rationale
       FROM moderation_holds h
       ${whereClause}
       ORDER BY h.active DESC, h.created_at ASC, h.id ASC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
    return rows.map((row) => mapHoldRow(row, nowMs, defaultIntervalDays));
  };

  const getHoldContext: GovernanceStore["getHoldContext"] = async ({ holdId }) => {
    const holds = await query(
      `SELECT h.id, h.case_id, h.target_type, h.target_id, h.active, c.subject_id,
              (SELECT d.reviewer_id FROM moderation_decisions d WHERE d.case_id = h.case_id ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS original_reviewer_id
       FROM moderation_holds h
       JOIN moderation_cases c ON c.id = h.case_id
       WHERE h.id = $1`,
      [holdId],
    );
    const hold = holds[0];
    if (!hold) return null;
    const reporters = await query(
      "SELECT DISTINCT reporter_id FROM moderation_reports WHERE case_id = $1",
      [String(hold.case_id)],
    );
    return {
      holdId: String(hold.id),
      caseId: String(hold.case_id),
      targetType: String(hold.target_type) as ModerationTargetType,
      targetId: String(hold.target_id),
      active: Number(hold.active) === 1,
      subjectId: hold.subject_id == null ? null : String(hold.subject_id),
      originalReviewerId:
        hold.original_reviewer_id == null ? null : String(hold.original_reviewer_id),
      reporterIds: reporters.map((r) => String(r.reporter_id)),
    };
  };

  const reassessModerationHold: GovernanceStore["reassessModerationHold"] = async (input) => {
    const reassessmentId = randomUUID();
    let articleDemotedToDraft = false;
    let replayed: GovernanceHoldReassessmentRecord | null = null;

    await pg.begin(async (tx) => {
      const holds = await tx.unsafe(
        "SELECT id, case_id, target_type, target_id, active FROM moderation_holds WHERE id = $1 FOR UPDATE",
        [input.holdId],
      );
      const hold = holds[0];
      if (!hold) throw new ModerationNotFoundError("The moderation hold was not found.");

      const existingRows = await tx.unsafe(
        `SELECT * FROM governance_hold_reassessments
         WHERE reviewer_id = $1 AND idempotency_key_hash = $2`,
        [input.reviewerId, input.idempotencyKeyHash],
      );
      const existing = existingRows[0];
      if (existing) {
        if (String(existing.request_hash) !== input.requestHash) {
          throw new ModerationConflictError(
            "Idempotency-Key already used with a different reassessment payload.",
          );
        }
        replayed = {
          id: String(existing.id),
          holdId: String(existing.hold_id),
          caseId: String(existing.case_id),
          reviewerId: String(existing.reviewer_id),
          outcome: String(existing.outcome) as GovernanceHoldReassessmentOutcome,
          rationale: String(existing.rationale),
          nextReviewAt: msToIsoOrNull(existing.next_review_at),
          createdAt: msToIso(existing.created_at),
          holdReleased: String(existing.outcome) === "released",
          articleDemotedToDraft: false,
          idempotentReplay: true,
        };
        return;
      }

      if (Number(hold.active) !== 1) {
        throw new ModerationConflictError("The moderation hold is already released.");
      }

      const inserted = await tx.unsafe(
        `INSERT INTO governance_hold_reassessments (
           id, hold_id, case_id, reviewer_id, outcome, rationale, next_review_at,
           idempotency_key_hash, request_hash, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (reviewer_id, idempotency_key_hash) DO NOTHING
         RETURNING id`,
        [
          reassessmentId,
          input.holdId,
          input.caseId,
          input.reviewerId,
          input.outcome,
          input.rationale,
          input.nextReviewAtMs,
          input.idempotencyKeyHash,
          input.requestHash,
          input.nowMs,
        ],
      );
      if (inserted.length === 0) {
        const raceRows = await tx.unsafe(
          `SELECT * FROM governance_hold_reassessments
           WHERE reviewer_id = $1 AND idempotency_key_hash = $2`,
          [input.reviewerId, input.idempotencyKeyHash],
        );
        const raceRow = raceRows[0];
        if (!raceRow || String(raceRow.request_hash) !== input.requestHash) {
          throw new ModerationConflictError(
            "Idempotency-Key already used with a different reassessment payload.",
          );
        }
        replayed = {
          id: String(raceRow.id),
          holdId: String(raceRow.hold_id),
          caseId: String(raceRow.case_id),
          reviewerId: String(raceRow.reviewer_id),
          outcome: String(raceRow.outcome) as GovernanceHoldReassessmentOutcome,
          rationale: String(raceRow.rationale),
          nextReviewAt: msToIsoOrNull(raceRow.next_review_at),
          createdAt: msToIso(raceRow.created_at),
          holdReleased: String(raceRow.outcome) === "released",
          articleDemotedToDraft: false,
          idempotentReplay: true,
        };
        return;
      }

      if (input.outcome === "released") {
        const releasedRows = await tx.unsafe(
          "UPDATE moderation_holds SET active = 0, released_at = $1 WHERE id = $2 AND active = 1 RETURNING id",
          [input.nowMs, input.holdId],
        );
        if (releasedRows.length === 0) {
          throw new ModerationConflictError("The moderation hold is already released.");
        }
        if (String(hold.target_type) === "article") {
          const remaining = await tx.unsafe(
            "SELECT COUNT(*) AS remaining FROM moderation_holds WHERE target_type = 'article' AND target_id = $1 AND active = 1",
            [String(hold.target_id)],
          );
          if (Number(remaining[0]?.remaining ?? 0) === 0) {
            const updated = await tx.unsafe(
              "UPDATE articles SET status = 'draft', published_at = NULL, updated_at = $1 WHERE id::text = $2 AND status = 'published' AND deleted_at IS NULL RETURNING id",
              [new Date(input.nowMs).toISOString(), String(hold.target_id)],
            );
            articleDemotedToDraft = updated.length > 0;
          }
        }
      }

      await tx.unsafe(
        `UPDATE governance_escalations
         SET status = 'resolved', resolved_by = $1, resolved_at = $2, resolution_note = $3, updated_at = $2
         WHERE hold_id = $4 AND kind = 'hold_reassessment_due' AND status IN ('open', 'acknowledged')`,
        [input.reviewerId, input.nowMs, `Reassessed hold (${input.outcome})`, input.holdId],
      );

      await tx.unsafe(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES ($1, $2, $3, $4, $5)",
        [randomUUID(), input.reviewerId, `hold.reassess.${input.outcome}`, input.caseId, input.nowMs],
      );
    });

    if (replayed) return replayed;

    return {
      id: reassessmentId,
      holdId: input.holdId,
      caseId: input.caseId,
      reviewerId: input.reviewerId,
      outcome: input.outcome,
      rationale: input.rationale,
      nextReviewAt: msToIsoOrNull(input.nextReviewAtMs),
      createdAt: msToIso(input.nowMs),
      holdReleased: input.outcome === "released",
      articleDemotedToDraft,
      idempotentReplay: false,
    };
  };

  const listEscalations: GovernanceStore["listEscalations"] = async ({ status, limit, offset }) => {
    const rows = status
      ? await query(
          `SELECT * FROM governance_escalations WHERE status = $1
           ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, created_at DESC, id DESC
           LIMIT $2 OFFSET $3`,
          [status, limit, offset],
        )
      : await query(
          `SELECT * FROM governance_escalations
           ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
                    CASE severity WHEN 'critical' THEN 0 ELSE 1 END,
                    created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [limit, offset],
        );
    return rows.map(mapEscalationRow);
  };

  const runEscalationSweep: GovernanceStore["runEscalationSweep"] = async ({
    nowMs,
    policy,
    administrators,
  }) => {
    const createdIds: string[] = [];
    const insertIfAbsent = async (params: {
      caseId: string | null;
      holdId: string | null;
      appealId: string | null;
      kind: GovernanceEscalationKind;
      severity: GovernanceEscalationSeverity;
      dedupeKey: string;
      summary: string;
    }) => {
      const id = randomUUID();
      const inserted = await query(
        `INSERT INTO governance_escalations (
           id, case_id, hold_id, appeal_id, kind, severity, status, dedupe_key, summary, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $9, $9)
         ON CONFLICT (dedupe_key) WHERE status IN ('open', 'acknowledged') DO NOTHING
         RETURNING id`,
        [
          id,
          params.caseId,
          params.holdId,
          params.appealId,
          params.kind,
          params.severity,
          params.dedupeKey,
          params.summary,
          nowMs,
        ],
      );
      if (inserted.length > 0) {
        createdIds.push(id);
      }
    };

    const openCases = await query("SELECT id, created_at FROM moderation_cases WHERE status = 'open'");
    for (const row of openCases) {
      const caseId = String(row.id);
      const createdAtMs = Number(row.created_at);
      const sla = classifyOpenCaseSla(createdAtMs, nowMs, policy);
      if (sla === "overdue_180d") {
        const ageDays = Math.floor((nowMs - createdAtMs) / GOVERNANCE_DAY_MS);
        await insertIfAbsent({
          caseId,
          holdId: null,
          appealId: null,
          kind: "case_180d_overdue",
          severity: "critical",
          dedupeKey: `case_180d_overdue:${caseId}`,
          summary: `Open moderation case ${caseId} has aged ${ageDays} days (>= ${policy.caseEscalationDays}d mandatory escalation threshold).`,
        });
      } else if (sla === "warning") {
        const ageDays = Math.floor((nowMs - createdAtMs) / GOVERNANCE_DAY_MS);
        await insertIfAbsent({
          caseId,
          holdId: null,
          appealId: null,
          kind: "case_sla_warning",
          severity: "warning",
          dedupeKey: `case_sla_warning:${caseId}`,
          summary: `Open moderation case ${caseId} has aged ${ageDays} days (>= ${policy.caseSlaWarningDays}d SLA warning threshold).`,
        });
      }
    }

    const pendingAppeals = await query(
      `SELECT a.id AS appeal_id, a.case_id, a.subject_id, d.reviewer_id
       FROM moderation_appeals a
       JOIN moderation_decisions d ON d.id = a.decision_id
       WHERE a.status = 'pending'`,
    );
    for (const row of pendingAppeals) {
      const caseId = String(row.case_id);
      const appealId = String(row.appeal_id);
      const reporters = await query(
        "SELECT DISTINCT reporter_id FROM moderation_reports WHERE case_id = $1",
        [caseId],
      );
      const eligible = hasEligibleIndependentReviewer({
        administrators,
        originalReviewerId: String(row.reviewer_id),
        subjectId: row.subject_id == null ? null : String(row.subject_id),
        reporterIds: reporters.map((r) => String(r.reporter_id)),
      });
      if (!eligible) {
        await insertIfAbsent({
          caseId,
          holdId: null,
          appealId,
          kind: "appeal_no_independent_reviewer",
          severity: "critical",
          dedupeKey: `appeal_no_independent_reviewer:${appealId}`,
          summary: `Pending appeal ${appealId} on case ${caseId} has no eligible independent administrator in ADMIN_USER_IDS.`,
        });
      }
    }

    const activeHolds = await listGovernanceHolds({
      activeOnly: true,
      nowMs,
      defaultIntervalDays: policy.holdReassessmentIntervalDays,
      limit: 500,
      offset: 0,
    });
    for (const hold of activeHolds) {
      if (hold.overdueForReassessment) {
        await insertIfAbsent({
          caseId: hold.caseId,
          holdId: hold.holdId,
          appealId: null,
          kind: "hold_reassessment_due",
          severity: "warning",
          dedupeKey: `hold_reassessment_due:${hold.holdId}`,
          summary: `Active visibility hold ${hold.holdId} on ${hold.targetType} reached its reassessment date (${hold.nextReviewAt.slice(0, 10)}).`,
        });
      }
    }

    const totalOpenRows = await query(
      "SELECT COUNT(*) AS count FROM governance_escalations WHERE status IN ('open', 'acknowledged')",
    );
    return {
      createdCount: createdIds.length,
      totalOpen: Number(totalOpenRows[0]?.count ?? 0),
      createdIds,
    };
  };

  const updateEscalationStatus: GovernanceStore["updateEscalationStatus"] = async ({
    escalationId,
    actorId,
    status,
    note,
    nowMs,
  }) => {
    let savedRow: Record<string, unknown> | undefined;
    await pg.begin(async (tx) => {
      const existingRows = await tx.unsafe(
        "SELECT * FROM governance_escalations WHERE id = $1 FOR UPDATE",
        [escalationId],
      );
      const existing = existingRows[0];
      if (!existing) throw new ModerationNotFoundError("The governance escalation was not found.");
      if (String(existing.status) === "resolved") {
        throw new ModerationConflictError("The governance escalation is already resolved.");
      }
      if (status === "acknowledged") {
        const updated = await tx.unsafe(
          `UPDATE governance_escalations
           SET status = 'acknowledged', acknowledged_by = $1, acknowledged_at = $2, updated_at = $2
           WHERE id = $3 AND status != 'resolved'
           RETURNING *`,
          [actorId, nowMs, escalationId],
        );
        if (updated.length === 0) {
          throw new ModerationConflictError("The governance escalation is already resolved.");
        }
        savedRow = updated[0];
      } else {
        const updated = await tx.unsafe(
          `UPDATE governance_escalations
           SET status = 'resolved', resolved_by = $1, resolved_at = $2, resolution_note = $3, updated_at = $2
           WHERE id = $4 AND status != 'resolved'
           RETURNING *`,
          [actorId, nowMs, note, escalationId],
        );
        if (updated.length === 0) {
          throw new ModerationConflictError("The governance escalation is already resolved.");
        }
        savedRow = updated[0];
      }
      await tx.unsafe(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES ($1, $2, $3, $4, $5)",
        [
          randomUUID(),
          actorId,
          `escalation.${status}`,
          existing.case_id == null ? null : String(existing.case_id),
          nowMs,
        ],
      );
    });
    return mapEscalationRow(savedRow!);
  };

  const listGlobalAuditEntries: GovernanceStore["listGlobalAuditEntries"] = async ({
    actorId,
    action,
    caseId,
    limit,
    offset,
  }) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (actorId) {
      params.push(actorId);
      clauses.push(`actor_id = $${params.length}`);
    }
    if (action) {
      params.push(action);
      clauses.push(`action = $${params.length}`);
    }
    if (caseId) {
      params.push(caseId);
      clauses.push(`case_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    params.push(limit, offset);
    const rows = await query(
      `SELECT id, actor_id, action, case_id, created_at
       FROM moderation_audit
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows.map((row) => ({
      id: String(row.id),
      actorId: String(row.actor_id),
      action: String(row.action),
      caseId: row.case_id == null ? null : String(row.case_id),
      createdAt: msToIso(row.created_at),
    }));
  };

  const saveGovernancePolicyVersion: GovernanceStore["saveGovernancePolicyVersion"] = async (
    input,
  ) => {
    let savedRow: Record<string, unknown> | undefined;
    await pg.begin(async (tx) => {
      await tx.unsafe("LOCK TABLE governance_policies IN EXCLUSIVE MODE");
      const current = await tx.unsafe("SELECT MAX(version) AS max_ver FROM governance_policies");
      const nextVersion = Number(current[0]?.max_ver ?? 0) + 1;
      const id = randomUUID();
      const inserted = await tx.unsafe(
        `INSERT INTO governance_policies (
           id, version, hold_reassessment_interval_days, case_sla_warning_days, case_escalation_days,
           appeal_window_days, evidence_retention_days, audit_retention_days,
           rubric_summary, bright_lines_json, updated_by, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [
          id,
          nextVersion,
          input.holdReassessmentIntervalDays,
          input.caseSlaWarningDays,
          input.caseEscalationDays,
          input.appealWindowDays,
          input.evidenceRetentionDays,
          input.auditRetentionDays,
          input.rubricSummary,
          JSON.stringify(input.brightLines),
          input.actorId,
          input.nowMs,
        ],
      );
      await tx.unsafe(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES ($1, $2, $3, NULL, $4)",
        [randomUUID(), input.actorId, `governance.policy.v${nextVersion}`, input.nowMs],
      );
      savedRow = inserted[0];
    });
    return mapPolicyRow(savedRow!);
  };

  const computeTransparencyMetrics: GovernanceStore["computeTransparencyMetrics"] = async ({
    periodStartMs,
    periodEndMs,
  }) => {
    const timeFilter = (col: string): { clause: string; params: unknown[] } => {
      const parts: string[] = [];
      const params: unknown[] = [];
      if (periodStartMs !== null) {
        params.push(periodStartMs);
        parts.push(`${col} >= $${params.length}`);
      }
      if (periodEndMs !== null) {
        params.push(periodEndMs);
        parts.push(`${col} <= $${params.length}`);
      }
      return {
        clause: parts.length > 0 ? `WHERE ${parts.join(" AND ")}` : "",
        params,
      };
    };

    const rFilter = timeFilter("created_at");
    const reportsByTargetType: Record<string, number> = {};
    for (const row of await query(
      `SELECT target_type, COUNT(*) AS cnt FROM moderation_reports ${rFilter.clause} GROUP BY target_type`,
      rFilter.params,
    )) {
      reportsByTargetType[String(row.target_type)] = Number(row.cnt);
    }
    const reportsByReason: Record<string, number> = {};
    let totalReports = 0;
    for (const row of await query(
      `SELECT reason, COUNT(*) AS cnt FROM moderation_reports ${rFilter.clause} GROUP BY reason`,
      rFilter.params,
    )) {
      const cnt = Number(row.cnt);
      reportsByReason[String(row.reason)] = cnt;
      totalReports += cnt;
    }

    const cFilter = timeFilter("created_at");
    const caseCounts: Record<string, number> = { open: 0, decided: 0, appealed: 0, closed: 0 };
    let totalCases = 0;
    for (const row of await query(
      `SELECT status, COUNT(*) AS cnt FROM moderation_cases ${cFilter.clause} GROUP BY status`,
      cFilter.params,
    )) {
      const cnt = Number(row.cnt);
      caseCounts[String(row.status)] = cnt;
      totalCases += cnt;
    }

    const dFilter = timeFilter("d.created_at");
    let decisionsNoAction = 0;
    let decisionsVisibilityHold = 0;
    const decisionsByCategory: Record<string, number> = {};
    const decisionDurationsMs: number[] = [];
    for (const row of await query(
      `SELECT d.action, d.reason_category, d.created_at AS decided_at, c.created_at AS case_created_at
       FROM moderation_decisions d
       JOIN moderation_cases c ON c.id = d.case_id
       ${dFilter.clause}`,
      dFilter.params,
    )) {
      if (String(row.action) === "visibility_hold") decisionsVisibilityHold += 1;
      else decisionsNoAction += 1;
      const cat = String(row.reason_category);
      decisionsByCategory[cat] = (decisionsByCategory[cat] ?? 0) + 1;
      decisionDurationsMs.push(Math.max(0, Number(row.decided_at) - Number(row.case_created_at)));
    }
    const decisionsTotal = decisionsNoAction + decisionsVisibilityHold;

    const hFilter = timeFilter("created_at");
    let activeHolds = 0;
    let releasedHolds = 0;
    for (const row of await query(
      `SELECT active, COUNT(*) AS cnt FROM moderation_holds ${hFilter.clause} GROUP BY active`,
      hFilter.params,
    )) {
      if (Number(row.active) === 1) activeHolds = Number(row.cnt);
      else releasedHolds = Number(row.cnt);
    }

    const hrFilter = timeFilter("created_at");
    let holdReassessmentsRenewed = 0;
    let holdReassessmentsReleased = 0;
    for (const row of await query(
      `SELECT outcome, COUNT(*) AS cnt FROM governance_hold_reassessments ${hrFilter.clause} GROUP BY outcome`,
      hrFilter.params,
    )) {
      if (String(row.outcome) === "released") holdReassessmentsReleased = Number(row.cnt);
      else holdReassessmentsRenewed = Number(row.cnt);
    }

    const aFilter = timeFilter("created_at");
    let appealsPending = 0;
    let appealsUpheld = 0;
    let appealsReversed = 0;
    for (const row of await query(
      `SELECT status, COUNT(*) AS cnt FROM moderation_appeals ${aFilter.clause} GROUP BY status`,
      aFilter.params,
    )) {
      const s = String(row.status);
      if (s === "pending") appealsPending = Number(row.cnt);
      else if (s === "upheld") appealsUpheld = Number(row.cnt);
      else if (s === "reversed") appealsReversed = Number(row.cnt);
    }
    const appealsTotal = appealsPending + appealsUpheld + appealsReversed;
    const resolvedAppeals = appealsUpheld + appealsReversed;

    const eParts = ["status IN ('open', 'acknowledged')"];
    const eParams: unknown[] = [];
    if (periodStartMs !== null) {
      eParams.push(periodStartMs);
      eParts.push(`created_at >= $${eParams.length}`);
    }
    if (periodEndMs !== null) {
      eParams.push(periodEndMs);
      eParts.push(`created_at <= $${eParams.length}`);
    }
    const escRows = await query(
      `SELECT COUNT(*) AS open_cnt,
              COALESCE(SUM(CASE WHEN severity = 'critical' THEN 1 ELSE 0 END), 0) AS critical_cnt
       FROM governance_escalations
       WHERE ${eParts.join(" AND ")}`,
      eParams,
    );

    return {
      totalReports,
      totalCases,
      openCases: caseCounts.open ?? 0,
      decidedCases: caseCounts.decided ?? 0,
      appealedCases: caseCounts.appealed ?? 0,
      closedCases: caseCounts.closed ?? 0,
      decisionsTotal,
      decisionsNoAction,
      decisionsVisibilityHold,
      holdRatePercent: computeRatePercent(decisionsVisibilityHold, decisionsTotal),
      activeHolds,
      releasedHolds,
      holdReassessmentsTotal: holdReassessmentsRenewed + holdReassessmentsReleased,
      holdReassessmentsRenewed,
      holdReassessmentsReleased,
      appealsTotal,
      appealsPending,
      appealsUpheld,
      appealsReversed,
      appealReversalRatePercent: computeRatePercent(appealsReversed, resolvedAppeals),
      medianDecisionHours: computeMedianHours(decisionDurationsMs),
      openEscalations: Number(escRows[0]?.open_cnt ?? 0),
      criticalEscalations: Number(escRows[0]?.critical_cnt ?? 0),
      reportsByTargetType,
      reportsByReason,
      decisionsByCategory,
    };
  };

  const listTransparencySnapshots: GovernanceStore["listTransparencySnapshots"] = async (limit) => {
    const rows = await query(
      "SELECT * FROM governance_transparency_snapshots ORDER BY period_end DESC, created_at DESC LIMIT $1",
      [limit],
    );
    return rows.map(mapSnapshotRow);
  };

  const publishTransparencySnapshot: GovernanceStore["publishTransparencySnapshot"] = async (
    input,
  ) => {
    let savedRow: Record<string, unknown> | undefined;
    await pg.begin(async (tx) => {
      const id = randomUUID();
      const inserted = await tx.unsafe(
        `INSERT INTO governance_transparency_snapshots (
           id, period_label, period_start, period_end, metrics_json, published_by, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (period_label) DO NOTHING
         RETURNING *`,
        [
          id,
          input.periodLabel,
          input.periodStartMs,
          input.periodEndMs,
          JSON.stringify(input.metrics),
          input.publishedBy,
          input.nowMs,
        ],
      );
      if (inserted.length === 0) {
        throw new ModerationConflictError(`Transparency snapshot '${input.periodLabel}' already exists.`);
      }
      await tx.unsafe(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES ($1, $2, $3, NULL, $4)",
        [randomUUID(), input.publishedBy, "governance.transparency.publish", input.nowMs],
      );
      savedRow = inserted[0];
    });
    return mapSnapshotRow(savedRow!);
  };

  const getGovernanceOverview: GovernanceStore["getGovernanceOverview"] = async ({ nowMs }) => {
    const policy = await getActiveGovernancePolicy();
    const liveMetrics = await computeTransparencyMetrics({ periodStartMs: null, periodEndMs: null });
    const openCaseRows = await query(
      "SELECT created_at FROM moderation_cases WHERE status = 'open'",
    );
    const slaAgingBuckets = computeSlaAgingBuckets(
      openCaseRows.map((r) => Number(r.created_at)),
      nowMs,
    );
    const recentHolds = await listGovernanceHolds({
      activeOnly: false,
      nowMs,
      defaultIntervalDays: policy.holdReassessmentIntervalDays,
      limit: 50,
      offset: 0,
    });
    const activeHoldsDueForReassessment = recentHolds.filter(
      (h) => h.overdueForReassessment,
    ).length;
    const openEscalations = await listEscalations({ status: null, limit: 50, offset: 0 });
    const recentAudit = await listGlobalAuditEntries({
      actorId: null,
      action: null,
      caseId: null,
      limit: 50,
      offset: 0,
    });
    const snapshots = await listTransparencySnapshots(12);
    return {
      policy,
      liveMetrics,
      slaAgingBuckets,
      activeHoldsDueForReassessment,
      openEscalations,
      recentHolds,
      recentAudit,
      snapshots,
    };
  };

  return {
    listMyModerationDecisions,
    listMyModerationReports,
    listGovernanceHolds,
    getHoldContext,
    reassessModerationHold,
    listEscalations,
    runEscalationSweep,
    updateEscalationStatus,
    listGlobalAuditEntries,
    getActiveGovernancePolicy,
    saveGovernancePolicyVersion,
    computeTransparencyMetrics,
    listTransparencySnapshots,
    publishTransparencySnapshot,
    getGovernanceOverview,
  };
}
