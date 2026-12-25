/**
 * Newsletter Studio Route & BFF Integration Tests (`write.newsletter.tsx` +
 * `api.authoring.newsletter.ts`).
 *
 * Verifies:
 * 1. ZERO hardcoded demo arrays (`INITIAL_DRAFT`, `INITIAL_SUBSCRIBERS`,
 *    `INITIAL_STATS`, `INITIAL_EVENTS`) remain in `write.newsletter.tsx`.
 * 2. Unauthenticated access redirects to `/sign-in?next=%2Fwrite%2Fnewsletter`
 *    with `PRIVATE_PAGE_HEADERS`.
 * 3. Authenticated `loader` fetches real persisted backend snapshot and
 *    accurately distinguishes 200 ready, 403 forbidden, 404 not found, and
 *    503 unavailable states.
 * 4. BFF `/api/authoring/newsletter` rejects cross-origin writes (403) and
 *    proxies authenticated mutations to the API.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import test from "node:test";
import { loadNewsletterStudioState } from "../app/lib/newsletter-studio-loader.ts";
import { action as bffAction } from "../app/routes/api.authoring.newsletter.ts";

test("write.newsletter.tsx contains zero hardcoded demo fixtures", () => {
  const source = readFileSync(
    new URL("../app/routes/write.newsletter.tsx", import.meta.url),
    "utf8",
  );
  for (const forbidden of [
    "INITIAL_DRAFT",
    "INITIAL_SUBSCRIBERS",
    "INITIAL_STATS",
    "INITIAL_EVENTS",
    "冬夜港口来信",
    "林晚照",
  ]) {
    assert.equal(
      source.includes(forbidden),
      false,
      `Hardcoded demo fixture "${forbidden}" must not exist in write.newsletter.tsx`,
    );
  }
});

test("write.newsletter.tsx loader redirects unauthenticated visitors to sign-in", async () => {
  const request = new Request("http://127.0.0.1:4173/write/newsletter");
  let thrown: unknown;
  try {
    await loadNewsletterStudioState(request);
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown instanceof Response);
  assert.equal(thrown.status, 302);
  assert.equal(thrown.headers.get("location"), "/sign-in?next=%2Fwrite%2Fnewsletter");
  assert.ok((thrown.headers.get("cache-control") ?? "").includes("no-store"));
});

test("write.newsletter.tsx loader and BFF proxy real backend 200 / 403 / 404 / 503 states", async () => {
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
              id: "pub-real-1",
              ownerUserId: "user-1",
              title: "Real Persisted Dispatch",
              subtitle: "",
              fromName: "Editor",
              defaultLocale: "zh-CN",
            },
            drafts: [],
            subscribers: [],
            suppressions: [],
            campaigns: [],
            deliveries: [],
            optInOutbox: [],
            calendarEvents: [],
            stats: {
              totalSubscribers: 0,
              activeSubscribers: 0,
              pendingOptInSubscribers: 0,
              suppressedCount: 0,
              patronSubscribers: 0,
              queuedDeliveries: 0,
              retryingDeliveries: 0,
              acceptedDeliveries: 0,
              deliveredCount: 0,
              failedDeliveries: 0,
              bouncedCount: 0,
              complainedCount: 0,
              pendingOptInEmails: 0,
              failedOptInEmails: 0,
            },
            mailCapability: { enabled: false, provider: null, ready: false, reason: "disabled" },
          },
        }),
      );
      return;
    }
    if (nextStatus === 200 && req.method === "POST") {
      res.end(JSON.stringify({ data: { id: "draft-real-1", status: "draft" } }));
      return;
    }
    res.end(
      JSON.stringify({
        error: {
          code: nextStatus === 403 ? "PUBLICATION_FORBIDDEN" : "PUBLICATION_NOT_FOUND",
          message: "Simulated backend status",
        },
      }),
    );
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
    const ready = await loadNewsletterStudioState(
      new Request("http://127.0.0.1:4173/write/newsletter", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(ready.status, "ready");
    if (ready.status !== "ready") throw new Error("unreachable");
    assert.equal(ready.snapshot.publication.id, "pub-real-1");
    assert.equal(ready.snapshot.mailCapability.ready, false);

    // 403 forbidden
    nextStatus = 403;
    const forbidden = await loadNewsletterStudioState(
      new Request("http://127.0.0.1:4173/write/newsletter?publicationId=pub-other", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(forbidden.status, "forbidden");

    // 404 not found
    nextStatus = 404;
    const notFound = await loadNewsletterStudioState(
      new Request("http://127.0.0.1:4173/write/newsletter?publicationId=pub-missing", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(notFound.status, "not_found");

    // 503 unavailable
    nextStatus = 503;
    const unavailable = await loadNewsletterStudioState(
      new Request("http://127.0.0.1:4173/write/newsletter", {
        headers: { cookie: authCookie },
      }),
    );
    assert.equal(unavailable.status, "unavailable");

    // BFF rejects cross-origin POST (403)
    const crossOrigin = await bffAction({
      request: new Request("http://127.0.0.1:4173/api/authoring/newsletter", {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          cookie: authCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ intent: "save_draft", issueNumber: 1, subject: "X", markdownBody: "Y" }),
      }),
      params: {},
      context: {},
    } as never);
    assert.equal(crossOrigin.status, 403);

    // BFF proxies same-origin save_draft POST to /api/v1/me/newsletter/drafts
    nextStatus = 200;
    const saved = await bffAction({
      request: new Request("http://127.0.0.1:4173/api/authoring/newsletter", {
        method: "POST",
        headers: {
          origin: "http://127.0.0.1:4173",
          cookie: authCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          intent: "save_draft",
          issueNumber: 1,
          subject: "Saved via BFF",
          markdownBody: "Body",
        }),
      }),
      params: {},
      context: {},
    } as never);
    assert.equal(saved.status, 200);
    assert.equal(lastMethod, "POST");
    assert.equal(lastPath, "/api/v1/me/newsletter/drafts");
  } finally {
    if (prevApiBase === undefined) {
      delete process.env.API_BASE_URL;
    } else {
      process.env.API_BASE_URL = prevApiBase;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
