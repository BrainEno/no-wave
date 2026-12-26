import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { GovernanceRuntimeService } from "../application/governance-service.ts";
import { GOVERNANCE_DAY_MS } from "../domain/governance-policy.ts";
import { createSqliteGovernanceStore } from "./governance-store.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";

function seedUser(db: ReturnType<typeof createSqliteClient>, id: string): void {
  const nowIso = new Date(Date.UTC(2026, 0, 1)).toISOString();
  db.prepare(
    `INSERT INTO user_profiles (user_id, created_at, updated_at)
     VALUES (?, ?, ?)`,
  ).run(id, nowIso, nowIso);
}

function seedPublishedArticle(
  db: ReturnType<typeof createSqliteClient>,
  articleId: string,
  authorId: string,
): void {
  const nowIso = new Date(Date.UTC(2026, 0, 1)).toISOString();
  db.prepare(
    `INSERT INTO articles (id, author_id, slug, work_type, status, published_at, created_at, updated_at)
     VALUES (?, ?, ?, 'other', 'published', ?, ?, ?)`,
  ).run(articleId, authorId, `slug-${articleId.slice(0, 8)}`, nowIso, nowIso, nowIso);
}

test("GovernanceStore SQLite end-to-end: self-service lists, hold reassessment + draft demotion, SLA & deadlock sweep, audit, policy, and transparency snapshots", async () => {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  try {
    await runSqliteMigrations(db);
    seedUser(db, "author-1");
    seedUser(db, "reporter-1");
    seedUser(db, "admin-1");
    seedUser(db, "admin-2");

    const articleId = randomUUID();
    seedPublishedArticle(db, articleId, "author-1");

    const baseTime = Date.UTC(2026, 0, 1, 0, 0, 0);
    let currentTime = baseTime;
    const store = createSqliteGovernanceStore(db);
    const service = new GovernanceRuntimeService({
      store,
      now: () => currentTime,
    });
    const env: NodeJS.ProcessEnv = {
      MODERATION_ENABLED: "true",
      ADMIN_USER_IDS: "admin-1,admin-2",
    };

    // Seed Case 1: Decided with active visibility_hold on articleId + pending appeal
    const case1 = randomUUID();
    const report1 = randomUUID();
    const decision1 = randomUUID();
    const hold1 = randomUUID();
    const appeal1 = randomUUID();
    const dummyHash = "a".repeat(64);

    db.prepare(
      `INSERT INTO moderation_cases (id, status, version, target_type, target_id, subject_id, created_at, updated_at)
       VALUES (?, 'appealed', 2, 'article', ?, 'author-1', ?, ?)`,
    ).run(case1, articleId, baseTime, baseTime + 3600_000);
    db.prepare(
      `INSERT INTO moderation_reports (id, case_id, reporter_id, target_type, target_id, reason, note, idempotency_key_hash, request_hash, created_at)
       VALUES (?, ?, 'reporter-1', 'article', ?, 'copyright_or_privacy', 'Copied chapter 2', ?, ?, ?)`,
    ).run(report1, case1, articleId, dummyHash, dummyHash, baseTime);
    db.prepare(
      `INSERT INTO moderation_decisions (id, case_id, reviewer_id, action, reason_category, notice_sent_at, appeal_deadline, idempotency_key_hash, request_hash, created_at)
       VALUES (?, ?, 'admin-1', 'visibility_hold', 'privacy_or_copyright', ?, ?, ?, ?, ?)`,
    ).run(
      decision1,
      case1,
      baseTime + 3600_000,
      baseTime + 30 * GOVERNANCE_DAY_MS,
      dummyHash,
      dummyHash,
      baseTime + 3600_000,
    );
    db.prepare(
      `INSERT INTO moderation_holds (id, case_id, target_type, target_id, active, created_at)
       VALUES (?, ?, 'article', ?, 1, ?)`,
    ).run(hold1, case1, articleId, baseTime + 3600_000);
    db.prepare(
      `INSERT INTO moderation_appeals (id, decision_id, case_id, subject_id, status, note, idempotency_key_hash, request_hash, created_at)
       VALUES (?, ?, ?, 'author-1', 'pending', 'I own the rights', ?, ?, ?)`,
    ).run(appeal1, decision1, case1, dummyHash, dummyHash, baseTime + 7200_000);

    // Seed Case 2: Open case aged > 180 days
    const case2 = randomUUID();
    const report2 = randomUUID();
    db.prepare(
      `INSERT INTO moderation_cases (id, status, version, target_type, target_id, subject_id, created_at, updated_at)
       VALUES (?, 'open', 1, 'comment', 'comment-99', 'author-1', ?, ?)`,
    ).run(case2, baseTime, baseTime);
    db.prepare(
      `INSERT INTO moderation_reports (id, case_id, reporter_id, target_type, target_id, reason, note, idempotency_key_hash, request_hash, created_at)
       VALUES (?, ?, 'reporter-1', 'comment', 'comment-99', 'spam', 'Link farm', ?, ?, ?)`,
    ).run(report2, case2, "b".repeat(64), "b".repeat(64), baseTime);

    // 1. Self-service portals
    const myDecisions = await service.listMyModerationDecisions({
      actorId: "author-1",
      env,
    });
    assert.equal(myDecisions.length, 1);
    assert.equal(myDecisions[0]!.decisionId, decision1);
    assert.equal(myDecisions[0]!.holdActive, true);
    assert.equal(myDecisions[0]!.appealStatus, "pending");

    const myReports = await service.listMyModerationReports({
      actorId: "reporter-1",
      env,
    });
    assert.equal(myReports.length, 2);

    // 2. Advance clock 185 days & sweep with single-admin env to test all 3 escalation kinds!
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
    // Second sweep is 100% idempotent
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

    // Acknowledge and resolve one escalation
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

    // 3. Hold Reassessment: Conflict-of-interest check, renew + idempotent replay, then release + draft demotion
    await assert.rejects(
      () =>
        service.reassessHold({
          actorId: "author-1",
          env: { MODERATION_ENABLED: "true", ADMIN_USER_IDS: "author-1,admin-1,admin-2" },
          holdId: hold1,
          outcome: "released",
          rationale: "Trying to release my own hold",
          idempotencyKey: "coi-1",
        }),
      /subject or reporter/i,
    );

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

    const articleRow = db.prepare("SELECT status, published_at FROM articles WHERE id = ?").get(articleId);
    assert.equal(articleRow?.status, "draft");
    assert.equal(articleRow?.published_at, null);

    // 4. Policy version publishing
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
    assert.equal(policyV1.holdReassessmentIntervalDays, 60);

    // 5. Global audit log filter
    const auditLogs = await service.listGlobalAudit({
      actorId: "admin-2",
      env,
      filterActorId: "admin-2",
    });
    assert.ok(auditLogs.length >= 4);
    assert.ok(auditLogs.some((entry) => entry.action === "hold.reassess.released"));

    // 6. Transparency report + snapshot publish (zero PII)
    const snapshot = await service.publishTransparencySnapshot({
      actorId: "admin-2",
      env,
      periodLabel: "2026-H1",
      periodStart: new Date(baseTime).toISOString(),
      periodEnd: new Date(currentTime).toISOString(),
    });
    assert.equal(snapshot.periodLabel, "2026-H1");
    assert.equal(snapshot.metrics.totalReports, 2);
    assert.equal(snapshot.metrics.releasedHolds, 1);
    assert.equal(snapshot.metrics.holdReassessmentsTotal, 2);

    const publicReport = await service.getPublicTransparencyReport(env);
    assert.equal(publicReport.moderationEnabled, true);
    assert.equal(publicReport.snapshots.length, 1);
    assert.equal(publicReport.liveMetrics.totalCases, 2);
    // Ensure zero PII leaked in serialized public report
    const serialized = JSON.stringify(publicReport);
    assert.equal(serialized.includes("author-1"), false);
    assert.equal(serialized.includes("reporter-1"), false);
    assert.equal(serialized.includes("admin-1"), false);
    assert.equal(serialized.includes("Copied chapter 2"), false);
  } finally {
    db.close();
  }
});
