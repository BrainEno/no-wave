import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { GovernanceRuntimeService } from "../application/governance-service.ts";
import { ModerationConflictError, ModerationForbiddenError } from "../domain/errors.ts";
import { GOVERNANCE_DAY_MS } from "../domain/governance-policy.ts";
import {
  createPostgresGovernanceStore,
  createSqliteGovernanceStore,
  type GovernanceStore,
} from "./governance-store.ts";
import type { PgDatabase } from "./postgres-driver.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";

interface GovernanceHarness {
  readonly engine: "sqlite" | "postgres";
  readonly store: GovernanceStore;
  seedUser(id: string): Promise<void>;
  seedPublishedArticle(articleId: string, authorId: string): Promise<void>;
  getArticleState(
    articleId: string,
  ): Promise<{ status: string; publishedAt: string | null } | null>;
  seedCase(input: {
    id: string;
    status: "open" | "decided" | "appealed" | "closed";
    version?: number;
    targetType: "article" | "comment" | "user";
    targetId: string;
    subjectId: string;
    createdAt: number;
    updatedAt?: number;
  }): Promise<void>;
  seedReport(input: {
    id: string;
    caseId: string;
    reporterId: string;
    targetType: "article" | "comment" | "user";
    targetId: string;
    reason: string;
    note: string;
    createdAt: number;
  }): Promise<void>;
  seedDecision(input: {
    id: string;
    caseId: string;
    reviewerId: string;
    action: "no_action" | "visibility_hold";
    reasonCategory: string;
    noticeSentAt: number;
    appealDeadline: number;
    createdAt: number;
  }): Promise<void>;
  seedHold(input: {
    id: string;
    caseId: string;
    targetType: "article" | "comment" | "user";
    targetId: string;
    active: 0 | 1;
    createdAt: number;
    releasedAt?: number | null;
  }): Promise<void>;
  seedAppeal(input: {
    id: string;
    decisionId: string;
    caseId: string;
    subjectId: string;
    status: "pending" | "upheld" | "reversed";
    note: string;
    createdAt: number;
    resolvedAt?: number | null;
    reviewerId?: string | null;
  }): Promise<void>;
  countReassessments(holdId: string): Promise<number>;
  countAuditByAction(action: string): Promise<number>;
  getEscalationCaseId(escalationId: string): Promise<string | null | undefined>;
  deleteHoldRaw(holdId: string): Promise<void>;
  deleteCaseRaw(caseId: string): Promise<void>;
  cleanup(): Promise<void>;
}

async function createSqliteHarness(): Promise<GovernanceHarness> {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteGovernanceStore(db);
  const nowIso = new Date(Date.UTC(2026, 0, 1)).toISOString();

  return {
    engine: "sqlite",
    store,
    async seedUser(id) {
      db.prepare(
        `INSERT OR IGNORE INTO user_profiles (user_id, created_at, updated_at)
         VALUES (?, ?, ?)`,
      ).run(id, nowIso, nowIso);
    },
    async seedPublishedArticle(articleId, authorId) {
      db.prepare(
        `INSERT INTO articles (id, author_id, slug, work_type, status, published_at, created_at, updated_at)
         VALUES (?, ?, ?, 'other', 'published', ?, ?, ?)`,
      ).run(articleId, authorId, `slug-${articleId.slice(0, 8)}`, nowIso, nowIso, nowIso);
    },
    async getArticleState(articleId) {
      const row = db
        .prepare("SELECT status, published_at FROM articles WHERE id = ?")
        .get(articleId) as { status: string; published_at: string | null } | undefined;
      if (!row) return null;
      return { status: row.status, publishedAt: row.published_at };
    },
    async seedCase(input) {
      db.prepare(
        `INSERT INTO moderation_cases (id, status, version, target_type, target_id, subject_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.status,
        input.version ?? 1,
        input.targetType,
        input.targetId,
        input.subjectId,
        input.createdAt,
        input.updatedAt ?? input.createdAt,
      );
    },
    async seedReport(input) {
      const hash = randomUUID().replaceAll("-", "").padEnd(64, "a");
      db.prepare(
        `INSERT INTO moderation_reports (id, case_id, reporter_id, target_type, target_id, reason, note, idempotency_key_hash, request_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.caseId,
        input.reporterId,
        input.targetType,
        input.targetId,
        input.reason,
        input.note,
        hash,
        hash,
        input.createdAt,
      );
    },
    async seedDecision(input) {
      const hash = randomUUID().replaceAll("-", "").padEnd(64, "b");
      db.prepare(
        `INSERT INTO moderation_decisions (id, case_id, reviewer_id, action, reason_category, notice_sent_at, appeal_deadline, idempotency_key_hash, request_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.caseId,
        input.reviewerId,
        input.action,
        input.reasonCategory,
        input.noticeSentAt,
        input.appealDeadline,
        hash,
        hash,
        input.createdAt,
      );
    },
    async seedHold(input) {
      db.prepare(
        `INSERT INTO moderation_holds (id, case_id, target_type, target_id, active, created_at, released_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.caseId,
        input.targetType,
        input.targetId,
        input.active,
        input.createdAt,
        input.releasedAt ?? null,
      );
    },
    async seedAppeal(input) {
      const hash = randomUUID().replaceAll("-", "").padEnd(64, "c");
      const resolvedAt = input.status === "pending" ? null : (input.resolvedAt ?? input.createdAt + 1000);
      db.prepare(
        `INSERT INTO moderation_appeals (id, decision_id, case_id, subject_id, status, note, resolved_at, idempotency_key_hash, request_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.decisionId,
        input.caseId,
        input.subjectId,
        input.status,
        input.note,
        resolvedAt,
        hash,
        hash,
        input.createdAt,
      );
    },
    async countReassessments(holdId) {
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM governance_hold_reassessments WHERE hold_id = ?")
        .get(holdId) as { cnt: number };
      return Number(row.cnt);
    },
    async countAuditByAction(action) {
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM moderation_audit WHERE action = ?")
        .get(action) as { cnt: number };
      return Number(row.cnt);
    },
    async getEscalationCaseId(escalationId) {
      const row = db
        .prepare("SELECT case_id FROM governance_escalations WHERE id = ?")
        .get(escalationId) as { case_id: string | null } | undefined;
      if (!row) return undefined;
      return row.case_id;
    },
    async deleteHoldRaw(holdId) {
      db.prepare("DELETE FROM moderation_holds WHERE id = ?").run(holdId);
    },
    async deleteCaseRaw(caseId) {
      db.prepare("DELETE FROM moderation_cases WHERE id = ?").run(caseId);
    },
    async cleanup() {
      db.close();
    },
  };
}

function createPostgresHarness(pg: PgDatabase): GovernanceHarness {
  const store = createPostgresGovernanceStore(pg);
  const nowIso = new Date(Date.UTC(2026, 0, 1)).toISOString();

  return {
    engine: "postgres",
    store,
    async seedUser() {
      // PostgreSQL moderation tables reference logical text user IDs without requiring user_profiles rows.
    },
    async seedPublishedArticle(articleId, authorId) {
      await pg.unsafe(
        `INSERT INTO articles (id, author_id, slug, status, published_at, created_at, updated_at)
         VALUES ($1, $2, $3, 'published', $4, $4, $4)`,
        [articleId, authorId, `slug-${articleId.slice(0, 8)}`, nowIso],
      );
    },
    async getArticleState(articleId) {
      const rows = await pg.unsafe(
        "SELECT status, published_at FROM articles WHERE id::text = $1",
        [articleId],
      );
      if (rows.length === 0) return null;
      return {
        status: String(rows[0]!.status),
        publishedAt: rows[0]!.published_at == null ? null : String(rows[0]!.published_at),
      };
    },
    async seedCase(input) {
      await pg.unsafe(
        `INSERT INTO moderation_cases (id, status, version, target_type, target_id, subject_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          input.id,
          input.status,
          input.version ?? 1,
          input.targetType,
          input.targetId,
          input.subjectId,
          input.createdAt,
          input.updatedAt ?? input.createdAt,
        ],
      );
    },
    async seedReport(input) {
      const hash = randomUUID().replaceAll("-", "").padEnd(64, "a");
      await pg.unsafe(
        `INSERT INTO moderation_reports (id, case_id, reporter_id, target_type, target_id, reason, note, idempotency_key_hash, request_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          input.id,
          input.caseId,
          input.reporterId,
          input.targetType,
          input.targetId,
          input.reason,
          input.note,
          hash,
          hash,
          input.createdAt,
        ],
      );
    },
    async seedDecision(input) {
      const hash = randomUUID().replaceAll("-", "").padEnd(64, "b");
      await pg.unsafe(
        `INSERT INTO moderation_decisions (id, case_id, reviewer_id, action, reason_category, notice_sent_at, appeal_deadline, idempotency_key_hash, request_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          input.id,
          input.caseId,
          input.reviewerId,
          input.action,
          input.reasonCategory,
          input.noticeSentAt,
          input.appealDeadline,
          hash,
          hash,
          input.createdAt,
        ],
      );
    },
    async seedHold(input) {
      await pg.unsafe(
        `INSERT INTO moderation_holds (id, case_id, target_type, target_id, active, created_at, released_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.id,
          input.caseId,
          input.targetType,
          input.targetId,
          input.active,
          input.createdAt,
          input.releasedAt ?? null,
        ],
      );
    },
    async seedAppeal(input) {
      const hash = randomUUID().replaceAll("-", "").padEnd(64, "c");
      const resolvedAt = input.status === "pending" ? null : (input.resolvedAt ?? input.createdAt + 1000);
      await pg.unsafe(
        `INSERT INTO moderation_appeals (id, decision_id, case_id, subject_id, status, note, resolved_at, idempotency_key_hash, request_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          input.id,
          input.decisionId,
          input.caseId,
          input.subjectId,
          input.status,
          input.note,
          resolvedAt,
          hash,
          hash,
          input.createdAt,
        ],
      );
    },
    async countReassessments(holdId) {
      const rows = await pg.unsafe(
        "SELECT COUNT(*) AS cnt FROM governance_hold_reassessments WHERE hold_id = $1",
        [holdId],
      );
      return Number(rows[0]?.cnt ?? 0);
    },
    async countAuditByAction(action) {
      const rows = await pg.unsafe(
        "SELECT COUNT(*) AS cnt FROM moderation_audit WHERE action = $1",
        [action],
      );
      return Number(rows[0]?.cnt ?? 0);
    },
    async getEscalationCaseId(escalationId) {
      const rows = await pg.unsafe(
        "SELECT case_id FROM governance_escalations WHERE id = $1",
        [escalationId],
      );
      if (rows.length === 0) return undefined;
      return rows[0]!.case_id == null ? null : String(rows[0]!.case_id);
    },
    async deleteHoldRaw(holdId) {
      await pg.unsafe("DELETE FROM moderation_holds WHERE id = $1", [holdId]);
    },
    async deleteCaseRaw(caseId) {
      await pg.unsafe("DELETE FROM moderation_cases WHERE id = $1", [caseId]);
    },
    async cleanup() {
      await pg.unsafe("DELETE FROM governance_hold_reassessments");
      await pg.unsafe("DELETE FROM governance_escalations");
      await pg.unsafe("DELETE FROM governance_transparency_snapshots");
      await pg.unsafe("DELETE FROM governance_policies");
      await pg.unsafe("DELETE FROM moderation_audit");
      await pg.unsafe("DELETE FROM moderation_appeals");
      await pg.unsafe("DELETE FROM moderation_holds");
      await pg.unsafe("DELETE FROM moderation_decisions");
      await pg.unsafe("DELETE FROM moderation_reports");
      await pg.unsafe("DELETE FROM moderation_cases");
      await pg.unsafe("DELETE FROM articles");
    },
  };
}

async function runLifecycleAndSqlContract(h: GovernanceHarness): Promise<void> {
  await h.seedUser("author-1");
  await h.seedUser("reporter-1");
  await h.seedUser("admin-1");
  await h.seedUser("admin-2");

  const baseTime = Date.UTC(2026, 0, 1, 0, 0, 0);
  let currentTime = baseTime;
  const service = new GovernanceRuntimeService({
    store: h.store,
    now: () => currentTime,
  });
  const env: NodeJS.ProcessEnv = {
    MODERATION_ENABLED: "true",
    ADMIN_USER_IDS: "admin-1,admin-2",
  };

  // 0. Empty database transparency metrics
  const emptyMetrics = await h.store.computeTransparencyMetrics({
    periodStartMs: null,
    periodEndMs: null,
  });
  assert.equal(emptyMetrics.totalReports, 0);
  assert.equal(emptyMetrics.totalCases, 0);
  assert.equal(emptyMetrics.decisionsTotal, 0);
  assert.equal(emptyMetrics.holdRatePercent, 0);
  assert.equal(emptyMetrics.appealReversalRatePercent, 0);
  assert.equal(emptyMetrics.medianDecisionHours, null);
  assert.equal(emptyMetrics.openEscalations, 0);

  // Seed Case 1: Decided with active visibility_hold on articleId + 2 appeals to verify no JOIN fan-out!
  const articleId = randomUUID();
  await h.seedPublishedArticle(articleId, "author-1");

  const case1 = randomUUID();
  const report1 = randomUUID();
  const decision1 = randomUUID();
  const hold1 = randomUUID();
  const appeal1 = randomUUID();

  await h.seedCase({
    id: case1,
    status: "appealed",
    version: 2,
    targetType: "article",
    targetId: articleId,
    subjectId: "author-1",
    createdAt: baseTime,
    updatedAt: baseTime + 3600_000,
  });
  await h.seedReport({
    id: report1,
    caseId: case1,
    reporterId: "reporter-1",
    targetType: "article",
    targetId: articleId,
    reason: "copyright_or_privacy",
    note: "Copied chapter 2",
    createdAt: baseTime,
  });
  await h.seedDecision({
    id: decision1,
    caseId: case1,
    reviewerId: "admin-1",
    action: "visibility_hold",
    reasonCategory: "privacy_or_copyright",
    noticeSentAt: baseTime + 3600_000,
    appealDeadline: baseTime + 30 * GOVERNANCE_DAY_MS,
    createdAt: baseTime + 3600_000,
  });
  await h.seedHold({
    id: hold1,
    caseId: case1,
    targetType: "article",
    targetId: articleId,
    active: 1,
    createdAt: baseTime + 3600_000,
  });
  await h.seedAppeal({
    id: appeal1,
    decisionId: decision1,
    caseId: case1,
    subjectId: "author-1",
    status: "pending",
    note: "I own the rights",
    createdAt: baseTime + 7200_000,
  });

  // Seed Case 2: Open case aged > 180 days
  const case2 = randomUUID();
  await h.seedCase({
    id: case2,
    status: "open",
    targetType: "comment",
    targetId: "comment-99",
    subjectId: "author-1",
    createdAt: baseTime,
  });
  await h.seedReport({
    id: randomUUID(),
    caseId: case2,
    reporterId: "reporter-1",
    targetType: "comment",
    targetId: "comment-99",
    reason: "spam",
    note: "Link farm",
    createdAt: baseTime,
  });

  // 1. Self-service portals + multi-hold/multi-appeal deduplication
  const myDecisions = await service.listMyModerationDecisions({
    actorId: "author-1",
    env,
  });
  assert.equal(
    myDecisions.length,
    1,
    `${h.engine}: multi-hold + multi-appeal must not fan out duplicate decision rows`,
  );
  assert.equal(myDecisions[0]!.decisionId, decision1);
  assert.equal(myDecisions[0]!.holdActive, true);
  assert.equal(myDecisions[0]!.appealStatus, "pending");

  const myReportsPage1 = await service.listMyModerationReports({
    actorId: "reporter-1",
    env,
    limit: 1,
    offset: 0,
  });
  const myReportsPage2 = await service.listMyModerationReports({
    actorId: "reporter-1",
    env,
    limit: 1,
    offset: 1,
  });
  assert.equal(myReportsPage1.length, 1);
  assert.equal(myReportsPage2.length, 1);
  assert.notEqual(myReportsPage1[0]!.reportId, myReportsPage2[0]!.reportId);

  // 2. Advance clock 185 days & sweep with single-admin env
  currentTime = baseTime + 185 * GOVERNANCE_DAY_MS;
  const singleAdminEnv: NodeJS.ProcessEnv = {
    MODERATION_ENABLED: "true",
    ADMIN_USER_IDS: "admin-1",
  };
  const sweep1 = await service.triggerEscalationSweep({
    actorId: "admin-1",
    env: singleAdminEnv,
  });
  assert.equal(sweep1.createdCount, 3);
  const sweep2 = await service.triggerEscalationSweep({
    actorId: "admin-1",
    env: singleAdminEnv,
  });
  assert.equal(sweep2.createdCount, 0);
  assert.equal(sweep2.totalOpen, 3);

  const escalations = await service.listEscalations({ actorId: "admin-1", env: singleAdminEnv });
  const kinds = new Set(escalations.map((e) => e.kind));
  assert.ok(kinds.has("case_180d_overdue"));
  assert.ok(kinds.has("appeal_no_independent_reviewer"));
  assert.ok(kinds.has("hold_reassessment_due"));

  // Acknowledge -> Resolve -> Terminal-state conflict protection
  const overdueEsc = escalations.find((e) => e.kind === "case_180d_overdue")!;
  const acked = await service.updateEscalationStatus({
    actorId: "admin-1",
    env,
    escalationId: overdueEsc.id,
    status: "acknowledged",
  });
  assert.equal(acked.status, "acknowledged");
  const resolved = await service.updateEscalationStatus({
    actorId: "admin-2",
    env,
    escalationId: overdueEsc.id,
    status: "resolved",
    note: "Assigned to second reviewer for immediate disposition",
  });
  assert.equal(resolved.status, "resolved");
  await assert.rejects(
    () =>
      service.updateEscalationStatus({
        actorId: "admin-1",
        env,
        escalationId: overdueEsc.id,
        status: "acknowledged",
      }),
    ModerationConflictError,
  );

  // 3. COI enforcement: subject, reporter, AND original reviewer (when 2+ admins exist)
  await assert.rejects(
    () =>
      service.reassessHold({
        actorId: "author-1",
        env: { MODERATION_ENABLED: "true", ADMIN_USER_IDS: "author-1,admin-1,admin-2" },
        holdId: hold1,
        outcome: "released",
        rationale: "Trying to release my own hold",
        idempotencyKey: "coi-subject",
      }),
    ModerationForbiddenError,
  );
  await assert.rejects(
    () =>
      service.reassessHold({
        actorId: "reporter-1",
        env: { MODERATION_ENABLED: "true", ADMIN_USER_IDS: "reporter-1,admin-1,admin-2" },
        holdId: hold1,
        outcome: "released",
        rationale: "Reporter trying to reassess hold",
        idempotencyKey: "coi-reporter",
      }),
    ModerationForbiddenError,
  );
  await assert.rejects(
    () =>
      service.reassessHold({
        actorId: "admin-1",
        env,
        holdId: hold1,
        outcome: "renewed",
        rationale: "Original reviewer trying to reassess when admin-2 is available",
        nextReviewDays: 30,
        idempotencyKey: "coi-original-reviewer",
      }),
    ModerationForbiddenError,
  );

  // Renew + idempotent replay + payload-mismatch 409
  const renewed = await service.reassessHold({
    actorId: "admin-2",
    env,
    holdId: hold1,
    outcome: "renewed",
    rationale: "Awaiting proof of print journal publication date.",
    nextReviewDays: 30,
    idempotencyKey: "reassess-renew-1",
  });
  assert.equal(renewed.outcome, "renewed");
  assert.equal(renewed.holdReleased, false);
  assert.equal(renewed.idempotentReplay, false);

  const replayed = await service.reassessHold({
    actorId: "admin-2",
    env,
    holdId: hold1,
    outcome: "renewed",
    rationale: "Awaiting proof of print journal publication date.",
    nextReviewDays: 30,
    idempotencyKey: "reassess-renew-1",
  });
  assert.equal(replayed.idempotentReplay, true);
  assert.equal(replayed.id, renewed.id);

  await assert.rejects(
    () =>
      service.reassessHold({
        actorId: "admin-2",
        env,
        holdId: hold1,
        outcome: "released",
        rationale: "Different payload with same idempotency key must conflict.",
        idempotencyKey: "reassess-renew-1",
      }),
    ModerationConflictError,
  );

  // Release + article draft demotion (tests PG articles.id::text = $2 cast!)
  const released = await service.reassessHold({
    actorId: "admin-2",
    env,
    holdId: hold1,
    outcome: "released",
    rationale: "Authorship verified by publisher letter; releasing hold to draft.",
    idempotencyKey: "reassess-release-1",
  });
  assert.equal(released.holdReleased, true);
  assert.equal(released.articleDemotedToDraft, true);

  const articleState = await h.getArticleState(articleId);
  assert.equal(articleState?.status, "draft");
  assert.equal(articleState?.publishedAt, null);

  // Reassessing an already-released hold with a new key fails with 409
  await assert.rejects(
    () =>
      service.reassessHold({
        actorId: "admin-2",
        env,
        holdId: hold1,
        outcome: "released",
        rationale: "Second release attempt on already released hold.",
        idempotencyKey: "reassess-release-2",
      }),
    ModerationConflictError,
  );

  // 4. Policy version publishing (sequential v1 -> v2)
  const policyV1 = await service.publishPolicyVersion({
    actorId: "admin-2",
    env,
    body: {
      holdReassessmentIntervalDays: 60,
      caseSlaWarningDays: 10,
      caseEscalationDays: 120,
      rubricSummary: "无浪潮治理策略 v1：60 天复评与 120 天强制升级。",
    },
  });
  assert.equal(policyV1.version, 1);
  const policyV2 = await service.publishPolicyVersion({
    actorId: "admin-1",
    env,
    body: {
      holdReassessmentIntervalDays: 45,
      rubricSummary: "无浪潮治理策略 v2：缩短复评周期至 45 天。",
    },
  });
  assert.equal(policyV2.version, 2);

  // 5. Bounded time-window transparency snapshot isolation & duplicate rejection
  const futureCase = randomUUID();
  const futureTs = currentTime + 60 * GOVERNANCE_DAY_MS;
  await h.seedCase({
    id: futureCase,
    status: "open",
    targetType: "comment",
    targetId: "comment-future",
    subjectId: "author-1",
    createdAt: futureTs,
  });
  await h.seedReport({
    id: randomUUID(),
    caseId: futureCase,
    reporterId: "reporter-1",
    targetType: "comment",
    targetId: "comment-future",
    reason: "spam",
    note: "Outside snapshot window",
    createdAt: futureTs,
  });

  const snapshot = await service.publishTransparencySnapshot({
    actorId: "admin-2",
    env,
    periodLabel: "2026-H1",
    periodStart: new Date(baseTime).toISOString(),
    periodEnd: new Date(currentTime).toISOString(),
  });
  assert.equal(snapshot.periodLabel, "2026-H1");
  assert.equal(snapshot.metrics.totalReports, 2, "must exclude future out-of-window report");
  assert.equal(snapshot.metrics.totalCases, 2, "must exclude future out-of-window case");
  assert.equal(snapshot.metrics.releasedHolds, 1);
  assert.equal(snapshot.metrics.holdReassessmentsTotal, 2);

  // Duplicate snapshot periodLabel rejected with 409
  await assert.rejects(
    () =>
      service.publishTransparencySnapshot({
        actorId: "admin-2",
        env,
        periodLabel: "2026-H1",
        periodStart: new Date(baseTime).toISOString(),
        periodEnd: new Date(currentTime).toISOString(),
      }),
    ModerationConflictError,
  );

  // 6. Foreign-key retention invariants
  // 6a. Deleting hold1 referenced by governance_hold_reassessments MUST fail (ON DELETE RESTRICT)
  await assert.rejects(() => h.deleteHoldRaw(hold1));

  // 6b. Deleting case2 referenced by governance_escalations MUST succeed and preserve escalation with case_id = NULL
  await h.deleteCaseRaw(case2);
  const escCaseIdAfterDelete = await h.getEscalationCaseId(overdueEsc.id);
  assert.equal(
    escCaseIdAfterDelete,
    null,
    `${h.engine}: escalation record must be retained with case_id = NULL when case is deleted`,
  );

  // 7. Zero-PII verification on serialized public report
  const publicReport = await service.getPublicTransparencyReport(env);
  const serialized = JSON.stringify(publicReport);
  for (const forbidden of ["author-1", "reporter-1", "admin-1", "admin-2", case1, case2, "Copied chapter 2"]) {
    assert.equal(
      serialized.includes(forbidden),
      false,
      `${h.engine}: public transparency report must not leak ${forbidden}`,
    );
  }
}

async function runConcurrencyContract(h: GovernanceHarness): Promise<void> {
  await h.seedUser("author-c");
  await h.seedUser("reporter-c");
  await h.seedUser("admin-c1");
  await h.seedUser("admin-c2");
  await h.seedUser("admin-c3");

  const baseTime = Date.UTC(2026, 2, 1, 0, 0, 0);
  const currentTime = baseTime + 200 * GOVERNANCE_DAY_MS;
  const service = new GovernanceRuntimeService({
    store: h.store,
    now: () => currentTime,
  });
  const env: NodeJS.ProcessEnv = {
    MODERATION_ENABLED: "true",
    ADMIN_USER_IDS: "admin-c1,admin-c2,admin-c3",
  };

  const articleId = randomUUID();
  await h.seedPublishedArticle(articleId, "author-c");

  const caseId = randomUUID();
  const decisionId = randomUUID();
  const holdId = randomUUID();
  await h.seedCase({
    id: caseId,
    status: "decided",
    targetType: "article",
    targetId: articleId,
    subjectId: "author-c",
    createdAt: baseTime,
  });
  await h.seedDecision({
    id: decisionId,
    caseId,
    reviewerId: "admin-c1",
    action: "visibility_hold",
    reasonCategory: "spam",
    noticeSentAt: baseTime + 1000,
    appealDeadline: baseTime + 30 * GOVERNANCE_DAY_MS,
    createdAt: baseTime + 1000,
  });
  await h.seedHold({
    id: holdId,
    caseId,
    targetType: "article",
    targetId: articleId,
    active: 1,
    createdAt: baseTime + 1000,
  });

  // 1. Concurrent identical Idempotency-Key race (5 parallel renew requests)
  const renewResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      service.reassessHold({
        actorId: "admin-c2",
        env,
        holdId,
        outcome: "renewed",
        rationale: "Concurrent idempotency verification rationale.",
        nextReviewDays: 30,
        idempotencyKey: "concurrent-same-key",
      }),
    ),
  );
  const uniqueIds = new Set(renewResults.map((r) => r.id));
  assert.equal(uniqueIds.size, 1, `${h.engine}: all 5 concurrent retries must return one reassessment id`);
  assert.equal(
    renewResults.filter((r) => !r.idempotentReplay).length,
    1,
    `${h.engine}: exactly 1 concurrent request should create the reassessment`,
  );
  assert.equal(
    renewResults.filter((r) => r.idempotentReplay).length,
    4,
    `${h.engine}: remaining 4 concurrent requests should replay`,
  );
  assert.equal(await h.countReassessments(holdId), 1);

  // 2. Concurrent release race by two independent admins with distinct keys
  const releaseOutcomes = await Promise.allSettled([
    service.reassessHold({
      actorId: "admin-c2",
      env,
      holdId,
      outcome: "released",
      rationale: "Admin C2 releasing hold concurrently.",
      idempotencyKey: "release-race-c2",
    }),
    service.reassessHold({
      actorId: "admin-c3",
      env,
      holdId,
      outcome: "released",
      rationale: "Admin C3 releasing hold concurrently.",
      idempotencyKey: "release-race-c3",
    }),
  ]);
  const fulfilled = releaseOutcomes.filter((r) => r.status === "fulfilled");
  const rejected = releaseOutcomes.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1, `${h.engine}: exactly one admin may release an active hold`);
  assert.equal(rejected.length, 1, `${h.engine}: second concurrent release must fail with conflict`);
  assert.ok(rejected[0]!.reason instanceof ModerationConflictError);
  assert.equal(await h.countReassessments(holdId), 2);
  assert.equal(await h.countAuditByAction("hold.reassess.released"), 1);

  // 3. Concurrent escalation sweep race (5 parallel sweeps on overdue open case)
  const openCaseId = randomUUID();
  await h.seedCase({
    id: openCaseId,
    status: "open",
    targetType: "comment",
    targetId: "comment-race",
    subjectId: "author-c",
    createdAt: baseTime,
  });
  const sweepResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      service.triggerEscalationSweep({
        actorId: "admin-c2",
        env,
      }),
    ),
  );
  const totalCreated = sweepResults.reduce((acc, s) => acc + s.createdCount, 0);
  assert.equal(totalCreated, 1, `${h.engine}: 5 concurrent sweeps must create exactly 1 escalation`);

  // 4. Concurrent escalation resolution race (4 parallel resolve calls)
  const openEscalations = await service.listEscalations({
    actorId: "admin-c2",
    env,
    status: "open",
  });
  assert.equal(openEscalations.length, 1);
  const escId = openEscalations[0]!.id;
  const resolveOutcomes = await Promise.allSettled(
    Array.from({ length: 4 }, (_, i) =>
      service.updateEscalationStatus({
        actorId: i % 2 === 0 ? "admin-c2" : "admin-c3",
        env,
        escalationId: escId,
        status: "resolved",
        note: `Concurrent resolve attempt ${i}`,
      }),
    ),
  );
  assert.equal(
    resolveOutcomes.filter((r) => r.status === "fulfilled").length,
    1,
    `${h.engine}: exactly one concurrent resolve may succeed`,
  );
  assert.equal(
    resolveOutcomes.filter((r) => r.status === "rejected").length,
    3,
    `${h.engine}: remaining concurrent resolves must fail with conflict`,
  );
  assert.equal(await h.countAuditByAction("escalation.resolved"), 1);
}

test("GovernanceStore SQLite contract: lifecycle, SQL deduplication, COI, FK retention, and zero-PII", async () => {
  const h = await createSqliteHarness();
  try {
    await runLifecycleAndSqlContract(h);
  } finally {
    await h.cleanup();
  }
});

test("GovernanceStore SQLite contract: concurrency, idempotency race, and transaction atomicity", async () => {
  const h = await createSqliteHarness();
  try {
    await runConcurrencyContract(h);
  } finally {
    await h.cleanup();
  }
});

test(
  "GovernanceStore PostgreSQL contract: lifecycle, SQL deduplication, COI, FK retention, and zero-PII",
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      "Set TEST_DATABASE_URL to run PostgreSQL governance store integration tests.",
  },
  async () => {
    const { createIsolatedPostgresTestSchema } = await import(
      "./test-support/isolated-postgres-schema.ts"
    );
    const isolated = await createIsolatedPostgresTestSchema(process.env.TEST_DATABASE_URL!);
    const h = createPostgresHarness(isolated.sql);
    try {
      await runLifecycleAndSqlContract(h);
    } finally {
      await h.cleanup();
      await isolated.cleanup();
    }
  },
);

test(
  "GovernanceStore PostgreSQL contract: concurrency, idempotency race, and transaction atomicity",
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      "Set TEST_DATABASE_URL to run PostgreSQL governance store concurrency tests.",
  },
  async () => {
    const { createIsolatedPostgresTestSchema } = await import(
      "./test-support/isolated-postgres-schema.ts"
    );
    const isolated = await createIsolatedPostgresTestSchema(process.env.TEST_DATABASE_URL!);
    const h = createPostgresHarness(isolated.sql);
    try {
      await runConcurrencyContract(h);
    } finally {
      await h.cleanup();
      await isolated.cleanup();
    }
  },
);
