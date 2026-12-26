/**
 * Platform Governance Closed-Loop Domain Policy (Round 12 / ADR 0026 P3, P9, T06).
 *
 * Pure domain types, defaults, validation, SLA evaluation, and zero-PII
 * transparency calculations. Never imports I/O or persistence adapters.
 */

export const GOVERNANCE_DAY_MS = 24 * 60 * 60 * 1000;
export const GOVERNANCE_HOUR_MS = 60 * 60 * 1000;

export const GOVERNANCE_HOLD_REASSESSMENT_OUTCOMES = ["renewed", "released"] as const;
export type GovernanceHoldReassessmentOutcome = (typeof GOVERNANCE_HOLD_REASSESSMENT_OUTCOMES)[number];

export const GOVERNANCE_ESCALATION_KINDS = [
  "case_sla_warning",
  "case_180d_overdue",
  "appeal_no_independent_reviewer",
  "hold_reassessment_due",
] as const;
export type GovernanceEscalationKind = (typeof GOVERNANCE_ESCALATION_KINDS)[number];

export const GOVERNANCE_ESCALATION_SEVERITIES = ["warning", "critical"] as const;
export type GovernanceEscalationSeverity = (typeof GOVERNANCE_ESCALATION_SEVERITIES)[number];

export const GOVERNANCE_ESCALATION_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type GovernanceEscalationStatus = (typeof GOVERNANCE_ESCALATION_STATUSES)[number];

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
  readonly updatedBy: string;
  readonly createdAt: string;
}

export const DEFAULT_GOVERNANCE_BRIGHT_LINES: readonly GovernanceBrightLineRule[] = Object.freeze([
  {
    code: "copyright_or_privacy",
    titleZh: "抄袭与著作权侵害（最高优先级）",
    titleEn: "Plagiarism & copyright infringement (top priority)",
    guidanceZh: "核验时间线与实质性抄袭段落；确属未经授权搬运或窃取署名时施加可见性限制，仅题材相似或合理引用作无处置。",
    guidanceEn: "Verify chronology and substantial copying; apply visibility_hold for unauthorized copying or stolen authorship, no_action for allusion or fair quotation.",
    defaultAction: "visibility_hold",
  },
  {
    code: "personal_data",
    titleZh: "非自愿隐私曝光与人肉搜索",
    titleEn: "Non-consensual doxxing & private personal data",
    guidanceZh: "未经同意公开真实住址、证件、联系方式等敏感个人数据时立即限制可见性。",
    guidanceEn: "Apply visibility_hold when private personal data (addresses, IDs, private contacts) is exposed without consent.",
    defaultAction: "visibility_hold",
  },
  {
    code: "harassment",
    titleZh: "针对性人身骚扰与冒充",
    titleEn: "Targeted personal harassment & impersonation",
    guidanceZh: "区分严厉文学批评与针对个人的持续骚扰或冒充；后者施加可见性限制。",
    guidanceEn: "Distinguish sharp literary criticism from targeted harassment or impersonation; apply visibility_hold to the latter.",
    defaultAction: "visibility_hold",
  },
  {
    code: "violence",
    titleZh: "现实暴力威胁与紧急自伤风险",
    titleEn: "Credible real-world violence & imminent self-harm risk",
    guidanceZh: "虚构文学中的阴暗或越界描写受保护；仅针对现实世界的可信暴力威胁或紧急自伤风险采取可见性限制。",
    guidanceEn: "Dark or transgressive fiction is protected; apply visibility_hold only for credible real-world violence threats or imminent self-harm risk.",
    defaultAction: "visibility_hold",
  },
  {
    code: "spam",
    titleZh: "垃圾灌水与恶意诈骗",
    titleEn: "Spam, scams & automated flooding",
    guidanceZh: "批量商业引流、钓鱼链接或自动化灌水施加可见性限制。",
    guidanceEn: "Apply visibility_hold for bulk commercial spam, phishing links, or automated flooding.",
    defaultAction: "visibility_hold",
  },
]);

export const DEFAULT_GOVERNANCE_POLICY: GovernancePolicyConfig = Object.freeze({
  version: 1,
  holdReassessmentIntervalDays: 90,
  caseSlaWarningDays: 14,
  caseEscalationDays: 180,
  appealWindowDays: 30,
  evidenceRetentionDays: 90,
  auditRetentionDays: 365,
  rubricSummary:
    "无浪潮是严肃文学平台：虚构创作、讽刺与尖锐文学批评受保护；仅对可核验的抄袭侵权、隐私曝光、针对性骚扰、现实暴力威胁与垃圾诈骗施加可逆的可见性限制，且所有限制均须定期复评、不设无限期黑洞。",
  brightLines: DEFAULT_GOVERNANCE_BRIGHT_LINES,
  updatedBy: "system-default",
  createdAt: new Date(0).toISOString(),
});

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

export interface ValidatedHoldReassessmentInput {
  readonly outcome: GovernanceHoldReassessmentOutcome;
  readonly rationale: string;
  readonly nextReviewDays: number | null;
}

export interface ValidatedGovernancePolicyInput {
  readonly holdReassessmentIntervalDays: number;
  readonly caseSlaWarningDays: number;
  readonly caseEscalationDays: number;
  readonly appealWindowDays: number;
  readonly evidenceRetentionDays: number;
  readonly auditRetentionDays: number;
  readonly rubricSummary: string;
  readonly brightLines: readonly GovernanceBrightLineRule[];
}

export interface ValidatedTransparencySnapshotInput {
  readonly periodLabel: string;
  readonly periodStartMs: number;
  readonly periodEndMs: number;
}

export function isGovernanceHoldReassessmentOutcome(
  value: unknown,
): value is GovernanceHoldReassessmentOutcome {
  return (
    typeof value === "string" &&
    (GOVERNANCE_HOLD_REASSESSMENT_OUTCOMES as readonly string[]).includes(value)
  );
}

export function isGovernanceEscalationStatus(
  value: unknown,
): value is GovernanceEscalationStatus {
  return (
    typeof value === "string" &&
    (GOVERNANCE_ESCALATION_STATUSES as readonly string[]).includes(value)
  );
}

export function isGovernanceEscalationKind(
  value: unknown,
): value is GovernanceEscalationKind {
  return (
    typeof value === "string" &&
    (GOVERNANCE_ESCALATION_KINDS as readonly string[]).includes(value)
  );
}

export function validateHoldReassessmentInput(input: {
  outcome: unknown;
  rationale: unknown;
  nextReviewDays?: unknown;
  defaultIntervalDays: number;
}): { ok: true; value: ValidatedHoldReassessmentInput } | { ok: false; message: string } {
  if (!isGovernanceHoldReassessmentOutcome(input.outcome)) {
    return { ok: false, message: "Hold reassessment outcome must be 'renewed' or 'released'." };
  }
  const rationale = typeof input.rationale === "string" ? input.rationale.trim() : "";
  if (rationale.length < 4 || rationale.length > 2000) {
    return {
      ok: false,
      message: "Hold reassessment rationale must be between 4 and 2000 characters.",
    };
  }
  if (input.outcome === "released") {
    return {
      ok: true,
      value: { outcome: "released", rationale, nextReviewDays: null },
    };
  }
  const rawDays =
    input.nextReviewDays === undefined || input.nextReviewDays === null
      ? input.defaultIntervalDays
      : Number(input.nextReviewDays);
  if (!Number.isInteger(rawDays) || rawDays < 7 || rawDays > 180) {
    return {
      ok: false,
      message: "nextReviewDays must be an integer between 7 and 180 when renewing a hold.",
    };
  }
  return {
    ok: true,
    value: { outcome: "renewed", rationale, nextReviewDays: rawDays },
  };
}

export function computeNextReviewAtMs(nowMs: number, nextReviewDays: number): number {
  return nowMs + nextReviewDays * GOVERNANCE_DAY_MS;
}

export function validateEscalationStatusInput(input: {
  status: unknown;
  note?: unknown;
}): { ok: true; value: { status: "acknowledged" | "resolved"; note: string | null } } | { ok: false; message: string } {
  if (input.status !== "acknowledged" && input.status !== "resolved") {
    return { ok: false, message: "Escalation status update must be 'acknowledged' or 'resolved'." };
  }
  const note =
    typeof input.note === "string" && input.note.trim().length > 0 ? input.note.trim() : null;
  if (note && note.length > 2000) {
    return { ok: false, message: "Resolution note must be at most 2000 characters." };
  }
  if (input.status === "resolved" && (!note || note.length < 3)) {
    return { ok: false, message: "Resolving an escalation requires a resolution note (min 3 chars)." };
  }
  return { ok: true, value: { status: input.status, note } };
}

export function validateGovernancePolicyInput(
  raw: Record<string, unknown>,
  fallback: GovernancePolicyConfig = DEFAULT_GOVERNANCE_POLICY,
): { ok: true; value: ValidatedGovernancePolicyInput } | { ok: false; message: string } {
  const holdReassessmentIntervalDays = Number(
    raw.holdReassessmentIntervalDays ?? fallback.holdReassessmentIntervalDays,
  );
  const caseSlaWarningDays = Number(raw.caseSlaWarningDays ?? fallback.caseSlaWarningDays);
  const caseEscalationDays = Number(raw.caseEscalationDays ?? fallback.caseEscalationDays);
  const appealWindowDays = Number(raw.appealWindowDays ?? fallback.appealWindowDays);
  const evidenceRetentionDays = Number(
    raw.evidenceRetentionDays ?? fallback.evidenceRetentionDays,
  );
  const auditRetentionDays = Number(raw.auditRetentionDays ?? fallback.auditRetentionDays);

  if (
    !Number.isInteger(holdReassessmentIntervalDays) ||
    holdReassessmentIntervalDays < 7 ||
    holdReassessmentIntervalDays > 180
  ) {
    return { ok: false, message: "holdReassessmentIntervalDays must be an integer in [7, 180]." };
  }
  if (!Number.isInteger(caseSlaWarningDays) || caseSlaWarningDays < 1 || caseSlaWarningDays > 90) {
    return { ok: false, message: "caseSlaWarningDays must be an integer in [1, 90]." };
  }
  if (
    !Number.isInteger(caseEscalationDays) ||
    caseEscalationDays < 14 ||
    caseEscalationDays > 365 ||
    caseEscalationDays <= caseSlaWarningDays
  ) {
    return {
      ok: false,
      message: "caseEscalationDays must be an integer in [14, 365] and greater than caseSlaWarningDays.",
    };
  }
  if (!Number.isInteger(appealWindowDays) || appealWindowDays < 7 || appealWindowDays > 90) {
    return { ok: false, message: "appealWindowDays must be an integer in [7, 90]." };
  }
  if (
    !Number.isInteger(evidenceRetentionDays) ||
    evidenceRetentionDays < 30 ||
    evidenceRetentionDays > 365
  ) {
    return { ok: false, message: "evidenceRetentionDays must be an integer in [30, 365]." };
  }
  if (
    !Number.isInteger(auditRetentionDays) ||
    auditRetentionDays < 90 ||
    auditRetentionDays > 1825 ||
    auditRetentionDays < evidenceRetentionDays
  ) {
    return {
      ok: false,
      message: "auditRetentionDays must be an integer in [90, 1825] and >= evidenceRetentionDays.",
    };
  }

  const rubricSummary =
    typeof raw.rubricSummary === "string"
      ? raw.rubricSummary.trim()
      : fallback.rubricSummary;
  if (rubricSummary.length < 10 || rubricSummary.length > 4000) {
    return { ok: false, message: "rubricSummary must be between 10 and 4000 characters." };
  }

  let brightLines: GovernanceBrightLineRule[] = [...fallback.brightLines];
  if (raw.brightLines !== undefined) {
    if (!Array.isArray(raw.brightLines) || raw.brightLines.length === 0 || raw.brightLines.length > 20) {
      return { ok: false, message: "brightLines must be a non-empty array of at most 20 rules." };
    }
    const validated: GovernanceBrightLineRule[] = [];
    for (const item of raw.brightLines) {
      if (typeof item !== "object" || item === null) {
        return { ok: false, message: "Each bright line rule must be an object." };
      }
      const record = item as Record<string, unknown>;
      const code = typeof record.code === "string" ? record.code.trim() : "";
      const titleZh = typeof record.titleZh === "string" ? record.titleZh.trim() : "";
      const titleEn = typeof record.titleEn === "string" ? record.titleEn.trim() : "";
      const guidanceZh = typeof record.guidanceZh === "string" ? record.guidanceZh.trim() : "";
      const guidanceEn = typeof record.guidanceEn === "string" ? record.guidanceEn.trim() : "";
      const defaultAction = record.defaultAction;
      if (
        code.length < 2 ||
        code.length > 64 ||
        titleZh.length < 2 ||
        titleEn.length < 2 ||
        guidanceZh.length < 4 ||
        guidanceEn.length < 4 ||
        (defaultAction !== "no_action" && defaultAction !== "visibility_hold")
      ) {
        return { ok: false, message: "Invalid brightLine rule entry." };
      }
      validated.push({ code, titleZh, titleEn, guidanceZh, guidanceEn, defaultAction });
    }
    brightLines = validated;
  }

  return {
    ok: true,
    value: {
      holdReassessmentIntervalDays,
      caseSlaWarningDays,
      caseEscalationDays,
      appealWindowDays,
      evidenceRetentionDays,
      auditRetentionDays,
      rubricSummary,
      brightLines,
    },
  };
}

export function validateTransparencySnapshotInput(input: {
  periodLabel: unknown;
  periodStart: unknown;
  periodEnd: unknown;
}): { ok: true; value: ValidatedTransparencySnapshotInput } | { ok: false; message: string } {
  const periodLabel = typeof input.periodLabel === "string" ? input.periodLabel.trim() : "";
  if (periodLabel.length < 2 || periodLabel.length > 64 || !/^[A-Za-z0-9._\-\s/]+$/.test(periodLabel)) {
    return {
      ok: false,
      message: "periodLabel must be 2-64 ASCII characters (e.g. 2026-Q4).",
    };
  }
  const startMs =
    typeof input.periodStart === "number"
      ? input.periodStart
      : typeof input.periodStart === "string"
        ? Date.parse(input.periodStart)
        : Number.NaN;
  const endMs =
    typeof input.periodEnd === "number"
      ? input.periodEnd
      : typeof input.periodEnd === "string"
        ? Date.parse(input.periodEnd)
        : Number.NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return { ok: false, message: "periodStart and periodEnd must be valid timestamps with periodEnd >= periodStart." };
  }
  return {
    ok: true,
    value: {
      periodLabel,
      periodStartMs: Math.trunc(startMs),
      periodEndMs: Math.trunc(endMs),
    },
  };
}

export function computeRatePercent(numerator: number, denominator: number): number {
  if (denominator <= 0 || numerator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

export function computeMedianHours(durationsMs: readonly number[]): number | null {
  const valid = durationsMs.filter((ms) => Number.isFinite(ms) && ms >= 0).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  const medianMs =
    valid.length % 2 === 1 ? valid[mid]! : (valid[mid - 1]! + valid[mid]!) / 2;
  return Math.round((medianMs / GOVERNANCE_HOUR_MS) * 10) / 10;
}

export function hasEligibleIndependentReviewer(input: {
  administrators: ReadonlySet<string>;
  originalReviewerId: string;
  subjectId: string | null;
  reporterIds: readonly string[];
}): boolean {
  const excluded = new Set<string>(input.reporterIds);
  excluded.add(input.originalReviewerId);
  if (input.subjectId) excluded.add(input.subjectId);
  for (const adminId of input.administrators) {
    if (!excluded.has(adminId)) return true;
  }
  return false;
}

export function classifyOpenCaseSla(
  createdAtMs: number,
  nowMs: number,
  policy: Pick<GovernancePolicyConfig, "caseSlaWarningDays" | "caseEscalationDays">,
): "ok" | "warning" | "overdue_180d" {
  const ageDays = (nowMs - createdAtMs) / GOVERNANCE_DAY_MS;
  if (ageDays >= policy.caseEscalationDays) return "overdue_180d";
  if (ageDays >= policy.caseSlaWarningDays) return "warning";
  return "ok";
}

export function computeSlaAgingBuckets(
  openCaseCreatedAtMs: readonly number[],
  nowMs: number,
): GovernanceSlaAgingBuckets {
  let under7Days = 0;
  let days7To14 = 0;
  let days14To180 = 0;
  let over180Days = 0;
  for (const createdAtMs of openCaseCreatedAtMs) {
    const ageDays = Math.max(0, (nowMs - createdAtMs) / GOVERNANCE_DAY_MS);
    if (ageDays >= 180) over180Days += 1;
    else if (ageDays >= 14) days14To180 += 1;
    else if (ageDays >= 7) days7To14 += 1;
    else under7Days += 1;
  }
  return { under7Days, days7To14, days14To180, over180Days };
}
