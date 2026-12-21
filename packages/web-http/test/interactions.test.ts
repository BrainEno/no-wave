import assert from "node:assert/strict";
import test from "node:test";
import type { ApiProxyConfig } from "../src/api.ts";
import {
  INTERACTION_EXPECTED_ACTOR_HEADER,
  handleMyCommentsRequest,
  handleMyFollowGraphRequest,
  interactionGraphPath,
  myCommentsPath,
  parseInteractionLimit,
} from "../src/interactions.ts";
import { handleCommentDeleteRequest } from "../src/comments.ts";
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from "../src/policy.ts";
import { API_BASE, TOKENS, assertNoStore, json, stubFetch } from "./helpers.ts";

/**
 * A stub that routes on the **exact** upstream path.
 *
 * The shared `stubFetch` matches by substring, and `api/v1/me` is a substring
 * of `api/v1/me/following` — so the identity check would answer the read as
 * well. These routes are exactly the ones where that distinction matters.
 */
function pathStub(routes: Record<string, () => Response>): { fetchImpl: (input: string, init?: RequestInit) => Promise<Response>; calls: { url: string; init: RequestInit | undefined }[] } {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  return {
    calls,
    async fetchImpl(input: string, init?: RequestInit) {
      calls.push({ url: input, init });
      const path = new URL(input).pathname;
      const handler = routes[path];
      if (handler) return handler();
      return json({ error: { code: "NOT_STUBBED", message: `no stub for ${path}` } }, 404);
    },
  };
}

/**
 * 我的互动 — the BFF seam for the account's own follow graph and comments
 * (ADR 0072).
 *
 * The properties under test are the ones a reader can observe:
 *
 *   1. **The account is never named by the browser.** The upstream path carries
 *      no id, so there is nothing for a caller to change.
 *   2. **A pinned account is a precondition, not a credential.** A page that
 *      pinned one account and a cookie that now belongs to somebody else is
 *      answered `409 ACCOUNT_CHANGED` — and the identity check uses the same
 *      token as the read.
 *   3. **A bad parameter is refused here.** A limit the API would reject, a
 *      locale it does not serve, a cursor it cannot read: each is a `400` next
 *      to the page rather than an upstream failure.
 */
const ACTOR = "8ce12a12-4422-4b34-84df-7f808cddf901";
const OTHER = "ac2e902e-7821-44d1-a682-318b4e8fccd0";
const HEADER = INTERACTION_EXPECTED_ACTOR_HEADER;
const COMMENT = "3f0d2a51-9c04-4a2e-9d5b-6c1b8a2d4e70";

function withCookie(headers: Headers): Headers {
  headers.set("cookie", `${ACCESS_TOKEN_COOKIE}=${TOKENS.accessToken}; ${REFRESH_TOKEN_COOKIE}=${TOKENS.refreshToken}`);
  return headers;
}

function graphRequest(options: { relation?: string; locale?: string | null; limit?: string | null; actor?: string | null; method?: string } = {}): Request {
  const headers = withCookie(new Headers({ origin: "https://no-wave.test", host: "no-wave.test" }));
  if (options.actor !== null) headers.set(HEADER, options.actor ?? ACTOR);
  const query = new URLSearchParams();
  if (options.locale !== undefined && options.locale !== null) query.set("locale", options.locale);
  if (options.limit !== undefined && options.limit !== null) query.set("limit", options.limit);
  const search = query.toString();
  return new Request(
    `https://no-wave.test/api/authoring/interactions/${options.relation ?? "following"}${search ? `?${search}` : ""}`,
    { method: options.method ?? "GET", headers },
  );
}

function commentsRequest(options: { locale?: string | null; limit?: string | null; cursor?: string | null; actor?: string | null; method?: string } = {}): Request {
  const headers = withCookie(new Headers({ origin: "https://no-wave.test", host: "no-wave.test" }));
  if (options.actor !== null) headers.set(HEADER, options.actor ?? ACTOR);
  const query = new URLSearchParams();
  if (options.locale !== undefined && options.locale !== null) query.set("locale", options.locale);
  if (options.limit !== undefined && options.limit !== null) query.set("limit", options.limit);
  if (options.cursor !== undefined && options.cursor !== null) query.set("cursor", options.cursor);
  const search = query.toString();
  return new Request(
    `https://no-wave.test/api/authoring/interactions/comments${search ? `?${search}` : ""}`,
    { method: options.method ?? "GET", headers },
  );
}

const config: ApiProxyConfig = { apiBaseUrl: API_BASE };

test("the upstream path carries no account id: the API derives the account", () => {
  const path = interactionGraphPath("following", "zh-CN", 50);
  assert.equal(path, "api/v1/me/following?locale=zh-CN&limit=50");
  assert.ok(!path.includes(ACTOR), "the account must not travel in the path");
  assert.equal(interactionGraphPath("followers", "en", 20), "api/v1/me/followers?locale=en&limit=20");
});

test("an absent cursor is omitted rather than sent empty", () => {
  assert.equal(myCommentsPath("zh-CN", 20, null), "api/v1/me/comments?locale=zh-CN&limit=20");
  assert.equal(
    myCommentsPath("zh-CN", 20, "Y3Vyc29y"),
    "api/v1/me/comments?locale=zh-CN&limit=20&cursor=Y3Vyc29y",
  );
});

test("a limit the API would refuse is refused here", () => {
  assert.equal(parseInteractionLimit(null, 20, 100), 20);
  assert.equal(parseInteractionLimit("0", 20, 100), null);
  assert.equal(parseInteractionLimit("101", 20, 100), null);
  assert.equal(parseInteractionLimit("-1", 20, 100), null);
  assert.equal(parseInteractionLimit("abc", 20, 100), null);
  assert.equal(parseInteractionLimit("100", 20, 100), 100);
});

test("a follow graph is forwarded to the account's own endpoint", async () => {
  const stub = pathStub({
    "/api/v1/me": () => json({ data: { id: ACTOR } }),
    "/api/v1/me/following": () => json({ data: [{ userId: OTHER, displayName: "另一位" }] }),
  });
  const response = await handleMyFollowGraphRequest(
    graphRequest(),
    { relation: "following" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: [{ userId: OTHER, displayName: "另一位" }] });
  assertNoStore(response);
  assert.equal(stub.calls.length, 2, "the identity check and the read");
  assert.equal(stub.calls[0].url, `${API_BASE}/api/v1/me`);
  assert.equal(stub.calls[1].url, `${API_BASE}/api/v1/me/following?locale=zh-CN&limit=50`);
});

test("a pinned account that no longer matches is answered ACCOUNT_CHANGED", async () => {
  const stub = pathStub({
    "/api/v1/me": () => json({ data: { id: OTHER } }),
    "/api/v1/me/following": () => json({ data: [] }),
  });
  const response = await handleMyFollowGraphRequest(
    graphRequest(),
    { relation: "following" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, "ACCOUNT_CHANGED");
  assert.equal(stub.calls.length, 1, "only the identity check may reach the API");
  assert.equal(stub.calls[0].url, `${API_BASE}/api/v1/me`);
});

test("the identity check and the read use the same token", async () => {
  const stub = pathStub({
    "/api/v1/me": () => json({ data: { id: ACTOR } }),
    "/api/v1/me/followers": () => json({ data: [] }),
  });
  const response = await handleMyFollowGraphRequest(
    graphRequest({ relation: "followers" }),
    { relation: "followers" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 200);
  assert.equal(stub.calls.length, 2);
  const identity = new Headers(stub.calls[0].init?.headers).get("authorization");
  const read = new Headers(stub.calls[1].init?.headers).get("authorization");
  assert.equal(identity, read);
  assert.ok(identity?.startsWith("Bearer "));
});

test("an unusable pinned account is refused before anything is forwarded", async () => {
  const stub = stubFetch({ "api/v1/me": () => json({ data: { id: ACTOR } }) });
  const response = await handleMyFollowGraphRequest(
    graphRequest({ actor: "not a valid id" }),
    { relation: "following" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 400);
  assert.equal(stub.calls.length, 0, "nothing may reach the API");
});

test("a relation outside the vocabulary is refused", async () => {
  const stub = stubFetch({});
  const response = await handleMyFollowGraphRequest(
    graphRequest({ relation: "friends" }),
    { relation: "friends" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 400);
  assert.equal(stub.calls.length, 0);
});

test("a locale the API does not serve is refused", async () => {
  const stub = stubFetch({});
  const response = await handleMyFollowGraphRequest(
    graphRequest({ locale: "fr" }),
    { relation: "following", locale: "fr" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 400);
  assert.equal(stub.calls.length, 0);
});

test("a write to a read-only list is refused with the method named", async () => {
  const stub = stubFetch({});
  const response = await handleMyFollowGraphRequest(
    graphRequest({ method: "POST" }),
    { relation: "following" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 405);
  assert.equal(stub.calls.length, 0);
});

test("the account's own comments are forwarded with the cursor intact", async () => {
  const stub = pathStub({
    "/api/v1/me": () => json({ data: { id: ACTOR } }),
    "/api/v1/me/comments": () => json({ data: [] }),
  });
  const response = await handleMyCommentsRequest(
    commentsRequest({ cursor: "Y3Vyc29y" }),
    { cursor: "Y3Vyc29y" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 200);
  assert.equal(stub.calls[1].url, `${API_BASE}/api/v1/me/comments?locale=zh-CN&limit=20&cursor=Y3Vyc29y`);
});

test("a cursor that is not a token is refused here", async () => {
  const stub = stubFetch({});
  const response = await handleMyCommentsRequest(
    commentsRequest({ cursor: "not a cursor!" }),
    { cursor: "not a cursor!" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 400);
  assert.equal(stub.calls.length, 0);
});

test("a signed-out reader gets the API's own 401, not an empty list", async () => {
  const stub = stubFetch({
    "api/v1/me/comments": () => json({ error: { code: "UNAUTHENTICATED", message: "Authentication is required." } }, 401),
  });
  const response = await handleMyCommentsRequest(
    commentsRequest({ actor: null }),
    {},
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 401);
  assertNoStore(response);
});

test("withdrawing a comment is a DELETE with no body and the same-origin rule", async () => {
  const stub = stubFetch({ "api/v1/comments/": () => json({ data: { deleted: true } }) });
  const headers = withCookie(new Headers({ origin: "https://no-wave.test", host: "no-wave.test" }));
  const response = await handleCommentDeleteRequest(
    new Request(`https://no-wave.test/api/authoring/comments/${COMMENT}`, { method: "DELETE", headers }),
    { id: COMMENT, locale: "zh-CN" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 200);
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].url, `${API_BASE}/api/v1/comments/${COMMENT}?locale=zh-CN`);
  assert.equal(stub.calls[0].init?.method, "DELETE");
  assert.equal(stub.calls[0].init?.body, undefined, "the verb is the withdrawal; the body carries nothing");
});

test("a withdrawal from another origin is refused before anything is forwarded", async () => {
  const stub = stubFetch({});
  const headers = withCookie(new Headers({ origin: "https://elsewhere.test", host: "no-wave.test" }));
  const response = await handleCommentDeleteRequest(
    new Request(`https://no-wave.test/api/authoring/comments/${COMMENT}`, { method: "DELETE", headers }),
    { id: COMMENT },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 403);
  assert.equal(stub.calls.length, 0);
});

test("a comment id that is not a UUID is refused here", async () => {
  const stub = stubFetch({});
  const headers = withCookie(new Headers({ origin: "https://no-wave.test", host: "no-wave.test" }));
  const response = await handleCommentDeleteRequest(
    new Request("https://no-wave.test/api/authoring/comments/not-a-uuid", { method: "DELETE", headers }),
    { id: "not-a-uuid" },
    { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl },
  );
  assert.equal(response.status, 400);
  assert.equal(stub.calls.length, 0);
});

test("an unconfigured API is answered as unavailable, not as an empty list", async () => {
  const response = await handleMyFollowGraphRequest(
    graphRequest(),
    { relation: "following" },
    {},
  );
  assert.equal(response.status, 503);
});
