/**
 * A fake moderation store for the transport tests (ADR 0026).
 *
 * The store's own rules — the SQL, the transactions, the provider parity —
 * are proved in `persistence/moderation-store-contract.test.ts`. What the
 * transport needs from a store is narrower: the idempotency replay, the
 * version check, the reporter's own report, and a decision that a second
 * administrator cannot take over.
 *
 * It lives here rather than in one test file so that the contract test and
 * the transport test exercise the same store, and a change to one cannot
 * quietly leave the other behind.
 */
import assert from "node:assert/strict";

import { ModerationConflictError, ModerationNotFoundError } from "../domain/errors.ts";
import type {
  ModerationDecisionAction,
  ModerationReasonCategory,
  ModerationReasonCode,
  ModerationTargetType,
  StoredModerationCase,
  StoredModerationReport,
} from "../application/persistence-ports.ts";

/** The account whose content is the subject of every case. */
export const MODERATION_FAKE_SUBJECT = "subject-1";

export type ModerationFake = {
  reports: StoredModerationReport[];
  cases: StoredModerationCase[];
  decisions: Map<string, { id: string; caseId: string; reviewerId: string; action: string; reasonCategory: string; createdAt: string; noticeSentAt: string | null; appealDeadline: string | null }>;
  holds: { id: string; caseId: string; targetType: ModerationTargetType; targetId: string; active: boolean }[];
  appeals: { id: string; decisionId: string; caseId: string; subjectId: string; status: string; createdAt: string; resolvedAt: string | null; resolverId: string | null }[];
  audit: { id: string; actorId: string; action: string; caseId: string | null; createdAt: string }[];
  notifications: { userId: string; eventKey: string; payload: unknown }[];
};

/**
 * A fake moderation store that behaves like the real one for the rules the
 * transport depends on: the idempotency replay, the version check, and the
 * reporter's own report.
 */
export function fakeModeration(seed?: Partial<ModerationFake>): ModerationFake & Record<string, unknown> {
  const state: ModerationFake = {
    reports: [],
    cases: [],
    decisions: new Map(),
    holds: [],
    appeals: [],
    audit: [],
    notifications: [],
    ...seed,
  };
  let counter = 0;
  const nextId = (): string => `id-${++counter}`;
  // The key a report was filed under, so a retry with the same key finds it.
  const byKey = new Map<string, string>();
  return Object.assign(state, {
    async createModerationReport(input: {
      reporterId: string;
      targetType: ModerationTargetType;
      targetId: string;
      reason: ModerationReasonCode;
      note: string | null;
      idempotencyKeyHash: string;
      requestHash: string;
    }) {
      const key = `${input.reporterId}:${input.idempotencyKeyHash}`;
      const replayId = byKey.get(key);
      const existing = replayId === undefined
        ? undefined
        : state.reports.find((report) => report.id === replayId);
      if (existing) {
        // The case is looked up by its own id, the way the real store does:
        // a report row names the case, and the case row is the one with the
        // id.
        const existingCase = state.cases.find((entry) => entry.id === existing.caseId);
        assert.ok(existingCase, "the case a replay names is still there");
        return { report: existing, case: existingCase, duplicate: true };
      }
      let target = state.cases.find(
        (entry) => entry.targetId === input.targetId && entry.targetType === input.targetType && entry.status !== "closed",
      );
      if (!target) {
        target = {
          id: nextId(),
          status: "open",
          version: 1,
          targetType: input.targetType,
          targetId: input.targetId,
          subjectId: MODERATION_FAKE_SUBJECT,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          closedAt: null,
        };
        state.cases.push(target);
      }
      const report: StoredModerationReport = {
        id: nextId(),
        caseId: target.id,
        reporterId: input.reporterId,
        targetType: input.targetType,
        targetId: input.targetId,
        reason: input.reason,
        note: input.note,
        evidence: null,
        createdAt: new Date().toISOString(),
      };
      state.reports.push(report);
      byKey.set(key, report.id);
      return { report, case: target, duplicate: false };
    },
    async getModerationReport(input: { reportId: string; reporterId: string }) {
      return state.reports.find((report) => report.id === input.reportId && report.reporterId === input.reporterId) ?? null;
    },
    async listModerationCases(input: { limit: number; offset: number; status: string | null }) {
      return state.cases
        .filter((entry) => input.status === null || entry.status === input.status)
        .slice(input.offset, input.offset + input.limit);
    },
    async getModerationCase(input: { caseId: string }) {
      const target = state.cases.find((entry) => entry.id === input.caseId);
      if (!target) return null;
      const reports = state.reports.filter((report) => report.caseId === input.caseId);
      const decision = [...state.decisions.values()].find((entry) => entry.caseId === input.caseId) ?? null;
      const appeals = state.appeals.filter((appeal) => appeal.caseId === input.caseId);
      return { case: target, reports, decision, appeals };
    },
    async createModerationDecision(input: {
      caseId: string;
      reviewerId: string;
      action: ModerationDecisionAction;
      reasonCategory: ModerationReasonCategory;
      expectedVersion: number;
      subjectId: string | null;
    }) {
      const target = state.cases.find((entry) => entry.id === input.caseId);
      if (!target) throw new ModerationNotFoundError("The moderation case was not found.");
      if (target.status !== "open") throw new ModerationConflictError("This case has already been decided.");
      if (target.version !== input.expectedVersion) throw new ModerationConflictError("This case changed while it was being reviewed.");
      const decision = {
        id: nextId(),
        caseId: input.caseId,
        reviewerId: input.reviewerId,
        action: input.action,
        reasonCategory: input.reasonCategory,
        createdAt: new Date().toISOString(),
        noticeSentAt: null as string | null,
        appealDeadline: null as string | null,
      };
      state.decisions.set(decision.id, decision);
      target.status = "decided";
      target.version += 1;
      let hold = null;
      if (input.action === "visibility_hold") {
        hold = {
          id: nextId(),
          caseId: input.caseId,
          targetType: target.targetType,
          targetId: target.targetId,
          active: true,
        };
        state.holds.push(hold);
      }
      return { decision, hold };
    },
    async markModerationDecisionNoticed(input: { decisionId: string; noticeSentAt: string; appealDeadline: string }) {
      const decision = state.decisions.get(input.decisionId);
      if (!decision) throw new Error("no decision");
      decision.noticeSentAt = input.noticeSentAt;
      decision.appealDeadline = input.appealDeadline;
      return decision;
    },
    async getModerationDecision(input: { decisionId: string }) {
      return state.decisions.get(input.decisionId) ?? null;
    },
    async getModerationDecisionForCase(input: { caseId: string }) {
      return [...state.decisions.values()].find((entry) => entry.caseId === input.caseId) ?? null;
    },
    async createModerationAppeal(input: { decisionId: string; subjectId: string; note: string | null }) {
      const decision = state.decisions.get(input.decisionId);
      if (!decision) throw new ModerationNotFoundError("The moderation decision was not found.");
      const appeal = {
        id: nextId(),
        decisionId: input.decisionId,
        caseId: decision.caseId,
        subjectId: input.subjectId,
        status: "pending",
        createdAt: new Date().toISOString(),
        resolvedAt: null as string | null,
        resolverId: null as string | null,
      };
      state.appeals.push(appeal);
      const target = state.cases.find((entry) => entry.id === decision.caseId);
      if (target) {
        target.status = "appealed";
        target.version += 1;
      }
      return appeal;
    },
    async getModerationAppeal(input: { appealId: string }) {
      return state.appeals.find((appeal) => appeal.id === input.appealId) ?? null;
    },
    async resolveModerationAppeal(input: { appealId: string; resolverId: string; outcome: string }) {
      const appeal = state.appeals.find((entry) => entry.id === input.appealId);
      if (!appeal) throw new ModerationNotFoundError("The moderation appeal was not found.");
      if (appeal.status !== "pending") throw new ModerationConflictError("This appeal has already been resolved.");
      appeal.status = input.outcome;
      appeal.resolverId = input.resolverId;
      appeal.resolvedAt = new Date().toISOString();
      if (input.outcome === "reversed") {
        for (const hold of state.holds) {
          if (hold.caseId === appeal.caseId) hold.active = false;
        }
      }
      const target = state.cases.find((entry) => entry.id === appeal.caseId);
      if (target) {
        target.status = "closed";
        target.version += 1;
        target.closedAt = new Date().toISOString();
      }
      return appeal;
    },
    async listActiveModerationHolds(input: { targetType: ModerationTargetType }) {
      return state.holds.filter((hold) => hold.active && hold.targetType === input.targetType).map((hold) => hold.targetId);
    },
    async recordModerationAudit(input: { actorId: string; action: string; caseId: string | null }) {
      const entry = {
        id: nextId(),
        actorId: input.actorId,
        action: input.action,
        caseId: input.caseId,
        createdAt: new Date().toISOString(),
      };
      state.audit.push(entry);
      return entry;
    },
    async listModerationAudit(input: { caseId: string }) {
      return state.audit.filter((entry) => entry.caseId === input.caseId);
    },
    async purgeExpiredModerationRecords() {
      return { reports: 0, auditEntries: 0, holds: 0, cases: 0 };
    },
    async createNotification(input: { userId: string; eventKey: string; payload: unknown }) {
      state.notifications.push(input);
      return input;
    },
  });
}
