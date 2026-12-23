import assert from "node:assert/strict";
import test from "node:test";

import {
  MODERATION_MAX_NOTE_LENGTH,
  adminModerationAppealResolutionsPath,
  adminModerationCaseDecisionsPath,
  adminModerationCasePath,
  adminModerationCasesPath,
  handleAdminModerationAppealResolveRequest,
  handleAdminModerationCaseDetailRequest,
  handleAdminModerationCasesRequest,
  handleAdminModerationDecisionCreateRequest,
  handleModerationAppealCreateRequest,
  handleModerationOwnDecisionRequest,
  handleModerationOwnReportRequest,
  handleModerationReportCreateRequest,
  moderationOwnDecisionAppealsPath,
  moderationOwnDecisionPath,
  moderationOwnReportPath,
  moderationReportsPath,
  type ApiProxyConfig,
} from "../src/index.ts";

const ORIGIN = "https://nowave.example";
const ACCESS_COOKIE = "nw_access=test-access-token";

type CapturedCall = {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
};

function mockProxy(
  status = 200,
  payload: unknown = { data: { ok: true } },
): { config: ApiProxyConfig; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const config: ApiProxyConfig = {
    apiBaseUrl: "http://api.internal:3001",
    fetchImpl: async (input, init) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : null,
      });
      return new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      });
    },
  };
  return { config, calls };
}

function makeRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
    origin?: string | null;
    cookie?: string | null;
  } = {},
): Request {
  const headers = new Headers();
  if (options.origin !== null) {
    headers.set("origin", options.origin ?? ORIGIN);
  }
  if (options.cookie !== null) {
    headers.set("cookie", options.cookie ?? ACCESS_COOKIE);
  }
  if (options.idempotencyKey !== undefined) {
    headers.set("idempotency-key", options.idempotencyKey);
  }
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new Request(`${ORIGIN}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

test("moderation path helpers build exact API v1 routes", () => {
  assert.equal(moderationReportsPath(), "api/v1/reports");
  assert.equal(moderationOwnReportPath("rep_123"), "api/v1/me/reports/rep_123");
  assert.equal(
    moderationOwnDecisionPath("dec_456"),
    "api/v1/me/moderation-decisions/dec_456",
  );
  assert.equal(
    moderationOwnDecisionAppealsPath("dec_456"),
    "api/v1/me/moderation-decisions/dec_456/appeals",
  );
  assert.equal(
    adminModerationCasesPath({ status: "open", limit: 25, offset: 50 }),
    "api/v1/admin/moderation/cases?limit=25&offset=50&status=open",
  );
  assert.equal(
    adminModerationCasePath("case_789"),
    "api/v1/admin/moderation/cases/case_789",
  );
  assert.equal(
    adminModerationCaseDecisionsPath("case_789"),
    "api/v1/admin/moderation/cases/case_789/decisions",
  );
  assert.equal(
    adminModerationAppealResolutionsPath("app_101"),
    "api/v1/admin/moderation/appeals/app_101/resolutions",
  );
});

test("handleModerationReportCreateRequest validates method, origin, idempotency, and payload before forwarding", async () => {
  const { config, calls } = mockProxy(201, {
    data: { id: "rep-1", caseId: "case-1", status: "open" },
  });

  // Wrong method -> 405
  const getRes = await handleModerationReportCreateRequest(
    makeRequest("/api/moderation/reports", { method: "GET" }),
    config,
  );
  assert.equal(getRes.status, 405);
  assert.match(getRes.headers.get("cache-control") ?? "", /no-store/);

  // Cross-origin -> 403
  const crossRes = await handleModerationReportCreateRequest(
    makeRequest("/api/moderation/reports", {
      method: "POST",
      origin: "https://evil.example",
      idempotencyKey: "idem-1",
      body: { targetType: "article", targetId: "art-1", reason: "spam" },
    }),
    config,
  );
  assert.equal(crossRes.status, 403);

  // Missing Idempotency-Key -> 400
  const noKeyRes = await handleModerationReportCreateRequest(
    makeRequest("/api/moderation/reports", {
      method: "POST",
      body: { targetType: "article", targetId: "art-1", reason: "spam" },
    }),
    config,
  );
  assert.equal(noKeyRes.status, 400);

  // Invalid reason -> 400
  const badReasonRes = await handleModerationReportCreateRequest(
    makeRequest("/api/moderation/reports", {
      method: "POST",
      idempotencyKey: "idem-2",
      body: { targetType: "article", targetId: "art-1", reason: "made_up" },
    }),
    config,
  );
  assert.equal(badReasonRes.status, 400);

  // Oversized note -> 400
  const longNoteRes = await handleModerationReportCreateRequest(
    makeRequest("/api/moderation/reports", {
      method: "POST",
      idempotencyKey: "idem-3",
      body: {
        targetType: "article",
        targetId: "art-1",
        reason: "harassment",
        note: "a".repeat(MODERATION_MAX_NOTE_LENGTH + 1),
      },
    }),
    config,
  );
  assert.equal(longNoteRes.status, 400);
  assert.equal(calls.length, 0);

  // Valid request forwards cleanly with Idempotency-Key & Authorization
  const okRes = await handleModerationReportCreateRequest(
    makeRequest("/api/moderation/reports", {
      method: "POST",
      idempotencyKey: "idem-ok-1",
      body: {
        targetType: "article",
        targetId: "art_42",
        reason: "copyright_or_privacy",
        note: "Contains personal address.",
        ignoredField: "must-be-stripped",
      },
    }),
    config,
  );
  assert.equal(okRes.status, 201);
  assert.match(okRes.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://api.internal:3001/api/v1/reports");
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.headers.get("authorization"), "Bearer test-access-token");
  assert.equal(calls[0]!.headers.get("idempotency-key"), "idem-ok-1");
  assert.deepEqual(JSON.parse(calls[0]!.body!), {
    targetType: "article",
    targetId: "art_42",
    reason: "copyright_or_privacy",
    note: "Contains personal address.",
  });
});

test("handleModerationOwnReportRequest and handleModerationOwnDecisionRequest enforce IDs and GET", async () => {
  const { config, calls } = mockProxy(200, { data: { id: "rep_1" } });

  const badReport = await handleModerationOwnReportRequest(
    makeRequest("/api/moderation/reports/bad"),
    "../escape",
    config,
  );
  assert.equal(badReport.status, 400);

  const okReport = await handleModerationOwnReportRequest(
    makeRequest("/api/moderation/reports/rep_1"),
    "rep_1",
    config,
  );
  assert.equal(okReport.status, 200);
  assert.equal(calls[0]!.url, "http://api.internal:3001/api/v1/me/reports/rep_1");

  const badDecision = await handleModerationOwnDecisionRequest(
    makeRequest("/api/moderation/decisions/bad", { method: "DELETE" }),
    "dec_1",
    config,
  );
  assert.equal(badDecision.status, 405);

  const okDecision = await handleModerationOwnDecisionRequest(
    makeRequest("/api/moderation/decisions/dec_1"),
    "dec_1",
    config,
  );
  assert.equal(okDecision.status, 200);
  assert.equal(
    calls[1]!.url,
    "http://api.internal:3001/api/v1/me/moderation-decisions/dec_1",
  );
});

test("handleModerationAppealCreateRequest enforces Idempotency-Key and note bounds", async () => {
  const { config, calls } = mockProxy(201, { data: { id: "app_1", status: "pending" } });

  const missingKey = await handleModerationAppealCreateRequest(
    makeRequest("/api/moderation/decisions/dec_1/appeals", {
      method: "POST",
      body: { note: "Please review again." },
    }),
    "dec_1",
    config,
  );
  assert.equal(missingKey.status, 400);

  const ok = await handleModerationAppealCreateRequest(
    makeRequest("/api/moderation/decisions/dec_1/appeals", {
      method: "POST",
      idempotencyKey: "appeal-idem-1",
      body: { note: "This is a literary quote in context." },
    }),
    "dec_1",
    config,
  );
  assert.equal(ok.status, 201);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]!.url,
    "http://api.internal:3001/api/v1/me/moderation-decisions/dec_1/appeals",
  );
  assert.deepEqual(JSON.parse(calls[0]!.body!), {
    note: "This is a literary quote in context.",
  });
});

test("admin moderation queue, detail, decision, and appeal resolution handlers enforce bounds", async () => {
  const { config, calls } = mockProxy(200, { data: [] });

  // Bad status query -> 400
  const badStatus = await handleAdminModerationCasesRequest(
    makeRequest("/api/admin/moderation/cases?status=invalid"),
    config,
  );
  assert.equal(badStatus.status, 400);

  // Over-limit query -> 400
  const badLimit = await handleAdminModerationCasesRequest(
    makeRequest("/api/admin/moderation/cases?limit=999"),
    config,
  );
  assert.equal(badLimit.status, 400);

  // Valid queue query
  const okQueue = await handleAdminModerationCasesRequest(
    makeRequest("/api/admin/moderation/cases?status=appealed&limit=20&offset=10"),
    config,
  );
  assert.equal(okQueue.status, 200);
  assert.equal(
    calls[0]!.url,
    "http://api.internal:3001/api/v1/admin/moderation/cases?limit=20&offset=10&status=appealed",
  );

  // Case detail
  const okDetail = await handleAdminModerationCaseDetailRequest(
    makeRequest("/api/admin/moderation/cases/case_9"),
    "case_9",
    config,
  );
  assert.equal(okDetail.status, 200);
  assert.equal(
    calls[1]!.url,
    "http://api.internal:3001/api/v1/admin/moderation/cases/case_9",
  );

  // Decision validation
  const badDecision = await handleAdminModerationDecisionCreateRequest(
    makeRequest("/api/admin/moderation/cases/case_9/decisions", {
      method: "POST",
      idempotencyKey: "dec-idem-1",
      body: { action: "visibility_hold", reasonCategory: "spam", expectedVersion: 0 },
    }),
    "case_9",
    config,
  );
  assert.equal(badDecision.status, 400);

  const okDecision = await handleAdminModerationDecisionCreateRequest(
    makeRequest("/api/admin/moderation/cases/case_9/decisions", {
      method: "POST",
      idempotencyKey: "dec-idem-2",
      body: { action: "visibility_hold", reasonCategory: "harassment", expectedVersion: 2 },
    }),
    "case_9",
    config,
  );
  assert.equal(okDecision.status, 200);
  assert.deepEqual(JSON.parse(calls[2]!.body!), {
    action: "visibility_hold",
    reasonCategory: "harassment",
    expectedVersion: 2,
  });

  // Appeal resolution validation
  const badOutcome = await handleAdminModerationAppealResolveRequest(
    makeRequest("/api/admin/moderation/appeals/app_7/resolutions", {
      method: "POST",
      idempotencyKey: "res-idem-1",
      body: { outcome: "pending" },
    }),
    "app_7",
    config,
  );
  assert.equal(badOutcome.status, 400);

  const okResolve = await handleAdminModerationAppealResolveRequest(
    makeRequest("/api/admin/moderation/appeals/app_7/resolutions", {
      method: "POST",
      idempotencyKey: "res-idem-2",
      body: { outcome: "reversed" },
    }),
    "app_7",
    config,
  );
  assert.equal(okResolve.status, 200);
  assert.equal(
    calls[3]!.url,
    "http://api.internal:3001/api/v1/admin/moderation/appeals/app_7/resolutions",
  );
  assert.deepEqual(JSON.parse(calls[3]!.body!), { outcome: "reversed" });
});
