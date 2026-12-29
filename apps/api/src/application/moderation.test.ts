/**
 * The moderation service, tested against the rules it enforces (ADR 0026).
 *
 * The transport tests (`apps/api/src/server-moderation.test.ts`) check the
 * answers from outside; the store tests
 * (`apps/api/src/persistence/moderation-store-contract.test.ts`) check the
 * rows. This file checks the rules in between — the ones that belong to the
 * service and nowhere else:
 *
 * - a report is only accepted for a target the reporter may read;
 * - a reviewer may not decide a case they reported or that is about their own
 *   content;
 * - the reviewer who made the decision may not decide the appeal;
 * - the subject's appeal window opens with the notice, not with the decision;
 * - a released hold leaves the work as a draft, and a held work cannot be
 *   published around.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createModerationServices, moderationAdministrators, moderationEnabled } from "./moderation.ts";
import { ModerationConflictError, ModerationForbiddenError, ModerationInputError, ModerationUnavailableError } from "../domain/errors.ts";
import { MODERATION_APPEAL_WINDOW_DAYS, MODERATION_DAY_MS } from "../domain/moderation.ts";
import type { StoredModerationCase, StoredModerationReport } from "./persistence-ports.ts";

const ENV = { MODERATION_ENABLED: "true", ADMIN_USER_IDS: "reviewer-1,reviewer-2" };

type Fake = {
  reports: StoredModerationReport[];
  cases: StoredModerationCase[];
  decisions: Map<string, { id: string; caseId: string; reviewerId: string; action: string; reasonCategory: string; createdAt: string; noticeSentAt: string | null; appealDeadline: string | null }>;
  appeals: { id: string; decisionId: string; caseId: string; subjectId: string; status: string; createdAt: string; resolvedAt: string | null; resolverId: string | null }[];
  holds: { id: string; caseId: string; targetType: string; targetId: string; active: boolean }[];
  notifications: { userId: string; eventKey: string; payload: unknown }[];
  audit: { actorId: string; action: string }[];
  /** The resolutions the store was asked for. */
  resolved: { appealId: string; outcome: string }[];
};

function fakePorts(now = () => Date.UTC(2026, 0, 15)) {
  const state: Fake = {
    reports: [],
    cases: [],
    decisions: new Map(),
    appeals: [],
    holds: [],
    notifications: [],
    audit: [],
    resolved: [],
  };
  let counter = 0;
  const nextId = (): string => `id-${++counter}`;
  const ports = {
    moderation: {
      async createModerationReport(input: {
        reporterId: string; targetType: string; targetId: string; reason: string;
        note: string | null; evidence: string | null; idempotencyKeyHash: string; requestHash: string;
      }) {
        const target = state.cases.find(
          (entry) => entry.targetType === input.targetType && entry.targetId === input.targetId && entry.status !== "closed",
        ) ?? {
          id: nextId(),
          status: "open" as const,
          version: 1,
          targetType: input.targetType as StoredModerationCase["targetType"],
          targetId: input.targetId,
          subjectId: input.targetType === "article" ? "subject-1" : null,
          createdAt: new Date(now()).toISOString(),
          updatedAt: new Date(now()).toISOString(),
          closedAt: null,
        };
        if (!state.cases.includes(target)) state.cases.push(target);
        const report: StoredModerationReport = {
          id: nextId(),
          caseId: target.id,
          reporterId: input.reporterId,
          targetType: input.targetType as StoredModerationReport["targetType"],
          targetId: input.targetId,
          reason: input.reason as StoredModerationReport["reason"],
          note: input.note,
          evidence: input.evidence,
          createdAt: new Date(now()).toISOString(),
        };
        state.reports.push(report);
        return { report, case: target, duplicate: false };
      },
      async getModerationReport(input: { reportId: string; reporterId: string }) {
        return state.reports.find((entry) => entry.id === input.reportId && entry.reporterId === input.reporterId) ?? null;
      },
      async listModerationCases() { return state.cases; },
      async getModerationCase(input: { caseId: string }) {
        const target = state.cases.find((entry) => entry.id === input.caseId);
        if (!target) return null;
        return {
          case: target,
          reports: state.reports.filter((entry) => entry.caseId === input.caseId),
          decision: [...state.decisions.values()].find((entry) => entry.caseId === input.caseId) ?? null,
          appeals: state.appeals.filter((entry) => entry.caseId === input.caseId),
        };
      },
      async createModerationDecision(input: {
        caseId: string; reviewerId: string; action: string; reasonCategory: string;
        expectedVersion: number; subjectId: string | null;
      }) {
        const target = state.cases.find((entry) => entry.id === input.caseId);
        if (!target) throw new Error("no case");
        if (target.status !== "open") throw new ModerationConflictError("already decided");
        if (target.version !== input.expectedVersion) throw new ModerationConflictError("stale version");
        const decision = {
          id: nextId(),
          caseId: input.caseId,
          reviewerId: input.reviewerId,
          action: input.action,
          reasonCategory: input.reasonCategory,
          createdAt: new Date(now()).toISOString(),
          noticeSentAt: null as string | null,
          appealDeadline: null as string | null,
        };
        state.decisions.set(decision.id, decision);
        target.status = "decided";
        target.version += 1;
        let hold = null;
        if (input.action === "visibility_hold") {
          hold = { id: nextId(), caseId: input.caseId, targetType: target.targetType, targetId: target.targetId, active: true };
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
        if (!decision) throw new Error("no decision");
        const appeal = {
          id: nextId(),
          decisionId: input.decisionId,
          caseId: decision.caseId,
          subjectId: input.subjectId,
          status: "pending",
          createdAt: new Date(now()).toISOString(),
          resolvedAt: null as string | null,
          resolverId: null as string | null,
        };
        state.appeals.push(appeal);
        const target = state.cases.find((entry) => entry.id === decision.caseId);
        if (target) { target.status = "appealed"; target.version += 1; }
        return appeal;
      },
      async getModerationAppeal(input: { appealId: string }) {
        return state.appeals.find((entry) => entry.id === input.appealId) ?? null;
      },
      async resolveModerationAppeal(input: { appealId: string; resolverId: string; outcome: string }) {
        state.resolved.push({ appealId: input.appealId, outcome: input.outcome });
        const appeal = state.appeals.find((entry) => entry.id === input.appealId);
        if (!appeal) throw new Error("no appeal");
        if (appeal.status !== "pending") throw new ModerationConflictError("already resolved");
        appeal.status = input.outcome;
        appeal.resolverId = input.resolverId;
        appeal.resolvedAt = new Date(now()).toISOString();
        if (input.outcome === "reversed") {
          for (const hold of state.holds) if (hold.caseId === appeal.caseId) hold.active = false;
        }
        const target = state.cases.find((entry) => entry.id === appeal.caseId);
        if (target) { target.status = "closed"; target.version += 1; target.closedAt = new Date(now()).toISOString(); }
        return appeal;
      },
      async listActiveModerationHolds(input: { targetType: string }) {
        return state.holds.filter((hold) => hold.active && hold.targetType === input.targetType).map((hold) => hold.targetId);
      },
      async recordModerationAudit(input: { actorId: string; action: string }) {
        state.audit.push({ actorId: input.actorId, action: input.action });
        return { id: nextId(), actorId: input.actorId, action: input.action, caseId: null, createdAt: new Date(now()).toISOString() };
      },
      async listModerationAudit() { return []; },
      async purgeExpiredModerationRecords() { return { reports: 0, auditEntries: 0, holds: 0, cases: 0 }; },
    },
    notifications: {
      async createNotification(input: { userId: string; eventKey: string; payload: unknown }) {
        state.notifications.push(input);
        return input;
      },
    },
  };
  return { ports, state };
}

/** File a report, decide the case, and return the ids the caller needs. */
async function reportAndDecide(
  services: ReturnType<typeof createModerationServices>,
  options: { reporterId?: string; reviewerId?: string } = {},
) {
  const reporterId = options.reporterId ?? "reporter-1";
  const reviewerId = options.reviewerId ?? "reviewer-1";
  const receipt = await services.submitModerationReport({
    actorId: reporterId,
    targetType: "article",
    targetId: "article-1",
    reason: "harassment",
    idempotencyKey: `report-${reporterId}`,
  });
  const created = await services.decideModerationCase({
    actorId: reviewerId,
    caseId: receipt.caseId,
    action: "visibility_hold",
    reasonCategory: "harassment",
    expectedVersion: 1,
    idempotencyKey: `decide-${reviewerId}`,
  });
  return { receipt, created };
}

test("the administrator list is the whole authority, and it is per request", () => {
  assert.deepEqual([...moderationAdministrators(ENV)], ["reviewer-1", "reviewer-2"]);
  assert.deepEqual([...moderationAdministrators({ ADMIN_USER_IDS: " reviewer-1 , , " })], ["reviewer-1"]);
  assert.deepEqual([...moderationAdministrators(undefined)], []);
  assert.equal(moderationEnabled({ MODERATION_ENABLED: "true" }), true);
  assert.equal(moderationEnabled({ MODERATION_ENABLED: "1" }), true);
  assert.equal(moderationEnabled({ MODERATION_ENABLED: "maybe" }), false);
  assert.equal(moderationEnabled({}), false);
});

test("a reviewer may not decide a case they reported", async () => {
  const { ports } = fakePorts();
  const services = createModerationServices(ports, { env: ENV });
  const receipt = await services.submitModerationReport({
    actorId: "reviewer-1",
    targetType: "article",
    targetId: "article-1",
    reason: "harassment",
    idempotencyKey: "r1",
  });
  await assert.rejects(
    () => services.decideModerationCase({
      actorId: "reviewer-1",
      caseId: receipt.caseId,
      action: "no_action",
      reasonCategory: "no_action",
      expectedVersion: 1,
      idempotencyKey: "d1",
    }),
    (error: unknown) => error instanceof ModerationForbiddenError,
  );
});

test("a reviewer may not decide a case about their own content", async () => {
  const { ports } = fakePorts();
  const services = createModerationServices(ports, { env: ENV });
  // The fake gives an article case the subject `subject-1`; make the reviewer
  // that subject.
  const receipt = await services.submitModerationReport({
    actorId: "reporter-1",
    targetType: "article",
    targetId: "article-1",
    reason: "harassment",
    idempotencyKey: "r1",
  });
  const detail = await ports.moderation.getModerationCase({ caseId: receipt.caseId });
  detail!.case.subjectId = "reviewer-1";
  await assert.rejects(
    () => services.decideModerationCase({
      actorId: "reviewer-1",
      caseId: receipt.caseId,
      action: "no_action",
      reasonCategory: "no_action",
      expectedVersion: 1,
      idempotencyKey: "d1",
    }),
    (error: unknown) => error instanceof ModerationForbiddenError,
  );
});

test("the appeal window opens with the notice, not with the decision", async () => {
  const { ports, state } = fakePorts();
  const services = createModerationServices(ports, { env: ENV });
  const { created } = await reportAndDecide(services);

  // The subject was notified, and the notice carries the deadline.
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0]?.userId, "subject-1");
  const decision = state.decisions.get(created.decision.id);
  assert.ok(decision?.noticeSentAt);
  assert.ok(decision?.appealDeadline);

  // The subject's own view carries the same deadline, and says the appeal is
  // open.
  const notice = await services.readOwnModerationDecision({
    actorId: "subject-1",
    decisionId: created.decision.id,
  });
  assert.equal(notice?.appealable, true);
  assert.equal(notice?.appealDeadline, decision?.appealDeadline);
  // It carries no reporter identity and no report text.
  assert.equal(JSON.stringify(notice).includes("reporter-1"), false);
});

test("a decision whose notice failed has no appeal window", async () => {
  const { ports } = fakePorts();
  const failing = {
    ...ports,
    notifications: {
      async createNotification(): Promise<never> {
        throw new Error("the inbox is down");
      },
    },
  };
  const services = createModerationServices(failing, { env: ENV });
  const { created } = await reportAndDecide(services);
  const decision = await ports.moderation.getModerationDecision({ decisionId: created.decision.id });
  assert.equal(decision?.noticeSentAt, null, "no notice, no deadline");
  assert.equal(decision?.appealDeadline, null);
  await assert.rejects(
    () => services.appealModerationDecision({
      actorId: "subject-1",
      decisionId: created.decision.id,
      idempotencyKey: "a1",
    }),
    (error: unknown) => error instanceof ModerationConflictError,
  );
});

test("the reviewer who made the decision may not decide the appeal", async () => {
  const { ports } = fakePorts();
  const services = createModerationServices(ports, { env: ENV });
  const { created } = await reportAndDecide(services);
  const appeal = await services.appealModerationDecision({
    actorId: "subject-1",
    decisionId: created.decision.id,
    idempotencyKey: "a1",
  });
  await assert.rejects(
    () => services.resolveModerationAppeal({
      actorId: "reviewer-1",
      appealId: appeal.id,
      outcome: "upheld",
      idempotencyKey: "r1",
    }),
    (error: unknown) => error instanceof ModerationForbiddenError,
  );
  // The subject may not either.
  await assert.rejects(
    () => services.resolveModerationAppeal({
      actorId: "subject-1",
      appealId: appeal.id,
      outcome: "upheld",
      idempotencyKey: "r2",
    }),
    (error: unknown) => error instanceof ModerationForbiddenError,
  );
  // An independent administrator may.
  const resolved = await services.resolveModerationAppeal({
    actorId: "reviewer-2",
    appealId: appeal.id,
    outcome: "upheld",
    idempotencyKey: "r3",
  });
  assert.equal(resolved.status, "upheld");
});

test("a released hold is the store's transition, and the service does not touch the work", async () => {
  const { ports, state } = fakePorts();
  const services = createModerationServices(ports, { env: ENV });
  const { created } = await reportAndDecide(services);
  const appeal = await services.appealModerationDecision({
    actorId: "subject-1",
    decisionId: created.decision.id,
    idempotencyKey: "a1",
  });
  await services.resolveModerationAppeal({
    actorId: "reviewer-2",
    appealId: appeal.id,
    outcome: "reversed",
    idempotencyKey: "r1",
  });
  // The hold is gone, and the store is what released it.
  assert.deepEqual(state.holds.filter((hold) => hold.active), []);
  assert.equal(state.resolved.length, 1);
  assert.equal(state.resolved[0]?.outcome, "reversed");
  // The demotion of the work is the store's own step, in the same transaction
  // as the release: the service has no way to write to the content slice at
  // all, so it cannot publish the work for a moment or unpublish it without
  // a release. The store's half of the rule is proved in
  // `persistence/moderation-store-contract.test.ts`.
});

test("a held work cannot be published around, and an unheld one can", async () => {
  const { ports, state } = fakePorts();
  const services = createModerationServices(ports, { env: ENV });
  await reportAndDecide(services);
  await assert.rejects(
    () => services.assertArticlePublishable({ articleId: "article-1" }),
    (error: unknown) => error instanceof ModerationConflictError,
  );
  // Another work is not held.
  await services.assertArticlePublishable({ articleId: "article-2" });
});

test("moderation that is switched off never asks the database about holds", async () => {
  let asked = 0;
  const { ports } = fakePorts();
  const counting = {
    ...ports,
    moderation: {
      ...ports.moderation,
      async listActiveModerationHolds(input: { targetType: string }) {
        asked += 1;
        return await ports.moderation.listActiveModerationHolds(input);
      },
    },
  };
  const services = createModerationServices(counting, { env: { MODERATION_ENABLED: "false" } });
  assert.deepEqual(await services.listHeldModerationTargets({ targetType: "article" }), []);
  assert.equal(asked, 0);
  await services.assertArticlePublishable({ articleId: "article-1" });
  assert.equal(asked, 0);
});

test("notice timestamp and appeal deadline share a single clock read under a stepping clock", async () => {
  let tick = 1_700_000_000_000;
  const steppingClock = () => {
    const current = tick;
    tick += 1_000;
    return current;
  };
  const { ports } = fakePorts();
  const services = createModerationServices(ports, { env: ENV, now: steppingClock });
  const { created } = await reportAndDecide(services);
  const notice = await services.readOwnModerationDecision({ actorId: "subject-1", decisionId: created.decision.id });
  assert.ok(notice?.noticeSentAt);
  assert.ok(notice?.appealDeadline);
  const deltaMs = Date.parse(notice.appealDeadline) - Date.parse(notice.noticeSentAt);
  assert.equal(deltaMs, MODERATION_APPEAL_WINDOW_DAYS * MODERATION_DAY_MS);
});

test("appeal is refused at the exact deadline timestamp matching readOwnModerationDecision.appealable", async () => {
  let nowMs = 1_700_000_000_000;
  const { ports } = fakePorts();
  const services = createModerationServices(ports, { env: ENV, now: () => nowMs });
  const { created } = await reportAndDecide(services);
  const before = await services.readOwnModerationDecision({ actorId: "subject-1", decisionId: created.decision.id });
  assert.equal(before?.appealable, true);
  assert.ok(before?.appealDeadline);

  nowMs = Date.parse(before.appealDeadline);
  const atDeadline = await services.readOwnModerationDecision({ actorId: "subject-1", decisionId: created.decision.id });
  assert.equal(atDeadline?.appealable, false);

  await assert.rejects(
    () => services.appealModerationDecision({
      actorId: "subject-1",
      decisionId: created.decision.id,
      idempotencyKey: "at-deadline-key",
    }),
    (error: unknown) => error instanceof ModerationConflictError,
  );
});

test("a reporter who is also an administrator cannot resolve an appeal on their own report", async () => {
  const { ports } = fakePorts();
  const services = createModerationServices(ports, {
    env: { MODERATION_ENABLED: "true", ADMIN_USER_IDS: "reporter-1,reviewer-1" },
  });
  const { created } = await reportAndDecide(services);
  const appeal = await services.appealModerationDecision({
    actorId: "subject-1",
    decisionId: created.decision.id,
    idempotencyKey: "appeal-reporter-conflict",
  });
  await assert.rejects(
    () => services.resolveModerationAppeal({
      actorId: "reporter-1",
      appealId: appeal.id,
      outcome: "upheld",
      idempotencyKey: "resolve-reporter-conflict",
    }),
    (error: unknown) => error instanceof ModerationForbiddenError,
  );
});

test("blank Idempotency-Key fails closed across report, appeal, and resolution", async () => {
  const { ports } = fakePorts();
  const services = createModerationServices(ports, { env: ENV });
  await assert.rejects(
    () => services.submitModerationReport({
      actorId: "reporter-1",
      targetType: "article",
      targetId: "article-1",
      reason: "spam",
      idempotencyKey: "   ",
    }),
    (error: unknown) => error instanceof ModerationInputError,
  );
  const { created } = await reportAndDecide(services);
  await assert.rejects(
    () => services.appealModerationDecision({
      actorId: "subject-1",
      decisionId: created.decision.id,
      idempotencyKey: "",
    }),
    (error: unknown) => error instanceof ModerationInputError,
  );
  const appeal = await services.appealModerationDecision({
    actorId: "subject-1",
    decisionId: created.decision.id,
    idempotencyKey: "valid-appeal-key",
  });
  await assert.rejects(
    () => services.resolveModerationAppeal({
      actorId: "reviewer-2",
      appealId: appeal.id,
      outcome: "upheld",
      idempotencyKey: "  ",
    }),
    (error: unknown) => error instanceof ModerationInputError,
  );
});

test("disabled moderation fails closed on every mutation and admin read route", async () => {
  const { ports } = fakePorts();
  const services = createModerationServices(ports, { env: { MODERATION_ENABLED: "false", ADMIN_USER_IDS: "reviewer-1" } });
  await assert.rejects(
    () => services.submitModerationReport({
      actorId: "reporter-1",
      targetType: "article",
      targetId: "article-1",
      reason: "spam",
      idempotencyKey: "k1",
    }),
    (error: unknown) => error instanceof ModerationUnavailableError,
  );
  await assert.rejects(
    () => services.listModerationQueue({ actorId: "reviewer-1", limit: 10, offset: 0 }),
    (error: unknown) => error instanceof ModerationUnavailableError,
  );
  await assert.rejects(
    () => services.readModerationCase({ actorId: "reviewer-1", caseId: "case-1" }),
    (error: unknown) => error instanceof ModerationUnavailableError,
  );
  await assert.rejects(
    () => services.readModerationAudit({ actorId: "reviewer-1", caseId: "case-1" }),
    (error: unknown) => error instanceof ModerationUnavailableError,
  );
  await assert.rejects(
    () => services.purgeModerationRecords({ now: new Date().toISOString() }),
    (error: unknown) => error instanceof ModerationUnavailableError,
  );
});
