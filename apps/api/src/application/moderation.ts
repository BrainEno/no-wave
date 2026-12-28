/**
 * The moderation service (ADR 0026).
 *
 * This is the engineering half of ADR 0026 (issue #415). The decision half —
 * the reason taxonomy and reviewer rubric (P1), the evidence key lifecycle and
 * backup deletion (P5), the cache and shared-media plan (P6), the legal basis
 * (P8), the maximum hold duration (P9) and reviewer independence after a
 * roster is deleted (P10) — is §9 of that record, and none of it is closed by
 * this code. The feature is off unless `MODERATION_ENABLED` says otherwise.
 *
 * Everything about *who may do what* is decided here, on the server, from the
 * verified actor on every request. Nothing is decided from a request body, a
 * browser marker, a role in a cookie, or a claim cached in a token.
 *
 * Four rules shape the service.
 *
 * An administrator is named by an environment allowlist. `ADMIN_USER_IDS` is
 * checked per request against the verified actor, exactly as `EDITOR_USER_IDS`
 * is for the editorial role, and it is deliberately *not* a value in
 * `user_profiles.role`: the existing editor endpoint must never be able to
 * hand out moderation authority (ADR 0026 P4, T05).
 *
 * A report is an allegation. Filing one creates a case; it never hides
 * anything. Only a decision changes a target, and only an eligible reviewer
 * can record one.
 *
 * A reviewer cannot be the reporter, the subject, the owner of the target, or
 * the person who made the original decision when an appeal is on the table.
 * When no eligible reviewer is available the appeal simply stays pending —
 * it is never quietly denied or accepted (ADR 0026 §1.4).
 *
 * The appeal window starts when the subject is *told*, not when the decision
 * is taken. A notice that fails leaves the decision without a deadline, so a
 * lost notice cannot silently cost somebody their right to appeal.
 */
import { createHash } from "node:crypto";

import {
  ModerationConflictError,
  ModerationForbiddenError,
  ModerationInputError,
  ModerationNotFoundError,
  ModerationUnavailableError,
} from "../domain/errors.ts";
import { administratorAllowlist } from "../domain/administrators.ts";
import {
  MODERATION_APPEAL_WINDOW_DAYS,
  MODERATION_DAY_MS,
  MODERATION_QUEUE_REASON_LABELS,
  isModerationReasonCategory,
  isModerationReasonCode,
  isModerationTargetType,
  normalizeModerationNote,
  subjectReasonLabel,
  type ModerationAppealOutcome,
  type ModerationCaseStatus,
  type ModerationDecisionAction,
  type ModerationReasonCategory,
  type ModerationReasonCode,
  type ModerationTargetType,
} from "../domain/moderation.ts";
import type {
  CreatedModerationDecision,
  CreatedModerationReport,
  ModerationCaseDetail,
  ModerationPurgeResult,
  StoredModerationAppeal,
  StoredModerationAuditEntry,
  StoredModerationCase,
  StoredModerationDecision,
  StoredModerationReport,
} from "./persistence-ports.ts";

/** The hashing every idempotency key and request fingerprint goes through. */
const hash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export type ModerationPorts = {
  moderation: {
    createModerationReport(input: {
      reporterId: string; targetType: ModerationTargetType; targetId: string; reason: ModerationReasonCode;
      note: string | null; evidence: string | null; idempotencyKeyHash: string; requestHash: string;
    }): CreatedModerationReport | Promise<CreatedModerationReport>;
    getModerationReport(input: { reportId: string; reporterId: string }): StoredModerationReport | null | Promise<StoredModerationReport | null>;
    listModerationCases(input: { limit: number; offset: number; status: ModerationCaseStatus | null }): StoredModerationCase[] | Promise<StoredModerationCase[]>;
    getModerationCase(input: { caseId: string }): ModerationCaseDetail | null | Promise<ModerationCaseDetail | null>;
    createModerationDecision(input: {
      caseId: string; reviewerId: string; action: ModerationDecisionAction; reasonCategory: ModerationReasonCategory;
      expectedVersion: number; idempotencyKeyHash: string; requestHash: string; subjectId: string | null;
    }): CreatedModerationDecision | Promise<CreatedModerationDecision>;
    markModerationDecisionNoticed(input: { decisionId: string; noticeSentAt: string; appealDeadline: string }): StoredModerationDecision | Promise<StoredModerationDecision>;
    getModerationDecision(input: { decisionId: string }): StoredModerationDecision | null | Promise<StoredModerationDecision | null>;
    getModerationDecisionForCase(input: { caseId: string }): StoredModerationDecision | null | Promise<StoredModerationDecision | null>;
    createModerationAppeal(input: {
      decisionId: string; subjectId: string; note: string | null; idempotencyKeyHash: string; requestHash: string;
    }): StoredModerationAppeal | Promise<StoredModerationAppeal>;
    getModerationAppeal(input: { appealId: string }): StoredModerationAppeal | null | Promise<StoredModerationAppeal | null>;
    resolveModerationAppeal(input: {
      appealId: string; resolverId: string; outcome: ModerationAppealOutcome; expectedStatus: string;
      idempotencyKeyHash: string; requestHash: string;
    }): StoredModerationAppeal | Promise<StoredModerationAppeal>;
    listActiveModerationHolds(input: { targetType: ModerationTargetType }): string[] | Promise<string[]>;
    recordModerationAudit(input: { actorId: string; action: string; caseId: string | null }): StoredModerationAuditEntry | Promise<StoredModerationAuditEntry>;
    listModerationAudit(input: { caseId: string }): StoredModerationAuditEntry[] | Promise<StoredModerationAuditEntry[]>;
    purgeExpiredModerationRecords(input: { now: string }): ModerationPurgeResult | Promise<ModerationPurgeResult>;
  };
  notifications: {
    createNotification(input: { userId: string; eventKey: string; payload: unknown }): unknown | Promise<unknown>;
  };
};

/**
 * The administrator allowlist, read the same way `EDITOR_USER_IDS` is read.
 *
 * One reader for one setting (ADR 0071 §5): the account lifecycle audit asks
 * the same question — "may this account operate the instance?" — and two
 * parsers of the same environment variable would be two chances to disagree
 * about the answer.
 */
export function moderationAdministrators(env: NodeJS.ProcessEnv | undefined): ReadonlySet<string> {
  return administratorAllowlist(env);
}

/**
 * Is moderation switched on for this instance?
 *
 * It is off unless `MODERATION_ENABLED` says otherwise. The feature exists in
 * the code so it can be reviewed and tested, but an instance that has not
 * closed its operational gates must not collect real reports (ADR 0026 §8.5).
 */
export function moderationEnabled(env: NodeJS.ProcessEnv | undefined): boolean {
  const value = String(env?.MODERATION_ENABLED ?? "").trim().toLowerCase();
  return value === "true" || value === "1" || value === "yes" || value === "on";
}

export type ModerationServiceOptions = {
  env?: NodeJS.ProcessEnv;
  /** The clock, so the appeal window and the retention sweep can be tested. */
  now?: () => number;
};

export type ModerationReportReceipt = {
  reportId: string;
  caseId: string;
  targetType: ModerationTargetType;
  reason: ModerationReasonCode;
  reasonLabel: string;
  /** The reporter's own view of the case. It never names a reviewer. */
  status: ModerationCaseStatus;
  createdAt: string;
  duplicate: boolean;
};

export type ModerationDecisionNotice = {
  decisionId: string;
  caseId: string;
  action: ModerationDecisionAction;
  reasonCategory: ModerationReasonCategory;
  reasonLabel: string;
  createdAt: string;
  noticeSentAt: string | null;
  appealDeadline: string | null;
  /** Whether the subject may still appeal. */
  appealable: boolean;
};

export function createModerationServices(
  ports: ModerationPorts,
  options: ModerationServiceOptions = {},
) {
  const env = options.env;
  const clock = options.now ?? (() => Date.now());
  const administrators = moderationAdministrators(env);

  const requireEnabled = (): void => {
    if (!moderationEnabled(env)) throw new ModerationUnavailableError();
  };

  /**
   * May this account moderate on this instance?
   *
   * The allowlist is the whole authority: there is no role to look up and no
   * grant to revoke, so a revoked administrator loses access on the next
   * request rather than when their token expires.
   */
  const isAdministrator = (actorId: string | null | undefined): boolean => {
    if (typeof actorId !== "string" || actorId.length === 0) return false;
    return administrators.has(actorId);
  };

  const requireAdministrator = (actorId: string | null | undefined): string => {
    if (!isAdministrator(actorId)) throw new ModerationForbiddenError();
    return actorId as string;
  };

  /** The idempotency key an actor sent, hashed. The raw key is never stored. */
  const keyHash = (actorId: string, key: string): string => hash({ actorId, key });

  const submitModerationReport = async (input: {
    actorId: string;
    targetType: unknown;
    targetId: unknown;
    reason: unknown;
    note?: unknown;
    idempotencyKey: string;
  }): Promise<ModerationReportReceipt> => {
    requireEnabled();
    if (typeof input.actorId !== "string" || input.actorId.length === 0) {
      throw new ModerationInputError("A report needs an authenticated reporter.");
    }
    if (!isModerationTargetType(input.targetType)) {
      throw new ModerationInputError("The reported target type is not one this platform accepts.");
    }
    if (typeof input.targetId !== "string" || input.targetId.trim().length === 0 || input.targetId.length > 300) {
      throw new ModerationInputError("The reported target is not a valid id.");
    }
    if (!isModerationReasonCode(input.reason)) {
      throw new ModerationInputError("The report reason is not one this platform accepts.");
    }
    if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.trim().length === 0) {
      throw new ModerationInputError("A report needs an Idempotency-Key.");
    }
    const note = normalizeModerationNote(input.note);

    const idempotencyKeyHash = keyHash(input.actorId, input.idempotencyKey);
    const requestHash = hash({
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reason,
      note,
    });

    const created = await ports.moderation.createModerationReport({
      reporterId: input.actorId,
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reason,
      note,
      // The evidence is captured by the store, inside the transaction that
      // checks the reporter may read the target. The service never supplies
      // it: a client cannot hand in somebody else's words.
      evidence: null,
      idempotencyKeyHash,
      requestHash,
    });

    return {
      reportId: created.report.id,
      caseId: created.case.id,
      targetType: created.report.targetType,
      reason: created.report.reason,
      reasonLabel: MODERATION_QUEUE_REASON_LABELS[created.report.reason],
      status: created.case.status,
      createdAt: created.report.createdAt,
      duplicate: created.duplicate,
    };
  };

  const readOwnModerationReport = async (input: { actorId: string; reportId: string }): Promise<StoredModerationReport | null> => {
    requireEnabled();
    return await ports.moderation.getModerationReport({ reportId: input.reportId, reporterId: input.actorId });
  };

  const listModerationQueue = async (input: {
    actorId: string;
    limit: number;
    offset: number;
    status?: ModerationCaseStatus | null;
  }): Promise<StoredModerationCase[]> => {
    requireEnabled();
    requireAdministrator(input.actorId);
    return await ports.moderation.listModerationCases({
      limit: input.limit,
      offset: input.offset,
      status: input.status ?? null,
    });
  };

  /**
   * One case, for an eligible reviewer.
   *
   * Reading a case is recorded in the audit trail: an administrator who opens
   * a case leaves a trace, and the trace is what an incident review reads
   * (ADR 0026 §3).
   */
  const readModerationCase = async (input: { actorId: string; caseId: string }): Promise<ModerationCaseDetail | null> => {
    requireEnabled();
    const reviewerId = requireAdministrator(input.actorId);
    const detail = await ports.moderation.getModerationCase({ caseId: input.caseId });
    if (!detail) return null;
    // The trace is written before the case is handed over. A read that leaves
    // no trace must not be answered at all: the audit trail is what an
    // incident review reads, and a missing entry is worse than a refused read
    // (ADR 0026 T16).
    await ports.moderation.recordModerationAudit({ actorId: reviewerId, action: "case.read", caseId: input.caseId });
    return detail;
  };

  /**
   * Record a decision on a case.
   *
   * The reviewer may not be the reporter, the subject, or the owner of the
   * target. The decision, its hold and its audit entry commit together; the
   * subject's notice is written afterwards, and a notice that fails leaves the
   * decision without a deadline rather than a decision without a way to appeal.
   */
  const decideModerationCase = async (input: {
    actorId: string;
    caseId: string;
    action: unknown;
    reasonCategory: unknown;
    expectedVersion: number;
    idempotencyKey: string;
  }): Promise<CreatedModerationDecision> => {
    requireEnabled();
    const reviewerId = requireAdministrator(input.actorId);
    if (input.action !== "no_action" && input.action !== "visibility_hold") {
      throw new ModerationInputError("The decision is not one this platform accepts.");
    }
    if (!isModerationReasonCategory(input.reasonCategory)) {
      throw new ModerationInputError("The decision reason is not one this platform accepts.");
    }
    if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.trim().length === 0) {
      throw new ModerationInputError("A decision needs an Idempotency-Key.");
    }
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new ModerationInputError("The decision needs the case version it was read at.");
    }

    const detail = await ports.moderation.getModerationCase({ caseId: input.caseId });
    if (!detail) throw new ModerationNotFoundError("The moderation case was not found.");
    if (detail.reports.some((report) => report.reporterId === reviewerId)) {
      throw new ModerationForbiddenError("A reviewer cannot decide a case they reported.");
    }
    if (detail.case.subjectId !== null && detail.case.subjectId === reviewerId) {
      throw new ModerationForbiddenError("A reviewer cannot decide a case about their own content.");
    }

    const idempotencyKeyHash = keyHash(reviewerId, input.idempotencyKey);
    const requestHash = hash({
      caseId: input.caseId,
      action: input.action,
      reasonCategory: input.reasonCategory,
      expectedVersion: input.expectedVersion,
    });

    const created = await ports.moderation.createModerationDecision({
      caseId: input.caseId,
      reviewerId,
      action: input.action,
      reasonCategory: input.reasonCategory,
      expectedVersion: input.expectedVersion,
      idempotencyKeyHash,
      requestHash,
      subjectId: detail.case.subjectId,
    });

    // Tell the subject. The notice is what starts the appeal window, so it is
    // written before the deadline is recorded — never the other way round.
    if (detail.case.subjectId !== null) {
      const noticedAtMs = clock(); const noticeSentAt = new Date(noticedAtMs).toISOString();
      const appealDeadline = new Date(noticedAtMs + MODERATION_APPEAL_WINDOW_DAYS * MODERATION_DAY_MS).toISOString();
      try {
        await ports.notifications.createNotification({
          userId: detail.case.subjectId,
          eventKey: `moderation.decision.${created.decision.id}`,
          payload: {
            type: "moderation.decision",
            decisionId: created.decision.id,
            caseId: created.decision.caseId,
            action: created.decision.action,
            reasonCategory: created.decision.reasonCategory,
            reasonLabel: subjectReasonLabel(created.decision.reasonCategory),
            appealDeadline,
          },
        });
      } catch {
        // The decision stands, the notice does not, and the subject's appeal
        // window has not started. A retry can notify later; what must not
        // happen is a deadline the subject never learned about.
        return created;
      }
      try {
        await ports.moderation.markModerationDecisionNoticed({
          decisionId: created.decision.id,
          noticeSentAt,
          appealDeadline,
        });
      } catch {
        // The decision stands, the notice was written, and the deadline was
        // not recorded. The subject can read the deadline in the notice, and a
        // retry of this call repairs the row — the decision is already
        // committed, so failing the request here would only hide that.
        return created;
      }
    }

    return created;
  };

  /**
   * The subject's own view of a decision.
   *
   * It carries the reason category and the appeal deadline and nothing else:
   * no reporter identity, no note, no evidence.
   */
  const readOwnModerationDecision = async (input: { actorId: string; decisionId: string }): Promise<ModerationDecisionNotice | null> => {
    requireEnabled();
    const decision = await ports.moderation.getModerationDecision({ decisionId: input.decisionId });
    if (!decision) return null;
    const detail = await ports.moderation.getModerationCase({ caseId: decision.caseId });
    if (!detail || detail.case.subjectId !== input.actorId) {
      // The decision exists but is not this account's: say nothing about it.
      throw new ModerationNotFoundError("The moderation decision was not found.");
    }
    return {
      decisionId: decision.id,
      caseId: decision.caseId,
      action: decision.action,
      reasonCategory: decision.reasonCategory,
      reasonLabel: subjectReasonLabel(decision.reasonCategory),
      createdAt: decision.createdAt,
      noticeSentAt: decision.noticeSentAt,
      appealDeadline: decision.appealDeadline,
      appealable: decision.appealDeadline !== null && Date.parse(decision.appealDeadline) > clock(),
    };
  };

  /** The subject appeals a decision they were told about. */
  const appealModerationDecision = async (input: {
    actorId: string;
    decisionId: string;
    note?: unknown;
    idempotencyKey: string;
  }): Promise<StoredModerationAppeal> => {
    requireEnabled();
    if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.trim().length === 0) {
      throw new ModerationInputError("An appeal needs an Idempotency-Key.");
    }
    const note = normalizeModerationNote(input.note);
    const decision = await ports.moderation.getModerationDecision({ decisionId: input.decisionId });
    if (!decision) throw new ModerationNotFoundError("The moderation decision was not found.");
    const detail = await ports.moderation.getModerationCase({ caseId: decision.caseId });
    if (!detail || detail.case.subjectId !== input.actorId) {
      throw new ModerationNotFoundError("The moderation decision was not found.");
    }
    if (decision.appealDeadline === null) {
      throw new ModerationConflictError("This decision has not been notified yet.");
    }
    if (Date.parse(decision.appealDeadline) <= clock()) {
      throw new ModerationConflictError("The appeal window for this decision has closed.");
    }
    const idempotencyKeyHash = keyHash(input.actorId, input.idempotencyKey);
    const requestHash = hash({ decisionId: input.decisionId, note });
    return await ports.moderation.createModerationAppeal({
      decisionId: input.decisionId,
      subjectId: input.actorId,
      note,
      idempotencyKeyHash,
      requestHash,
    });
  };

  /**
   * An independent reviewer resolves an appeal.
   *
   * The person who made the original decision is disqualified, and so is
   * anybody who is the reporter or the subject. When nobody is eligible the
   * appeal stays pending: it is not denied by default and it is not accepted
   * by default (ADR 0026 §1.4, T06).
   */
  const resolveModerationAppeal = async (input: {
    actorId: string;
    appealId: string;
    outcome: unknown;
    idempotencyKey: string;
  }): Promise<StoredModerationAppeal> => {
    requireEnabled();
    const resolverId = requireAdministrator(input.actorId);
    if (input.outcome !== "upheld" && input.outcome !== "reversed") {
      throw new ModerationInputError("The appeal outcome is not one this platform accepts.");
    }
    if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.trim().length === 0) {
      throw new ModerationInputError("An appeal resolution needs an Idempotency-Key.");
    }
    const appeal = await ports.moderation.getModerationAppeal({ appealId: input.appealId });
    if (!appeal) throw new ModerationNotFoundError("The moderation appeal was not found.");
    const detail = await ports.moderation.getModerationCase({ caseId: appeal.caseId });
    if (!detail) throw new ModerationNotFoundError("The moderation appeal was not found.");
    if (detail.decision && detail.decision.reviewerId === resolverId) {
      throw new ModerationForbiddenError("The reviewer who made the decision cannot decide the appeal.");
    }
    if (appeal.subjectId === resolverId) {
      throw new ModerationForbiddenError("The subject of a decision cannot decide their own appeal.");
    }
    if (detail.reports.some((report) => report.reporterId === resolverId)) {
      throw new ModerationForbiddenError("A reviewer cannot decide an appeal on a case they reported.");
    }
    const idempotencyKeyHash = keyHash(resolverId, input.idempotencyKey);
    const requestHash = hash({ appealId: input.appealId, outcome: input.outcome });

    // The release and the demotion are one transition, and the store commits
    // them together: a work whose last hold clears is left as a draft, and a
    // resolution that fails changes nothing at all. The service does not
    // demote the work itself — a second write would either publish the work
    // for a moment or unpublish it without a release (ADR 0026 §4).
    return await ports.moderation.resolveModerationAppeal({
      appealId: input.appealId,
      resolverId,
      outcome: input.outcome,
      expectedStatus: "pending",
      idempotencyKeyHash,
      requestHash,
    });
  };

  /**
   * The ids of every target under an active hold of one kind.
   *
   * A disabled instance answers with nothing and never asks the database: the
   * read paths call this on every public read, and a feature that is off must
   * not cost anything.
   */
  const listHeldModerationTargets = async (input: { targetType: ModerationTargetType }): Promise<string[]> => {
    if (!moderationEnabled(env)) return [];
    return await ports.moderation.listActiveModerationHolds({ targetType: input.targetType });
  };

  /** The moderation audit trail for one case. Administrators only. */
  const readModerationAudit = async (input: { actorId: string; caseId: string }): Promise<StoredModerationAuditEntry[]> => {
    requireEnabled();
    requireAdministrator(input.actorId);
    return await ports.moderation.listModerationAudit({ caseId: input.caseId });
  };

  /**
   * The retention sweep.
   *
   * Evidence goes 90 days after the case closed and the minimal audit record
   * a year after that. The counts come back so the operator can see what the
   * sweep did.
   */
  const purgeModerationRecords = async (input: { now: string }): Promise<ModerationPurgeResult> => {
    requireEnabled();
    return await ports.moderation.purgeExpiredModerationRecords({ now: input.now });
  };

  /**
   * May this work be published while a hold is on it?
   *
   * The author may edit and read a held work privately, but publishing it
   * would put it back in front of readers, which is exactly what the hold is
   * for (ADR 0026 §4, Article row). The check is here rather than in the
   * store so that the two providers cannot answer the question differently.
   */
  const assertArticlePublishable = async (input: { articleId: string }): Promise<void> => {
    if (!moderationEnabled(env)) return;
    const held = await ports.moderation.listActiveModerationHolds({ targetType: "article" });
    if (held.includes(input.articleId)) {
      throw new ModerationConflictError(
        "This work is under a visibility hold and cannot be published while the hold lasts.",
      );
    }
  };

  return Object.freeze({
    submitModerationReport,
    readOwnModerationReport,
    listModerationQueue,
    readModerationCase,
    decideModerationCase,
    readOwnModerationDecision,
    appealModerationDecision,
    resolveModerationAppeal,
    listHeldModerationTargets,
    assertArticlePublishable,
    readModerationAudit,
    purgeModerationRecords,
    isAdministrator,
  });
}

export type ModerationServices = ReturnType<typeof createModerationServices>;
