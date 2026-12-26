/**
 * Full HTTP Server Integration Tests for Platform Governance Closed-Loop
 * (`/api/v1/governance/transparency`, `/api/v1/me/moderation-decisions`,
 * `/api/v1/me/reports`, and `/api/v1/admin/governance/*`).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { GovernanceRuntimeService } from "./application/governance-service.ts";
import { attachGovernanceRuntime } from "./infrastructure/governance-runtime.ts";
import { createSqliteGovernanceStore } from "./persistence/governance-store.ts";
import { createSqliteStore } from "./persistence/sqlite-store.ts";
import { createSqliteClient, runSqliteMigrations } from "./persistence/sqlite.ts";
import { createApiServer } from "./server.ts";
import { authEnv, signedToken } from "./test-support/rest-server-harness.ts";

async function withGovernanceApiServer(
  extraEnv: NodeJS.ProcessEnv,
  fn: (ctx: { baseUrl: string; db: ReturnType<typeof createSqliteClient> }) => Promise<void>,
): Promise<void> {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteStore(db);
  const env: NodeJS.ProcessEnv = { ...authEnv, ...extraEnv };
  const governance = new GovernanceRuntimeService({
    store: createSqliteGovernanceStore(db),
  });
  attachGovernanceRuntime(env, governance);
  const server = createApiServer({ env, store });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn({ baseUrl, db });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

test("REST governance routes enforce public transparency, auth, admin allowlist, and policy/snapshot lifecycle", async () => {
  await withGovernanceApiServer(
    {
      MODERATION_ENABLED: "true",
      ADMIN_USER_IDS: "gov-admin-1,gov-admin-2",
    },
    async ({ baseUrl }) => {
      const adminToken = signedToken("gov-admin-1");
      const memberToken = signedToken("gov-member-1");

      // 1. Public zero-PII transparency report requires no auth
      const pubRes = await fetch(`${baseUrl}/api/v1/governance/transparency`);
      assert.equal(pubRes.status, 200);
      const pubJson = (await pubRes.json()) as {
        data: { moderationEnabled: boolean; liveMetrics: { totalCases: number } };
      };
      assert.equal(pubJson.data.moderationEnabled, true);
      assert.equal(pubJson.data.liveMetrics.totalCases, 0);

      // 2. Self-service endpoints reject anonymous (401) and succeed for signed-in member (200)
      const anonDec = await fetch(`${baseUrl}/api/v1/me/moderation-decisions`);
      assert.equal(anonDec.status, 401);

      const memberDec = await fetch(`${baseUrl}/api/v1/me/moderation-decisions`, {
        headers: { authorization: `Bearer ${memberToken}` },
      });
      assert.equal(memberDec.status, 200);

      const memberRep = await fetch(`${baseUrl}/api/v1/me/reports`, {
        headers: { authorization: `Bearer ${memberToken}` },
      });
      assert.equal(memberRep.status, 200);

      // 3. Admin governance endpoints reject non-admin with 403
      const forbiddenOverview = await fetch(`${baseUrl}/api/v1/admin/governance/overview`, {
        headers: { authorization: `Bearer ${memberToken}` },
      });
      assert.equal(forbiddenOverview.status, 403);

      // 4. Admin can fetch overview, run sweep, publish policy, publish transparency snapshot, and read audit
      const overviewRes = await fetch(`${baseUrl}/api/v1/admin/governance/overview`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      assert.equal(overviewRes.status, 200);

      const sweepRes = await fetch(`${baseUrl}/api/v1/admin/governance/escalations/sweep`, {
        method: "POST",
        headers: { authorization: `Bearer ${adminToken}` },
      });
      assert.equal(sweepRes.status, 200);

      const policyRes = await fetch(`${baseUrl}/api/v1/admin/governance/policy`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          holdReassessmentIntervalDays: 45,
          caseSlaWarningDays: 7,
          caseEscalationDays: 90,
          rubricSummary: "Updated literary rubric policy for HTTP lifecycle test.",
        }),
      });
      assert.equal(policyRes.status, 201);

      const snapRes = await fetch(`${baseUrl}/api/v1/admin/governance/transparency/snapshots`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          periodLabel: "2026-Q4",
          periodStart: "2026-10-01T00:00:00.000Z",
          periodEnd: "2026-12-31T23:59:59.000Z",
        }),
      });
      assert.equal(snapRes.status, 201);

      const auditRes = await fetch(
        `${baseUrl}/api/v1/admin/governance/audit?actorId=gov-admin-1`,
        {
          headers: { authorization: `Bearer ${adminToken}` },
        },
      );
      assert.equal(auditRes.status, 200);
      const auditJson = (await auditRes.json()) as { data: { action: string }[] };
      assert.ok(auditJson.data.some((entry) => entry.action === "governance.policy.v1"));
      assert.ok(
        auditJson.data.some((entry) => entry.action === "governance.transparency.publish"),
      );
    },
  );
});

test("REST governance routes return 401 before 503 when governance runtime is unattached", async () => {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteStore(db);
  const env: NodeJS.ProcessEnv = { ...authEnv, MODERATION_ENABLED: "true", ADMIN_USER_IDS: "gov-admin-1" };
  // Intentionally do NOT call attachGovernanceRuntime(env, ...)
  const server = createApiServer({ env, store });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    const anonAudit = await fetch(`${baseUrl}/api/v1/admin/governance/audit`);
    assert.equal(anonAudit.status, 401);

    const anonDecisions = await fetch(`${baseUrl}/api/v1/me/moderation-decisions`);
    assert.equal(anonDecisions.status, 401);

    const authedAudit = await fetch(`${baseUrl}/api/v1/admin/governance/audit`, {
      headers: { authorization: `Bearer ${signedToken("gov-admin-1")}` },
    });
    assert.equal(authedAudit.status, 503);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test("REST governance routes enforce original-reviewer COI, parameter validation, and deep zero-PII transparency", async () => {
  await withGovernanceApiServer(
    {
      MODERATION_ENABLED: "true",
      ADMIN_USER_IDS: "gov-admin-1,gov-admin-2",
    },
    async ({ baseUrl, db }) => {
      const admin1Token = signedToken("gov-admin-1");
      const admin2Token = signedToken("gov-admin-2");
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const caseId = randomUUID();
      const decisionId = randomUUID();
      const holdId = randomUUID();
      const reportId = randomUUID();
      const hash = "f".repeat(64);

      db.prepare("INSERT INTO user_profiles (user_id, created_at, updated_at) VALUES (?, ?, ?)").run("secret-subject-user", nowIso, nowIso);
      db.prepare("INSERT INTO user_profiles (user_id, created_at, updated_at) VALUES (?, ?, ?)").run("secret-reporter-user", nowIso, nowIso);
      db.prepare(
        `INSERT INTO moderation_cases (id, status, version, target_type, target_id, subject_id, created_at, updated_at)
         VALUES (?, 'decided', 1, 'comment', 'secret-comment-42', 'secret-subject-user', ?, ?)`,
      ).run(caseId, nowMs - 10_000, nowMs);
      db.prepare(
        `INSERT INTO moderation_reports (id, case_id, reporter_id, target_type, target_id, reason, note, idempotency_key_hash, request_hash, created_at)
         VALUES (?, ?, 'secret-reporter-user', 'comment', 'secret-comment-42', 'spam', 'Confidential reporter note PII-12345', ?, ?, ?)`,
      ).run(reportId, caseId, hash, hash, nowMs - 10_000);
      db.prepare(
        `INSERT INTO moderation_decisions (id, case_id, reviewer_id, action, reason_category, notice_sent_at, appeal_deadline, idempotency_key_hash, request_hash, created_at)
         VALUES (?, ?, 'gov-admin-1', 'visibility_hold', 'spam', ?, ?, ?, ?, ?)`,
      ).run(decisionId, caseId, nowMs - 5_000, nowMs + 86_400_000, hash, hash, nowMs - 5_000);
      db.prepare(
        `INSERT INTO moderation_holds (id, case_id, target_type, target_id, active, created_at)
         VALUES (?, ?, 'comment', 'secret-comment-42', 1, ?)`,
      ).run(holdId, caseId, nowMs - 5_000);

      // 1. Original reviewer (gov-admin-1) is blocked by COI (403) when gov-admin-2 exists
      const coiRes = await fetch(`${baseUrl}/api/v1/admin/governance/holds/${holdId}/reassess`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${admin1Token}`,
          "content-type": "application/json",
          "idempotency-key": "http-coi-1",
        },
        body: JSON.stringify({
          outcome: "renewed",
          rationale: "Original reviewer attempting to renew own hold.",
          nextReviewDays: 30,
        }),
      });
      assert.equal(coiRes.status, 403);

      // 2. Missing Idempotency-Key returns 400
      const missingKeyRes = await fetch(`${baseUrl}/api/v1/admin/governance/holds/${holdId}/reassess`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${admin2Token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          outcome: "renewed",
          rationale: "Missing idempotency key.",
          nextReviewDays: 30,
        }),
      });
      assert.equal(missingKeyRes.status, 400);

      // 3. Invalid escalation status filter returns 400
      const badStatusRes = await fetch(`${baseUrl}/api/v1/admin/governance/escalations?status=bogus`, {
        headers: { authorization: `Bearer ${admin2Token}` },
      });
      assert.equal(badStatusRes.status, 400);

      // 4. Independent admin (gov-admin-2) succeeds (201)
      const okRes = await fetch(`${baseUrl}/api/v1/admin/governance/holds/${holdId}/reassess`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${admin2Token}`,
          "content-type": "application/json",
          "idempotency-key": "http-ok-1",
        },
        body: JSON.stringify({
          outcome: "renewed",
          rationale: "Independent reviewer confirms hold remains justified.",
          nextReviewDays: 30,
        }),
      });
      assert.equal(okRes.status, 201);

      // 5. Deep zero-PII inspection on public transparency report
      const pubRes = await fetch(`${baseUrl}/api/v1/governance/transparency`);
      assert.equal(pubRes.status, 200);
      const rawText = await pubRes.text();
      for (const secret of [
        "secret-subject-user",
        "secret-reporter-user",
        "secret-comment-42",
        "Confidential reporter note PII-12345",
        "gov-admin-1",
        "gov-admin-2",
        caseId,
        decisionId,
        holdId,
        reportId,
      ]) {
        assert.equal(rawText.includes(secret), false, `Public transparency leaked ${secret}`);
      }
    },
  );
});
