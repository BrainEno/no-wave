import assert from "node:assert/strict";
import test from "node:test";

import {
  handleAccountEmailChangeRequest,
  handleAccountEmailVerificationRequest,
  handleAccountOtherSessionsEndRequest,
  handleAccountPasswordChangeRequest,
  handleAccountSessionEndRequest,
} from "../src/account.ts";
import { handleAuthRequest } from "../src/auth.ts";
import {
  handleAuthoringArticleRequest,
  handleAuthoringArticlesRequest,
  handleAuthoringNotionFetchRequest,
  handleAuthoringNotionImportRequest,
  handleAuthoringNotionOAuthRequest,
  handleAuthoringRestoreRequest,
} from "../src/authoring.ts";
import { handleCatalogueRestoreRequest } from "../src/catalogue.ts";
import { handleArticleCommentsRequest, handleCommentUpdateRequest } from "../src/comments.ts";
import { handleAuthoringFeaturedRequest } from "../src/curate.ts";
import { handleUserFollowRequest } from "../src/follows.ts";
import { handleArticleLikeRequest } from "../src/likes.ts";
import { handleMediaDeleteRequest, handleMediaUploadRequest } from "../src/media.ts";
import {
  handleConversationReadRequest,
  handleSendMessageRequest,
  handleStartConversationRequest,
} from "../src/messages.ts";
import { handleNotificationReadRequest, handleNotificationsReadAllRequest } from "../src/notifications.ts";
import { handleNotionJobRequest, handleNotionJobsRequest } from "../src/notion-jobs.ts";
import { handleAuthoringProfileRequest } from "../src/profile.ts";
import { handleArticleViewRequest } from "../src/views.ts";
import type { ApiProxyConfig } from "../src/api.ts";

/**
 * Every browser-facing mutation refuses a foreign origin and accepts its own.
 *
 * The refusal is the CSRF defence, so it is asserted per route rather than per
 * helper: a helper can be right while a route forgets to call it, and that is
 * exactly the failure this file exists to catch. Three routes consulted the
 * forwarded scheme once and the rest did not, so the same deployment answered
 * `403 ORIGIN_REJECTED` to legitimate writes on some routes and to none on
 * others — and every hosted shape terminates TLS at an edge, so the routes that
 * forgot were broken in production and only worked in the local HTTP tests.
 *
 * The request below is the shape a TLS-terminating edge produces: plain HTTP to
 * the process, the browser's `Host` and `Origin`, and the edge's
 * `X-Forwarded-Proto: https`. The API origin points at a closed port, so a
 * request that survives the origin check fails later with a transport error
 * instead of touching a real service — the assertion is about the origin
 * verdict, not about what happens afterwards.
 */

const HOST = "app.example.test";
const BROWSER_ORIGIN = `https://${HOST}`;
/** A port nothing listens on: the upstream attempt fails fast. */
const config: ApiProxyConfig = { apiBaseUrl: "http://127.0.0.1:1", upstreamTimeoutMs: 200 };

type Mutation = {
  name: string;
  method: string;
  path: string;
  run: (request: Request) => Promise<Response>;
};

const MUTATIONS: Mutation[] = [
  {
    name: "POST /api/auth/login",
    method: "POST",
    path: "/api/auth/login",
    run: (request) => handleAuthRequest(request, "login", config),
  },
  {
    name: "POST /api/authoring/articles",
    method: "POST",
    path: "/api/authoring/articles",
    run: (request) => handleAuthoringArticlesRequest(request, config),
  },
  {
    name: "PUT /api/authoring/articles/:id",
    method: "PUT",
    path: "/api/authoring/articles/9f1c0b1e-0000-4000-8000-000000000001",
    run: (request) => handleAuthoringArticleRequest(request, { id: "9f1c0b1e-0000-4000-8000-000000000001" }, config),
  },
  {
    name: "POST /api/authoring/articles/:id/restore",
    method: "POST",
    path: "/api/authoring/articles/9f1c0b1e-0000-4000-8000-000000000001/restore",
    run: (request) => handleAuthoringRestoreRequest(request, { id: "9f1c0b1e-0000-4000-8000-000000000001" }, config),
  },
  {
    name: "POST /api/authoring/notion-import",
    method: "POST",
    path: "/api/authoring/notion-import",
    run: (request) => handleAuthoringNotionImportRequest(request, config),
  },
  {
    name: "POST /api/authoring/notion-fetch",
    method: "POST",
    path: "/api/authoring/notion-fetch",
    run: (request) => handleAuthoringNotionFetchRequest(request, config),
  },
  {
    // The `start` action, not `status`: the status route answers a GET and
    // never reaches the origin check, so it would prove nothing here. The
    // start route is the POST that does check the origin.
    name: "POST /api/authoring/notion-oauth/start",
    method: "POST",
    path: "/api/authoring/notion-oauth/start",
    run: (request) => handleAuthoringNotionOAuthRequest(request, "start", config),
  },
  {
    name: "PUT /api/authoring/featured",
    method: "PUT",
    path: "/api/authoring/featured",
    run: (request) => handleAuthoringFeaturedRequest(request, config),
  },
  {
    name: "PUT /api/authoring/profile",
    method: "PUT",
    path: "/api/authoring/profile",
    run: (request) => handleAuthoringProfileRequest(request, config),
  },
  {
    name: "POST /api/authoring/email-verification",
    method: "POST",
    path: "/api/authoring/email-verification",
    run: (request) => handleAccountEmailVerificationRequest(request, config),
  },
  {
    name: "PUT /api/authoring/password",
    method: "PUT",
    path: "/api/authoring/password",
    run: (request) => handleAccountPasswordChangeRequest(request, config),
  },
  {
    name: "PUT /api/authoring/email",
    method: "PUT",
    path: "/api/authoring/email",
    run: (request) => handleAccountEmailChangeRequest(request, config),
  },
  {
    name: "DELETE /api/authoring/sessions/:id",
    method: "DELETE",
    path: "/api/authoring/sessions/9f1c0b1e-0000-4000-8000-000000000002",
    run: (request) => handleAccountSessionEndRequest(request, { sessionId: "9f1c0b1e-0000-4000-8000-000000000002" }, config),
  },
  {
    name: "DELETE /api/authoring/sessions/end-others",
    method: "DELETE",
    path: "/api/authoring/sessions/end-others",
    run: (request) => handleAccountOtherSessionsEndRequest(request, config),
  },
  {
    name: "POST /api/articles/:slug/comments",
    method: "POST",
    path: "/api/articles/some-work/comments",
    run: (request) => handleArticleCommentsRequest(request, { slug: "some-work" }, config),
  },
  {
    name: "PATCH /api/comments/:id",
    method: "PATCH",
    path: "/api/comments/9f1c0b1e-0000-4000-8000-000000000003",
    run: (request) => handleCommentUpdateRequest(request, { id: "9f1c0b1e-0000-4000-8000-000000000003" }, config),
  },
  {
    name: "POST /api/authoring/catalogue/:id/restore",
    method: "POST",
    path: "/api/authoring/catalogue/9f1c0b1e-0000-4000-8000-000000000004/restore",
    run: (request) => handleCatalogueRestoreRequest(request, { id: "9f1c0b1e-0000-4000-8000-000000000004" }, config),
  },
  {
    name: "PUT /api/articles/:slug/like",
    method: "PUT",
    path: "/api/articles/some-work/like",
    run: (request) => handleArticleLikeRequest(request, { slug: "some-work" }, config),
  },
  {
    name: "POST /api/articles/:slug/views",
    method: "POST",
    path: "/api/articles/some-work/views",
    run: (request) => handleArticleViewRequest(request, { slug: "some-work" }, config),
  },
  {
    name: "POST /api/users/:userId/follow",
    method: "POST",
    path: "/api/users/some-author/follow",
    run: (request) => handleUserFollowRequest(request, { targetUserId: "some-author" }, config),
  },
  {
    name: "POST /api/authoring/media",
    method: "POST",
    path: "/api/authoring/media",
    run: (request) => handleMediaUploadRequest(request, config),
  },
  {
    name: "DELETE /api/authoring/media/:id",
    method: "DELETE",
    path: "/api/authoring/media/9f1c0b1e-0000-4000-8000-000000000005",
    run: (request) => handleMediaDeleteRequest(request, { id: "9f1c0b1e-0000-4000-8000-000000000005" }, config),
  },
  {
    name: "POST /api/notifications/read-all",
    method: "POST",
    path: "/api/notifications/read-all",
    run: (request) => handleNotificationsReadAllRequest(request, config),
  },
  {
    name: "PUT /api/notifications/:id/read",
    method: "PUT",
    path: "/api/notifications/9f1c0b1e-0000-4000-8000-000000000006/read",
    run: (request) => handleNotificationReadRequest(request, { id: "9f1c0b1e-0000-4000-8000-000000000006" }, config),
  },
  {
    name: "POST /api/authoring/notion-jobs",
    method: "POST",
    path: "/api/authoring/notion-jobs",
    run: (request) => handleNotionJobsRequest(request, config),
  },
  {
    name: "DELETE /api/authoring/notion-jobs/:id",
    method: "DELETE",
    path: "/api/authoring/notion-jobs/9f1c0b1e-0000-4000-8000-000000000007",
    run: (request) => handleNotionJobRequest(request, { id: "9f1c0b1e-0000-4000-8000-000000000007" }, config),
  },
  {
    name: "POST /api/inbox",
    method: "POST",
    path: "/api/inbox",
    run: (request) => handleStartConversationRequest(request, config),
  },
  {
    name: "POST /api/inbox/:id/messages",
    method: "POST",
    path: "/api/inbox/9f1c0b1e-0000-4000-8000-000000000008/messages",
    run: (request) => handleSendMessageRequest(request, { conversationId: "9f1c0b1e-0000-4000-8000-000000000008" }, config),
  },
  {
    name: "PUT /api/inbox/:id/read",
    method: "PUT",
    path: "/api/inbox/9f1c0b1e-0000-4000-8000-000000000008/read",
    run: (request) => handleConversationReadRequest(request, { conversationId: "9f1c0b1e-0000-4000-8000-000000000008" }, config),
  },
];

/** The request an edge-terminated deployment delivers. */
function edgeRequest(path: string, method: string, origin: string | null, forwardedProto: string | null): Request {
  const headers = new Headers({
    host: HOST,
    "content-type": "application/json",
    cookie: "nw_access=access-token; nw_refresh=refresh-token",
    "idempotency-key": "same-origin-routes",
  });
  if (origin !== null) headers.set("origin", origin);
  if (forwardedProto !== null) headers.set("x-forwarded-proto", forwardedProto);
  return new Request(`http://${HOST}${path}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : "{}",
  });
}

for (const mutation of MUTATIONS) {
  test(`${mutation.name} accepts its own origin behind a TLS-terminating edge`, async () => {
    const response = await mutation.run(edgeRequest(mutation.path, mutation.method, BROWSER_ORIGIN, "https"));
    assert.notEqual(response.status, 403,
      `${mutation.name} answered 403 to a same-origin request behind TLS termination`);
  });

  test(`${mutation.name} refuses a foreign origin behind a TLS-terminating edge`, async () => {
    const response = await mutation.run(edgeRequest(mutation.path, mutation.method, "https://attacker.example", "https"));
    assert.equal(response.status, 403, `${mutation.name} did not refuse a cross-origin request`);
    const body = await response.json() as { error?: { code?: string } };
    assert.equal(body.error?.code, "ORIGIN_REJECTED");
  });

  test(`${mutation.name} refuses a request with no origin at all`, async () => {
    const response = await mutation.run(edgeRequest(mutation.path, mutation.method, null, "https"));
    assert.equal(response.status, 403, `${mutation.name} did not refuse a request without an Origin`);
  });
}

test("a scheme downgrade is refused even when the edge reports the browser's scheme", async () => {
  const response = await MUTATIONS[0]!.run(edgeRequest("/api/auth/login", "POST", `http://${HOST}`, "https"));
  assert.equal(response.status, 403, "an http origin must not pass a same-origin check under https");
});

test("a forwarded scheme the edge did not set does not widen the check", async () => {
  const request = new Request(`http://${HOST}/api/auth/login`, {
    method: "POST",
    headers: {
      host: HOST,
      origin: BROWSER_ORIGIN,
      "content-type": "application/json",
      "x-forwarded-proto": "javascript",
    },
    body: "{}",
  });
  const response = await handleAuthRequest(request, "login", config);
  assert.equal(response.status, 403, "an unusable forwarded scheme must fall back, not widen the check");
});
