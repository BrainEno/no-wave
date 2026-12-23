/**
 * Moderation queue prioritization, SLA tracking, and conflict-safe reviewer
 * assignment policy (#415 / ADR 0026).
 *
 * Pure domain logic (no DB I/O, no `process.env` reads) that ranks open
 * moderation cases and appeals by severity, distinct reporter diversity
 * (mitigating single-account brigading), and SLA age while strictly excluding
 * conflicted reviewers (reporter, subject, or prior decider on appeals).
 */

export type QueueReasonCategory =
  | "self_harm"
  | "harassment"
  | "impersonation"
  | "copyright"
  | "spam"
  | "other";

export type ModerationQueueItem = Readonly<{
  caseId: string;
  kind: "initial_review" | "appeal_review";
  reasonCategory: QueueReasonCategory;
  subjectUserId: string;
  reporterIds: readonly string[];
  priorDeciderId: string | null;
  createdAtMs: number;
}>;

export type SlaTier = "critical" | "high" | "standard";

export type PrioritizedQueueItem = Readonly<{
  caseId: string;
  kind: "initial_review" | "appeal_review";
  slaTier: SlaTier;
  priorityScore: number;
  distinctReporterCount: number;
  ageHours: number;
  slaBreached: boolean;
  eligibleReviewerIds: readonly string[];
  deadlocked: boolean;
}>;

export type QueueHealthSummary = Readonly<{
  totalItems: number;
  slaBreachedCount: number;
  deadlockedCount: number;
  criticalCount: number;
  orderedItems: readonly PrioritizedQueueItem[];
}>;

const CATEGORY_BASE_WEIGHT: Readonly<Record<QueueReasonCategory, number>> =
  Object.freeze({
    self_harm: 100,
    harassment: 70,
    impersonation: 55,
    copyright: 45,
    spam: 30,
    other: 20,
  });

const SLA_TARGET_HOURS: Readonly<Record<SlaTier, number>> = Object.freeze({
  critical: 4,
  high: 24,
  standard: 72,
});

export function classifySlaTier(
  reasonCategory: QueueReasonCategory,
  kind: "initial_review" | "appeal_review",
): SlaTier {
  if (reasonCategory === "self_harm") return "critical";
  if (
    reasonCategory === "harassment" ||
    reasonCategory === "impersonation" ||
    kind === "appeal_review"
  ) {
    return "high";
  }
  return "standard";
}

export function findEligibleReviewers(
  item: ModerationQueueItem,
  adminAllowlist: readonly string[],
): readonly string[] {
  const reporterSet = new Set(item.reporterIds);
  const eligible: string[] = [];

  for (const rawId of adminAllowlist) {
    const adminId = rawId.trim();
    if (!adminId) continue;
    if (adminId === item.subjectUserId) continue;
    if (reporterSet.has(adminId)) continue;
    if (item.kind === "appeal_review" && item.priorDeciderId === adminId) {
      continue;
    }
    if (!eligible.includes(adminId)) {
      eligible.push(adminId);
    }
  }

  return Object.freeze(eligible);
}

export function scoreModerationQueueItem(
  item: ModerationQueueItem,
  adminAllowlist: readonly string[],
  nowMs: number,
): PrioritizedQueueItem {
  const distinctReporters = new Set(
    item.reporterIds.map((r) => r.trim()).filter((r) => r.length > 0),
  );
  const distinctReporterCount = distinctReporters.size;

  const ageHours = Math.max(
    0,
    Math.round(((nowMs - item.createdAtMs) / 3_600_000) * 10) / 10,
  );
  const slaTier = classifySlaTier(item.reasonCategory, item.kind);
  const slaBreached = ageHours > SLA_TARGET_HOURS[slaTier];

  // Sublinear reporter-diversity bonus (caps at +25) prevents single-account brigading
  const diversityBonus = Math.min(25, Math.round(Math.log2(Math.max(1, distinctReporterCount)) * 10));
  const appealBonus = item.kind === "appeal_review" ? 15 : 0;
  const ageBonus = Math.min(40, Math.floor(ageHours * 1.5));
  const breachBonus = slaBreached ? 35 : 0;

  const priorityScore =
    CATEGORY_BASE_WEIGHT[item.reasonCategory] +
    diversityBonus +
    appealBonus +
    ageBonus +
    breachBonus;

  const eligibleReviewerIds = findEligibleReviewers(item, adminAllowlist);

  return Object.freeze({
    caseId: item.caseId,
    kind: item.kind,
    slaTier,
    priorityScore,
    distinctReporterCount,
    ageHours,
    slaBreached,
    eligibleReviewerIds,
    deadlocked: eligibleReviewerIds.length === 0,
  });
}

export function prioritizeModerationQueue(
  items: readonly ModerationQueueItem[],
  adminAllowlist: readonly string[],
  nowMs: number,
): QueueHealthSummary {
  const scored = items.map((item) =>
    scoreModerationQueueItem(item, adminAllowlist, nowMs),
  );

  scored.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    if (b.ageHours !== a.ageHours) {
      return b.ageHours - a.ageHours;
    }
    return a.caseId.localeCompare(b.caseId);
  });

  return Object.freeze({
    totalItems: scored.length,
    slaBreachedCount: scored.filter((s) => s.slaBreached).length,
    deadlockedCount: scored.filter((s) => s.deadlocked).length,
    criticalCount: scored.filter((s) => s.slaTier === "critical").length,
    orderedItems: Object.freeze(scored),
  });
}
