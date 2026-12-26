/**
 * Submissions Desk Route, SSR Loader & BFF Integration Tests
 * (`write.submissions.tsx` + `submissions-desk-loader.ts` + `api.authoring.submissions.ts`).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import test from "node:test";
import { type ActionFunctionArgs, RouterContextProvider } from "react-router";
import { loadSubmissionsDeskState } from "../app/lib/submissions-desk-loader.ts";
import { action as bffAction } from "../app/routes/api.authoring.submissions.ts";

function makeBffActionArgs(request: Request): ActionFunctionArgs {
  return {
    request,
    params: {},
    context: new RouterContextProvider(),
    url: new URL(request.url),
    pattern: "/api/authoring/submissions",
  };
}

test("write.submissions.tsx and submissions-desk-workbench.tsx contain zero hardcoded demo fixtures", () => {
  const routeSource = readFileSync(
    new URL("../app/routes/write.submissions.tsx", import.meta.url),
    "utf8",
  );
  const workbenchSource = readFileSync(
    new URL(
      "../../../packages/web-ui/src/components/authoring/submissions-desk-workbench.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  for (const forbidden of [
    "SAMPLE_SUBMISSION",
    "SAMPLE_BALLOTS",
    "SAMPLE_SERIAL_PLAN",
    "林晚照",
    "冬夜渡口",
  ]) {
    assert.equal(
      routeSource.includes(forbidden),
      false,
      `Hardcoded demo fixture "${forbidden}" must not exist in write.submissions.tsx`,
    );
    assert.equal(
      workbenchSource.includes(forbidden),
      false,
      `Hardcoded demo fixture "${forbidden}" must not exist in submissions-desk-workbench.tsx`,
    );
  }
});

test("loadSubmissionsDeskState redirects unauthenticated visitors to sign-in", async () => {
  const request = new Request("http://127.0.0.1:4173/write/submissions");
  let thrown: unknown;
  try {
    await loadSubmissionsDeskState(request);
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown instanceof Response);
  assert.equal(thrown.status, 302);
  assert.equal(thrown.headers.get("location"), "/sign-in?next=%2Fwrite%2Fsubmissions");
  assert.ok((thrown.headers.get("cache-control") ?? "").includes("no-store"));
});

test("loadSubmissionsDeskState and BFF proxy handle 200 / 403 / 404 / 503 and enforce same-origin", async () => {
  let nextStatus = 200;
  let lastMethod = "";
  let lastPath = "";
  const server = http.createServer((req, res) => {
    lastMethod = req.method ?? "";
    lastPath = req.url ?? "";
    res.writeHead(nextStatus, { "content-type": "application/json; charset=utf-8" });
    if (nextStatus === 200 && req.method === "GET") {
      res.end(
        JSON.stringify({
          data: {
            publication: {
              id: "pub-sub-1",
              ownerUserId: "user-editor",
              title: "No Wave Quarterly",
              subtitle: "",
              defaultLocale: "zh-CN",
            },
            viewerUserId: "user-editor",
            isPublicationEditor: true,
            submissions: [],
            assignedToMe: [],
            mySubmissions: [],
            serializationPlans: [],
            stats: {
              total: 0,
              received: 0,
              inReview: 0,
              revisionRequested: 0,
              accepted: 0,
              declined: 0,
              withdrawn: 0,
              slaBreached: 0,
              slaWarning: 0,
            },
          },
        }),
      );
      return;
    }
    if (nextStatus === 200 || nextStatus === 201) {
      res.end(JSON.stringify({ data: { ok: true } }));
      return;
    }
    res.end(JSON.stringify({ error: { code: "ERR", message: "Backend error" } }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const prevApiBase = process.env.API_BASE_URL;
  process.env.API_BASE_URL = `http://127.0.0.1:${addr.port}`;

  const futureSession = Math.floor(Date.now() / 1000) + 3600;
  const authCookie = `nw_session=${futureSession}; nw_access=test-access-token`;

  try {
    // 200 ready
    nextStatus = 200;
    const ready = await loadSubmissionsDeskState(
      new Request("http://127.0.0.1:4173/write/submissions", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(ready.status, "ready");
    assert.equal(lastMethod, "GET");
    assert.ok(lastPath.startsWith("/api/v1/me/submissions/desk"));

    // 403 forbidden
    nextStatus = 403;
    const forbidden = await loadSubmissionsDeskState(
      new Request("http://127.0.0.1:4173/write/submissions", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(forbidden.status, "forbidden");

    // 404 not_found
    nextStatus = 404;
    const notFound = await loadSubmissionsDeskState(
      new Request("http://127.0.0.1:4173/write/submissions", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(notFound.status, "not_found");

    // 503 unavailable
    nextStatus = 503;
    const unavailable = await loadSubmissionsDeskState(
      new Request("http://127.0.0.1:4173/write/submissions", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(unavailable.status, "unavailable");

    // BFF rejects cross-origin POST with 403
    nextStatus = 200;
    const crossOriginRes = await bffAction(
      makeBffActionArgs(
        new Request("http://127.0.0.1:4173/api/authoring/submissions", {
          method: "POST",
          headers: {
            origin: "https://evil.example",
            cookie: authCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({ intent: "create_submission", title: "X" }),
        }),
      ),
    );
    assert.equal(crossOriginRes.status, 403);

    // BFF proxies valid same-origin create_submission intent
    nextStatus = 201;
    const createRes = await bffAction(
      makeBffActionArgs(
        new Request("http://127.0.0.1:4173/api/authoring/submissions", {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:4173",
            cookie: authCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            intent: "submit_manuscript",
            authorName: "A",
            title: "T",
            bodyText: "Body",
          }),
        }),
      ),
    );
    assert.equal(createRes.status, 201);
    assert.equal(lastMethod, "POST");
    assert.equal(lastPath, "/api/v1/me/submissions");

    // BFF proxies delete_serialization_plan as DELETE
    nextStatus = 200;
    const delRes = await bffAction(
      makeBffActionArgs(
        new Request("http://127.0.0.1:4173/api/authoring/submissions", {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:4173",
            cookie: authCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            intent: "delete_serialization_plan",
            planId: "plan-1",
            publicationId: "pub-sub-1",
          }),
        }),
      ),
    );
    assert.equal(delRes.status, 200);
    assert.equal(lastMethod, "DELETE");
    assert.equal(lastPath, "/api/v1/me/submissions/serializations/plan-1?publicationId=pub-sub-1");
  } finally {
    if (prevApiBase === undefined) {
      delete process.env.API_BASE_URL;
    } else {
      process.env.API_BASE_URL = prevApiBase;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
