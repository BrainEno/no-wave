import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import {
  RouterContextProvider,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";
import { ACCESS_TOKEN_COOKIE } from "@no-wave/web-http";
import { loadPublicTransparencyReport } from "../app/lib/governance-loader.ts";
import {
  action as adminGovernanceAction,
  loader as adminGovernanceLoader,
} from "../app/routes/api.admin.governance.ts";
import { loader as moderationMeLoader } from "../app/routes/api.moderation.me.ts";

function loaderArgs(request: Request): LoaderFunctionArgs {
  return {
    request,
    params: {},
    context: new RouterContextProvider(),
    url: new URL(request.url),
    pattern: "",
  };
}

function actionArgs(request: Request): ActionFunctionArgs {
  return {
    request,
    params: {},
    context: new RouterContextProvider(),
    url: new URL(request.url),
    pattern: "",
  };
}

test("routes.ts registers public transparency, admin governance, and authoring-scoped BFF routes", () => {
  const routesSource = readFileSync(
    new URL("../app/routes.ts", import.meta.url),
    "utf8",
  );
  assert.ok(routesSource.includes('route("transparency", "routes/transparency.tsx")'));
  assert.ok(routesSource.includes('route("en/transparency", "routes/transparency.tsx"'));
  assert.ok(routesSource.includes('route("admin/governance", "routes/admin.governance.tsx")'));
  assert.ok(routesSource.includes('route("api/authoring/moderation/me", "routes/api.moderation.me.ts")'));
  assert.ok(
    routesSource.includes('route("api/authoring/admin/governance", "routes/api.admin.governance.ts")'),
  );
});

test("admin.governance.tsx enforces session gate and transparency/console have zero hardcoded demo fixtures", () => {
  const adminRouteSource = readFileSync(
    new URL("../app/routes/admin.governance.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(adminRouteSource.includes("hasUsableSession(sessionMarkerFrom(request))"));
  assert.ok(adminRouteSource.includes('redirect("/sign-in?next=%2Fadmin%2Fgovernance"'));

  const consoleSource = readFileSync(
    new URL(
      "../../../packages/web-ui/src/components/governance/admin-governance-console.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(consoleSource.includes("/api/authoring/admin/governance"));
  assert.equal(consoleSource.includes("INITIAL_DEMO"), false);
  assert.equal(consoleSource.includes("MOCK_"), false);
});

test("admin governance BFF rejects cross-origin POST with 403", async () => {
  const request = new Request("https://nowave.example/api/authoring/admin/governance", {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      "content-type": "application/json",
    },
    body: JSON.stringify({ intent: "sweep_escalations" }),
  });

  const response = await adminGovernanceAction(actionArgs(request));
  assert.equal(response.status, 403);
  const body = (await response.json()) as { error?: { code?: string } };
  assert.equal(body.error?.code, "FORBIDDEN_ORIGIN");
});

test("admin governance BFF rejects invalid view and invalid holdId with 400", async () => {
  const badViewReq = new Request(
    "https://nowave.example/api/authoring/admin/governance?view=unknown",
    { method: "GET" },
  );
  const badViewRes = await adminGovernanceLoader(loaderArgs(badViewReq));
  assert.equal(badViewRes.status, 400);

  const badHoldReq = new Request("https://nowave.example/api/authoring/admin/governance", {
    method: "POST",
    headers: {
      origin: "https://nowave.example",
      "content-type": "application/json",
    },
    body: JSON.stringify({ intent: "reassess_hold", holdId: "../escape" }),
  });
  const badHoldRes = await adminGovernanceAction(actionArgs(badHoldReq));
  assert.equal(badHoldRes.status, 400);
});

test("moderation self-service BFF rejects unknown kind with 400", async () => {
  const request = new Request(
    "https://nowave.example/api/authoring/moderation/me?kind=invalid",
    { method: "GET" },
  );
  const response = await moderationMeLoader(loaderArgs(request));
  assert.equal(response.status, 400);
});

test("governance BFF proxies live reads/writes and public transparency loader hydrates from API", async () => {
  const seenRequests: Array<{
    method: string;
    url: string;
    auth: string | undefined;
    idempotencyKey: string | undefined;
  }> = [];

  const upstream = createServer((req: IncomingMessage, res: ServerResponse) => {
    seenRequests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      auth: req.headers.authorization,
      idempotencyKey:
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"]
          : undefined,
    });
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/governance/transparency") {
      res.end(
        JSON.stringify({
          data: {
            moderationEnabled: true,
            policy: {
              version: 2,
              holdReassessmentIntervalDays: 60,
              caseSlaWarningDays: 14,
              caseEscalationDays: 180,
              appealWindowDays: 30,
              evidenceRetentionDays: 90,
              auditRetentionDays: 365,
              rubricSummary: "Updated literary governance policy summary.",
              brightLines: [],
              createdAt: "2026-12-25T00:00:00Z",
            },
            liveMetrics: {
              totalReports: 3,
              totalCases: 2,
              openCases: 1,
              decidedCases: 1,
              appealedCases: 0,
              closedCases: 0,
              decisionsTotal: 1,
              decisionsNoAction: 0,
              decisionsVisibilityHold: 1,
              holdRatePercent: 100,
              activeHolds: 1,
              releasedHolds: 0,
              holdReassessmentsTotal: 1,
              holdReassessmentsRenewed: 1,
              holdReassessmentsReleased: 0,
              appealsTotal: 0,
              appealsPending: 0,
              appealsUpheld: 0,
              appealsReversed: 0,
              appealReversalRatePercent: 0,
              medianDecisionHours: 4.5,
              openEscalations: 0,
              criticalEscalations: 0,
              reportsByTargetType: { article: 3 },
              reportsByReason: { spam: 3 },
              decisionsByCategory: { spam: 1 },
            },
            snapshots: [],
            generatedAt: "2026-12-25T12:00:00Z",
          },
        }),
      );
      return;
    }
    res.end(JSON.stringify({ data: { ok: true } }));
  });

  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const prevApiBase = process.env.API_BASE_URL;
  process.env.API_BASE_URL = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Public transparency loader
    const transData = await loadPublicTransparencyReport();
    assert.equal(transData.unavailableReason, null);
    assert.equal(transData.report?.policy.version, 2);
    assert.equal(transData.report?.liveMetrics.totalReports, 3);

    // 2. Self-service decisions proxy
    const meRes = await moderationMeLoader(
      loaderArgs(
        new Request("https://nowave.example/api/authoring/moderation/me?kind=decisions", {
          headers: { cookie: `${ACCESS_TOKEN_COOKIE}=tok-user-1` },
        }),
      ),
    );
    assert.equal(meRes.status, 200);

    // 3. Admin hold reassessment proxy forwards Idempotency-Key
    const reassessRes = await adminGovernanceAction(
      actionArgs(
        new Request("https://nowave.example/api/authoring/admin/governance", {
          method: "POST",
          headers: {
            origin: "https://nowave.example",
            "content-type": "application/json",
            "idempotency-key": "reassess-key-1234567890",
            cookie: `${ACCESS_TOKEN_COOKIE}=tok-admin-1`,
          },
          body: JSON.stringify({
            intent: "reassess_hold",
            holdId: "hold-1",
            outcome: "renewed",
            rationale: "Confirmed violation still requires hold.",
            nextReviewDays: 60,
          }),
        }),
      ),
    );
    assert.equal(reassessRes.status, 200);

    const reassessReq = seenRequests.find(
      (r) => r.url === "/api/v1/admin/governance/holds/hold-1/reassess",
    );
    assert.ok(reassessReq, "expected upstream reassess call");
    assert.equal(reassessReq.method, "POST");
    assert.equal(reassessReq.auth, "Bearer tok-admin-1");
    assert.equal(reassessReq.idempotencyKey, "reassess-key-1234567890");
  } finally {
    if (prevApiBase === undefined) delete process.env.API_BASE_URL;
    else process.env.API_BASE_URL = prevApiBase;
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
