/**
 * Full HTTP Server Integration Tests for Platform Governance Closed-Loop
 * (`/api/v1/governance/transparency`, `/api/v1/me/moderation-decisions`,
 * `/api/v1/me/reports`, and `/api/v1/admin/governance/*`).
 */

import assert from "node:assert/strict";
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
