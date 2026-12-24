import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  action as reportsAction,
  loader as reportsLoader,
} from "../app/routes/api.moderation.reports.ts";
import { loader as reportItemLoader } from "../app/routes/api.moderation.reports.$id.ts";
import { loader as decisionItemLoader } from "../app/routes/api.moderation.decisions.$id.ts";
import { action as appealAction } from "../app/routes/api.moderation.decisions.$id.appeals.ts";
import { loader as adminCasesLoader } from "../app/routes/api.admin.moderation.cases.ts";
import { loader as adminCaseItemLoader } from "../app/routes/api.admin.moderation.cases.$id.ts";
import { action as adminDecisionAction } from "../app/routes/api.admin.moderation.cases.$id.decisions.ts";
import { action as adminAppealResolveAction } from "../app/routes/api.admin.moderation.appeals.$id.resolutions.ts";

const MOCK_ARGS = {
  params: {},
  context: {},
  unstable_pattern: "",
} as const;

test("moderation BFF resource routes reject invalid methods and missing idempotency with no-store", async () => {
  const getReports = await reportsLoader({
    ...MOCK_ARGS,
    request: new Request(
      "https://nowave.example/api/authoring/moderation/reports",
    ),
  } as never);
  assert.equal(getReports.status, 405);
  assert.match(getReports.headers.get("cache-control") ?? "", /no-store/);

  const postNoKey = await reportsAction({
    ...MOCK_ARGS,
    request: new Request(
      "https://nowave.example/api/authoring/moderation/reports",
      {
        method: "POST",
        headers: {
          origin: "https://nowave.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          targetType: "article",
          targetId: "art_1",
          reason: "spam",
        }),
      },
    ),
  } as never);
  assert.equal(postNoKey.status, 400);
  assert.match(postNoKey.headers.get("cache-control") ?? "", /no-store/);

  const badReportId = await reportItemLoader({
    ...MOCK_ARGS,
    params: { id: "../bad" },
    request: new Request(
      "https://nowave.example/api/authoring/moderation/reports/bad",
    ),
  } as never);
  assert.equal(badReportId.status, 400);

  const badDecisionId = await decisionItemLoader({
    ...MOCK_ARGS,
    params: { id: "bad/id" },
    request: new Request(
      "https://nowave.example/api/authoring/moderation/decisions/bad",
    ),
  } as never);
  assert.equal(badDecisionId.status, 400);

  const badAppeal = await appealAction({
    ...MOCK_ARGS,
    params: { id: "dec_1" },
    request: new Request(
      "https://nowave.example/api/authoring/moderation/decisions/dec_1/appeals",
      {
        method: "POST",
        headers: { origin: "https://nowave.example" },
        body: JSON.stringify({ note: "test" }),
      },
    ),
  } as never);
  assert.equal(badAppeal.status, 400);

  const badQueue = await adminCasesLoader({
    ...MOCK_ARGS,
    request: new Request(
      "https://nowave.example/api/authoring/admin/moderation/cases?status=bogus",
    ),
  } as never);
  assert.equal(badQueue.status, 400);

  const badCaseId = await adminCaseItemLoader({
    ...MOCK_ARGS,
    params: { id: "../bad" },
    request: new Request(
      "https://nowave.example/api/authoring/admin/moderation/cases/bad",
    ),
  } as never);
  assert.equal(badCaseId.status, 400);

  const badAdminDecision = await adminDecisionAction({
    ...MOCK_ARGS,
    params: { id: "case_1" },
    request: new Request(
      "https://nowave.example/api/authoring/admin/moderation/cases/case_1/decisions",
      {
        method: "POST",
        headers: { origin: "https://nowave.example" },
      },
    ),
  } as never);
  assert.equal(badAdminDecision.status, 400);

  const badResolve = await adminAppealResolveAction({
    ...MOCK_ARGS,
    params: { id: "app_1" },
    request: new Request(
      "https://nowave.example/api/authoring/admin/moderation/appeals/app_1/resolutions",
      {
        method: "POST",
        headers: { origin: "https://nowave.example" },
      },
    ),
  } as never);
  assert.equal(badResolve.status, 400);
});

function parseRegisteredRoutes(source: string): Array<{
  path: string;
  file: string;
  id?: string;
}> {
  const routes: Array<{ path: string; file: string; id?: string }> = [];
  const pattern =
    /\broute\(\s*"([^"]+)"\s*,\s*"([^"]+)"(?:\s*,\s*\{\s*id\s*:\s*"([^"]+)"\s*,?\s*\})?\s*,?\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    routes.push({
      path: match[1]!,
      file: match[2]!,
      ...(match[3] ? { id: match[3] } : {}),
    });
  }
  return routes;
}

test("routes.ts registers all moderation page and authoring-scoped BFF routes", () => {
  const routesSource = readFileSync(
    fileURLToPath(new URL("../app/routes.ts", import.meta.url)),
    "utf8",
  );
  const registered = parseRegisteredRoutes(routesSource);
  for (const expected of [
    { path: "moderation/decisions", file: "routes/moderation.decisions.tsx" },
    { path: "admin/moderation", file: "routes/admin.moderation.tsx" },
    {
      path: "api/authoring/moderation/reports",
      file: "routes/api.moderation.reports.ts",
    },
    {
      path: "api/authoring/moderation/decisions/:id/appeals",
      file: "routes/api.moderation.decisions.$id.appeals.ts",
    },
    {
      path: "api/authoring/admin/moderation/cases",
      file: "routes/api.admin.moderation.cases.ts",
    },
    {
      path: "api/authoring/admin/moderation/appeals/:id/resolutions",
      file: "routes/api.admin.moderation.appeals.$id.resolutions.ts",
    },
  ]) {
    assert.ok(
      registered.some(
        (entry) => entry.path === expected.path && entry.file === expected.file,
      ),
      `Missing route registration: route("${expected.path}", "${expected.file}")`,
    );
  }
});

test("public article route wires ArticleReportAction strictly gated by MODERATION_ENABLED === 'true'", () => {
  const articleRouteSource = readFileSync(
    fileURLToPath(new URL("../app/routes/article.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(
    articleRouteSource,
    /process\.env\.MODERATION_ENABLED === "true"/,
    "article route must default MODERATION_ENABLED to false unless explicitly 'true'",
  );
  assert.match(
    articleRouteSource,
    /moderationEnabled/,
    "article route must pass moderationEnabled into ArticlePageView",
  );

  const articleViewSource = readFileSync(
    fileURLToPath(
      new URL(
        "../../../packages/web-ui/src/components/public/article-view.tsx",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  assert.match(articleViewSource, /moderationEnabled = false/);
  assert.match(articleViewSource, /ArticleReportAction/);

  const reportActionSource = readFileSync(
    fileURLToPath(
      new URL(
        "../../../packages/web-ui/src/components/moderation/article-report-action.tsx",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  assert.match(reportActionSource, /if \(!enabled\)\s+return null;/);
  assert.match(
    reportActionSource,
    /endpoint="\/api\/authoring\/moderation\/reports"/,
  );
  assert.match(reportActionSource, /data-testid="article-moderation-entry"/);
});
