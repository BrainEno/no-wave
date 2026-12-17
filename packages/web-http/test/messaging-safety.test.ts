import assert from "node:assert/strict";
import test from "node:test";

import {
  MESSAGE_RECEIVING_MODES,
  handleBlockRequest,
  handleBlocksRequest,
  handleDeactivationRequest,
  handleMessagePreferencesRequest,
  handleRevokeMessageRequest,
  parseBlockBody,
  parsePreferenceBody,
} from "../src/messages.ts";
import { ACCESS_TOKEN_COOKIE } from "../src/policy.ts";
import { API_BASE, TOKENS, json, stubFetch } from "./helpers.ts";

/**
 * The ADR 0070 proxy contract.
 *
 * These are the routes that let a reader act on the safety relations: withdraw
 * a message, block somebody, set what may reach them, and switch the account
 * off. What they have in common is the shape of the risk:
 *
 *   - a write is refused **before** it leaves the browser when it is
 *     cross-origin, because the upstream's session cookie is what makes it
 *     possible;
 *   - the actor is never named by the client. The block body carries the
 *     person being blocked and nothing else, and the upstream decides who the
 *     blocker is;
 *   - a malformed body is refused here rather than sent, so a caller with a
 *     bug gets a `400` that names the field instead of a `500` from a
 *     constraint three hops away.
 */
const CONVERSATION = "c81407b1-4680-469d-9de4-2c34f042081c";
const MESSAGE = "9b63db5c-5fe2-4639-9037-b8c6d88ec767";

const SIGNED_IN = `${ACCESS_TOKEN_COOKIE}=${TOKENS.accessToken}`;

function request(
  path: string,
  options: { method?: string; cookie?: string; origin?: string | null; body?: unknown; contentType?: string } = {},
): Request {
  const headers: Record<string, string> = { host: "no-wave.test", accept: "application/json" };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.origin !== null) headers.origin = options.origin ?? "https://no-wave.test";
  if (options.body !== undefined) headers["content-type"] = options.contentType ?? "application/json";
  return new Request(`https://no-wave.test${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) }),
  });
}

function config(stub: ReturnType<typeof stubFetch>) {
  return { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl };
}

test("withdrawing a message forwards the conversation and the message", async () => {
  const stub = stubFetch({ "revoke": () => json({ data: { id: MESSAGE, body: "" } }) });
  const response = await handleRevokeMessageRequest(
    request(`/api/inbox/${CONVERSATION}/messages/${MESSAGE}/revoke`, { method: "POST", cookie: SIGNED_IN }),
    { conversationId: CONVERSATION, messageId: MESSAGE },
    config(stub),
  );
  assert.equal(response.status, 200);
  assert.match(stub.calls[0].url, new RegExp(`api/v1/conversations/${CONVERSATION}/messages/${MESSAGE}/revoke$`));
  assert.equal(stub.calls[0].init?.method, "POST");
});

test("a withdrawal needs a same-origin request and well-formed ids", async () => {
  const stub = stubFetch({ "revoke": () => json({ data: {} }) });
  const crossOrigin = await handleRevokeMessageRequest(
    request(`/api/inbox/${CONVERSATION}/messages/${MESSAGE}/revoke`, { method: "POST", cookie: SIGNED_IN, origin: "https://elsewhere.test" }),
    { conversationId: CONVERSATION, messageId: MESSAGE },
    config(stub),
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal(stub.calls.length, 0, "a cross-origin withdrawal must not leave the browser");

  const badConversation = await handleRevokeMessageRequest(
    request("/api/inbox/nope/messages/x/revoke", { method: "POST", cookie: SIGNED_IN }),
    { conversationId: "nope", messageId: "x" },
    config(stub),
  );
  assert.equal(badConversation.status, 400);

  const badMessage = await handleRevokeMessageRequest(
    request(`/api/inbox/${CONVERSATION}/messages/x/revoke`, { method: "POST", cookie: SIGNED_IN }),
    { conversationId: CONVERSATION, messageId: "x" },
    config(stub),
  );
  assert.equal(badMessage.status, 400);
  assert.equal(stub.calls.length, 0);
});

test("a withdrawal answers the API's own refusal unchanged", async () => {
  const refused = { error: { code: "MESSAGE_REVOKE_WINDOW_CLOSED", message: "This message can no longer be withdrawn." } };
  const stub = stubFetch({ "revoke": () => json(refused, 409) });
  const response = await handleRevokeMessageRequest(
    request(`/api/inbox/${CONVERSATION}/messages/${MESSAGE}/revoke`, { method: "POST", cookie: SIGNED_IN }),
    { conversationId: CONVERSATION, messageId: MESSAGE },
    config(stub),
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), refused);
});

test("a block names the person to block and nothing else", async () => {
  const stub = stubFetch({ "api/v1/blocks": () => json({ data: { blockerId: "me", blockedId: "them" } }, 201) });
  const response = await handleBlocksRequest(
    request("/api/blocks", { method: "POST", cookie: SIGNED_IN, body: { userId: "them" } }),
    config(stub),
  );
  assert.equal(response.status, 201);
  assert.equal(stub.calls[0].init?.body, JSON.stringify({ userId: "them" }));

  // A body that tries to name the blocker is refused, not silently corrected.
  const named = await handleBlocksRequest(
    request("/api/blocks", { method: "POST", cookie: SIGNED_IN, body: { userId: "them", blockerId: "somebody-else" } }),
    config(stub),
  );
  assert.equal(named.status, 400);
});

test("listing blocks is a read and needs no origin", async () => {
  const stub = stubFetch({ "api/v1/blocks": () => json({ data: [] }) });
  const response = await handleBlocksRequest(request("/api/blocks", { cookie: SIGNED_IN, origin: null }), config(stub));
  assert.equal(response.status, 200);
  assert.equal(stub.calls[0].init?.method, "GET");
});

test("lifting a block forwards the id and refuses a cross-origin request", async () => {
  const stub = stubFetch({ "api/v1/blocks": () => json({ data: { deleted: true } }) });
  const refused = await handleBlockRequest(
    request("/api/blocks/them", { method: "DELETE", cookie: SIGNED_IN, origin: "https://elsewhere.test" }),
    { userId: "them" },
    config(stub),
  );
  assert.equal(refused.status, 403);
  assert.equal(stub.calls.length, 0);

  const response = await handleBlockRequest(
    request("/api/blocks/them", { method: "DELETE", cookie: SIGNED_IN }),
    { userId: "them" },
    config(stub),
  );
  assert.equal(response.status, 200);
  assert.match(stub.calls[0].url, /api\/v1\/blocks\/them$/);
  assert.equal(stub.calls[0].init?.method, "DELETE");
});

test("a receiving preference accepts only the three modes", async () => {
  const stub = stubFetch({ "api/v1/message-preferences": () => json({ data: { mode: "none" } }) });
  for (const mode of MESSAGE_RECEIVING_MODES) {
    const response = await handleMessagePreferencesRequest(
      request("/api/message-preferences", { method: "PUT", cookie: SIGNED_IN, body: { mode } }),
      new URL("https://no-wave.test/api/message-preferences"),
      config(stub),
    );
    assert.equal(response.status, 200, mode);
  }

  const unsupported = await handleMessagePreferencesRequest(
    request("/api/message-preferences", { method: "PUT", cookie: SIGNED_IN, body: { mode: "sometimes" } }),
    new URL("https://no-wave.test/api/message-preferences"),
    config(stub),
  );
  assert.equal(unsupported.status, 400);
  assert.match(((await unsupported.json()) as { error: { message: string } }).error.message, /all, following_only, none/);
});

test("a per-conversation preference names the conversation in the query", async () => {
  const stub = stubFetch({ "api/v1/message-preferences": () => json({ data: { mode: "all" } }) });
  const response = await handleMessagePreferencesRequest(
    request(`/api/message-preferences?conversationId=${CONVERSATION}`, { cookie: SIGNED_IN }),
    new URL(`https://no-wave.test/api/message-preferences?conversationId=${CONVERSATION}`),
    config(stub),
  );
  assert.equal(response.status, 200);
  assert.match(stub.calls[0].url, /conversationId=/);
});

test("deactivating the account clears the session cookies", async () => {
  const stub = stubFetch({ "api/v1/me/deactivation": () => json({ data: { ok: true, revokedSessions: 2 } }) });
  const response = await handleDeactivationRequest(
    request("/api/me/deactivation", { method: "POST", cookie: SIGNED_IN }),
    config(stub),
  );
  assert.equal(response.status, 200);
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.length >= 3, "the access token, the refresh token and the session marker all go");
  assert.ok(cookies.every((cookie) => cookie.includes("Max-Age=0")));
});

test("the body parsers refuse what the API would refuse", () => {
  assert.deepEqual(parseBlockBody({ userId: "them" }), { ok: true, json: JSON.stringify({ userId: "them" }) });
  assert.equal(parseBlockBody({ userId: "them", blockerId: "me" }).ok, false);
  assert.equal(parseBlockBody({ userId: "" }).ok, false);
  assert.equal(parseBlockBody({ userId: " them" }).ok, false);
  assert.equal(parseBlockBody({}).ok, false);
  assert.equal(parseBlockBody(null).ok, false);

  assert.equal(parsePreferenceBody({ mode: "all" }).ok, true);
  assert.equal(parsePreferenceBody({ mode: "none", conversationId: "c" }).ok, true);
  assert.equal(parsePreferenceBody({ mode: "sometimes" }).ok, false);
  assert.equal(parsePreferenceBody({ mode: "all", extra: 1 }).ok, false);
});
