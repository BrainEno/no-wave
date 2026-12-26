/**
 * Platform Governance Closed-Loop Application Service (Round 12 / ADR 0026).
 *
 * Enforces:
 * - Per-request `MODERATION_ENABLED` and `ADMIN_USER_IDS` allowlist checks
 * - Conflict-of-interest checks on hold reassessments (never subject or reporter)
 * - SHA-256 idempotency key + request payload hashing
 * - Zero-PII boundaries on public transparency reports and reporter/subject portals
 */

import { createHash } from "node:crypto";
import { administratorAllowlist } from "../domain/administrators.ts";
import {
  ModerationForbiddenError,
  ModerationInputError,
  ModerationNotFoundError,
  ModerationUnavailableError,
} from "../domain/errors.ts";
import {
  computeNextReviewAtMs,
  isGovernanceEscalationStatus,
  validateEscalationStatusInput,
  validateGovernancePolicyInput,
  validateHoldReassessmentInput,
  validateTransparencySnapshotInput,
  type GovernanceEscalationStatus,
  type GovernancePolicyConfig,
  type GovernanceTransparencyMetrics,
} from "../domain/governance-policy.ts";
import { moderationEnabled } from "./moderation.ts";
import type {
  GlobalModerationAuditRecord,
  GovernanceEscalationRecord,
  GovernanceEscalationSweepResult,
  GovernanceHoldReassessmentRecord,
  GovernanceHoldRecord,
  GovernanceOverviewSnapshot,
  GovernanceStore,
  GovernanceTransparencySnapshotRecord,
  ReporterModerationReportItem,
  SubjectModerationDecisionItem,
} from "../persistence/governance-store.ts";

const sha256 = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function clampLimit(raw: unknown, fallback = 50, max = 100): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.trunc(n), max);
}

function clampOffset(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.trunc(n), 10_000);
}

export interface PublicTransparencyReport {
  readonly moderationEnabled: boolean;
  readonly policy: {
    readonly version: number;
    readonly holdReassessmentIntervalDays: number;
    readonly caseSlaWarningDays: number;
    readonly caseEscalationDays: number;
    readonly appealWindowDays: number;
    readonly evidenceRetentionDays: number;
    readonly auditRetentionDays: number;
    readonly rubricSummary: string;
    readonly brightLines: GovernancePolicyConfig["brightLines"];
    readonly createdAt: string;
  };
  readonly liveMetrics: GovernanceTransparencyMetrics;
  readonly snapshots: readonly {
    readonly id: string;
    readonly periodLabel: string;
    readonly periodStart: string;
    readonly periodEnd: string;
    readonly metrics: GovernanceTransparencyMetrics;
    readonly createdAt: string;
  }[];
  readonly generatedAt: string;
}

export class GovernanceRuntimeService {
  private readonly store: GovernanceStore;
  private readonly clock: () => number;

  constructor(options: { store: GovernanceStore; now?: () => number }) {
    this.store = options.store;
    this.clock = options.now ?? (() => Date.now());
  }

  private requireEnabled(env: NodeJS.ProcessEnv): void {
    if (!moderationEnabled(env)) {
      throw new ModerationUnavailableError();
    }
  }

  private requireAdministrator(actorId: string, env: NodeJS.ProcessEnv): ReadonlySet<string> {
    this.requireEnabled(env);
    const admins = administratorAllowlist(env);
    if (!actorId || !admins.has(actorId)) {
      throw new ModerationForbiddenError();
    }
    return admins;
  }

  /* ----------------------- Self-Service Portals --------------------------- */

  async listMyModerationDecisions(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    limit?: unknown;
    offset?: unknown;
  }): Promise<SubjectModerationDecisionItem[]> {
    this.requireEnabled(input.env);
    return this.store.listMyModerationDecisions({
      subjectId: input.actorId,
      limit: clampLimit(input.limit, 50, 100),
      offset: clampOffset(input.offset),
    });
  }

  async listMyModerationReports(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    limit?: unknown;
    offset?: unknown;
  }): Promise<ReporterModerationReportItem[]> {
    this.requireEnabled(input.env);
    return this.store.listMyModerationReports({
      reporterId: input.actorId,
      limit: clampLimit(input.limit, 50, 100),
      offset: clampOffset(input.offset),
    });
  }

  /* -------------------- Public Zero-PII Transparency ---------------------- */

  async getPublicTransparencyReport(env: NodeJS.ProcessEnv): Promise<PublicTransparencyReport> {
    const [policy, liveMetrics, snapshots] = await Promise.all([
      this.store.getActiveGovernancePolicy(),
      this.store.computeTransparencyMetrics({ periodStartMs: null, periodEndMs: null }),
      this.store.listTransparencySnapshots(12),
    ]);
    return {
      moderationEnabled: moderationEnabled(env),
      policy: {
        version: policy.version,
        holdReassessmentIntervalDays: policy.holdReassessmentIntervalDays,
        caseSlaWarningDays: policy.caseSlaWarningDays,
        caseEscalationDays: policy.caseEscalationDays,
        appealWindowDays: policy.appealWindowDays,
        evidenceRetentionDays: policy.evidenceRetentionDays,
        auditRetentionDays: policy.auditRetentionDays,
        rubricSummary: policy.rubricSummary,
        brightLines: policy.brightLines,
        createdAt: policy.createdAt,
      },
      liveMetrics,
      snapshots: snapshots.map((s) => ({
        id: s.id,
        periodLabel: s.periodLabel,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        metrics: s.metrics,
        createdAt: s.createdAt,
      })),
      generatedAt: new Date(this.clock()).toISOString(),
    };
  }

  /* ---------------------- Admin Governance Console ------------------------ */

  async getGovernanceOverview(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
  }): Promise<GovernanceOverviewSnapshot> {
    const admins = this.requireAdministrator(input.actorId, input.env);
    return this.store.getGovernanceOverview({
      nowMs: this.clock(),
      administrators: admins,
    });
  }

  async listGovernanceHolds(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    activeOnly?: boolean;
    limit?: unknown;
    offset?: unknown;
  }): Promise<GovernanceHoldRecord[]> {
    this.requireAdministrator(input.actorId, input.env);
    const policy = await this.store.getActiveGovernancePolicy();
    return this.store.listGovernanceHolds({
      activeOnly: Boolean(input.activeOnly),
      nowMs: this.clock(),
      defaultIntervalDays: policy.holdReassessmentIntervalDays,
      limit: clampLimit(input.limit, 50, 100),
      offset: clampOffset(input.offset),
    });
  }

  async reassessHold(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    holdId: string;
    outcome: unknown;
    rationale: unknown;
    nextReviewDays?: unknown;
    idempotencyKey: string;
  }): Promise<GovernanceHoldReassessmentRecord> {
    const admins = this.requireAdministrator(input.actorId, input.env);
    if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) {
      throw new ModerationInputError("Reassessing a hold requires an Idempotency-Key.");
    }

    const context = await this.store.getHoldContext({ holdId: input.holdId });
    if (!context) {
      throw new ModerationNotFoundError("The moderation hold was not found.");
    }
    if (
      context.subjectId === input.actorId ||
      context.reporterIds.includes(input.actorId)
    ) {
      throw new ModerationForbiddenError(
        "A subject or reporter of a case may not reassess its visibility hold.",
      );
    }
    if (admins.size > 1 && context.originalReviewerId === input.actorId) {
      throw new ModerationForbiddenError(
        "The original reviewer who imposed a visibility hold may not reassess it when another administrator is available.",
      );
    }

    const policy = await this.store.getActiveGovernancePolicy();
    const validated = validateHoldReassessmentInput({
      outcome: input.outcome,
      rationale: input.rationale,
      nextReviewDays: input.nextReviewDays,
      defaultIntervalDays: policy.holdReassessmentIntervalDays,
    });
    if (!validated.ok) {
      throw new ModerationInputError(validated.message);
    }

    const nowMs = this.clock();
    const nextReviewAtMs =
      validated.value.outcome === "renewed" && validated.value.nextReviewDays !== null
        ? computeNextReviewAtMs(nowMs, validated.value.nextReviewDays)
        : null;

    return this.store.reassessModerationHold({
      holdId: context.holdId,
      caseId: context.caseId,
      reviewerId: input.actorId,
      outcome: validated.value.outcome,
      rationale: validated.value.rationale,
      nextReviewAtMs,
      idempotencyKeyHash: sha256({ actorId: input.actorId, key: input.idempotencyKey.trim() }),
      requestHash: sha256({
        holdId: context.holdId,
        outcome: validated.value.outcome,
        rationale: validated.value.rationale,
        nextReviewDays: validated.value.nextReviewDays,
      }),
      nowMs,
    });
  }

  async listEscalations(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    status?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<GovernanceEscalationRecord[]> {
    this.requireAdministrator(input.actorId, input.env);
    let statusFilter: GovernanceEscalationStatus | null = null;
    if (input.status !== undefined && input.status !== null && input.status !== "") {
      if (!isGovernanceEscalationStatus(input.status)) {
        throw new ModerationInputError("Invalid escalation status filter.");
      }
      statusFilter = input.status;
    }
    return this.store.listEscalations({
      status: statusFilter,
      limit: clampLimit(input.limit, 50, 100),
      offset: clampOffset(input.offset),
    });
  }

  async triggerEscalationSweep(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
  }): Promise<GovernanceEscalationSweepResult> {
    const admins = this.requireAdministrator(input.actorId, input.env);
    const policy = await this.store.getActiveGovernancePolicy();
    return this.store.runEscalationSweep({
      nowMs: this.clock(),
      policy,
      administrators: admins,
    });
  }

  async updateEscalationStatus(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    escalationId: string;
    status: unknown;
    note?: unknown;
  }): Promise<GovernanceEscalationRecord> {
    this.requireAdministrator(input.actorId, input.env);
    const validated = validateEscalationStatusInput({
      status: input.status,
      note: input.note,
    });
    if (!validated.ok) {
      throw new ModerationInputError(validated.message);
    }
    return this.store.updateEscalationStatus({
      escalationId: input.escalationId,
      actorId: input.actorId,
      status: validated.value.status,
      note: validated.value.note,
      nowMs: this.clock(),
    });
  }

  async listGlobalAudit(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    filterActorId?: unknown;
    filterAction?: unknown;
    filterCaseId?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<GlobalModerationAuditRecord[]> {
    this.requireAdministrator(input.actorId, input.env);
    const clean = (v: unknown): string | null =>
      typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
    return this.store.listGlobalAuditEntries({
      actorId: clean(input.filterActorId),
      action: clean(input.filterAction),
      caseId: clean(input.filterCaseId),
      limit: clampLimit(input.limit, 50, 100),
      offset: clampOffset(input.offset),
    });
  }

  async publishPolicyVersion(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    body: Record<string, unknown>;
  }): Promise<GovernancePolicyConfig> {
    this.requireAdministrator(input.actorId, input.env);
    const current = await this.store.getActiveGovernancePolicy();
    const validated = validateGovernancePolicyInput(input.body, current);
    if (!validated.ok) {
      throw new ModerationInputError(validated.message);
    }
    return this.store.saveGovernancePolicyVersion({
      ...validated.value,
      actorId: input.actorId,
      nowMs: this.clock(),
    });
  }

  async publishTransparencySnapshot(input: {
    actorId: string;
    env: NodeJS.ProcessEnv;
    periodLabel: unknown;
    periodStart: unknown;
    periodEnd: unknown;
  }): Promise<GovernanceTransparencySnapshotRecord> {
    this.requireAdministrator(input.actorId, input.env);
    const validated = validateTransparencySnapshotInput({
      periodLabel: input.periodLabel,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
    });
    if (!validated.ok) {
      throw new ModerationInputError(validated.message);
    }
    const metrics = await this.store.computeTransparencyMetrics({
      periodStartMs: validated.value.periodStartMs,
      periodEndMs: validated.value.periodEndMs,
    });
    return this.store.publishTransparencySnapshot({
      periodLabel: validated.value.periodLabel,
      periodStartMs: validated.value.periodStartMs,
      periodEndMs: validated.value.periodEndMs,
      metrics,
      publishedBy: input.actorId,
      nowMs: this.clock(),
    });
  }
}
