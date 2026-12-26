/**
 * Shared Platform Governance Closed-Loop UI Types (Round 12 / ADR 0026).
 *
 * Mirrors the exact REST response payloads from `/api/v1/me/moderation-decisions`,
 * `/api/v1/me/reports`, `/api/v1/governance/transparency`, and `/api/v1/admin/governance/*`.
 */

export type GovernanceLocale = "zh-CN" | "en";

export type GovernanceHoldReassessmentOutcome = "renewed" | "released";
export type GovernanceEscalationKind =
  | "case_sla_warning"
  | "case_180d_overdue"
  | "appeal_no_independent_reviewer"
  | "hold_reassessment_due";
export type GovernanceEscalationSeverity = "warning" | "critical";
export type GovernanceEscalationStatus = "open" | "acknowledged" | "resolved";

export interface GovernanceBrightLineRule {
  readonly code: string;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly guidanceZh: string;
  readonly guidanceEn: string;
  readonly defaultAction: "no_action" | "visibility_hold";
}

export interface GovernancePolicyConfig {
  readonly version: number;
  readonly holdReassessmentIntervalDays: number;
  readonly caseSlaWarningDays: number;
  readonly caseEscalationDays: number;
  readonly appealWindowDays: number;
  readonly evidenceRetentionDays: number;
  readonly auditRetentionDays: number;
  readonly rubricSummary: string;
  readonly brightLines: readonly GovernanceBrightLineRule[];
  readonly updatedBy?: string;
  readonly createdAt: string;
}

export interface GovernanceTransparencyMetrics {
  readonly totalReports: number;
  readonly totalCases: number;
  readonly openCases: number;
  readonly decidedCases: number;
  readonly appealedCases: number;
  readonly closedCases: number;
  readonly decisionsTotal: number;
  readonly decisionsNoAction: number;
  readonly decisionsVisibilityHold: number;
  readonly holdRatePercent: number;
  readonly activeHolds: number;
  readonly releasedHolds: number;
  readonly holdReassessmentsTotal: number;
  readonly holdReassessmentsRenewed: number;
  readonly holdReassessmentsReleased: number;
  readonly appealsTotal: number;
  readonly appealsPending: number;
  readonly appealsUpheld: number;
  readonly appealsReversed: number;
  readonly appealReversalRatePercent: number;
  readonly medianDecisionHours: number | null;
  readonly openEscalations: number;
  readonly criticalEscalations: number;
  readonly reportsByTargetType: Readonly<Record<string, number>>;
  readonly reportsByReason: Readonly<Record<string, number>>;
  readonly decisionsByCategory: Readonly<Record<string, number>>;
}

export interface GovernanceSlaAgingBuckets {
  readonly under7Days: number;
  readonly days7To14: number;
  readonly days14To180: number;
  readonly over180Days: number;
}

export interface GovernanceTransparencySnapshot {
  readonly id: string;
  readonly periodLabel: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly metrics: GovernanceTransparencyMetrics;
  readonly publishedBy?: string;
  readonly createdAt: string;
}

export interface PublicTransparencyReport {
  readonly moderationEnabled: boolean;
  readonly policy: GovernancePolicyConfig;
  readonly liveMetrics: GovernanceTransparencyMetrics;
  readonly snapshots: readonly GovernanceTransparencySnapshot[];
  readonly generatedAt: string;
}

export interface GovernanceHoldRecord {
  readonly holdId: string;
  readonly caseId: string;
  readonly targetType: string;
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

export interface GlobalModerationAuditRecord {
  readonly id: string;
  readonly actorId: string;
  readonly action: string;
  readonly caseId: string | null;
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
  readonly snapshots: readonly GovernanceTransparencySnapshot[];
}

export interface SubjectModerationDecisionItem {
  readonly decisionId: string;
  readonly caseId: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly action: string;
  readonly reasonCategory: string;
  readonly createdAt: string;
  readonly noticeSentAt: string | null;
  readonly appealDeadline: string | null;
  readonly appealId: string | null;
  readonly appealStatus: string | null;
  readonly holdId: string | null;
  readonly holdActive: boolean;
}

export interface ReporterModerationReportItem {
  readonly reportId: string;
  readonly caseId: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly reason: string;
  readonly caseStatus: string;
  readonly createdAt: string;
}

export function createGovernanceIdempotencyKey(prefix: string): string {
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${randomPart}`;
}
