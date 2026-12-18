/**
 * The REST surface of ADR 0070.
 *
 * The persistence contract (`messaging-semantics-contract.test.ts`) proves the
 * stores behave; this file proves the **transport** does what the decision
 * says, which is a different question with a different failure mode:
 *
 * - the new routes exist, answer the documented status, and derive the actor
 *   from the token rather than from the body;
 * - the new domain errors reach the client as their own codes, not as an
 *   opaque `500` (a domain error missing from the central map degrades into a
 *   `500`, and this file is what catches that);
 * - a withdrawn message is read as an **empty body plus `revokedAt`**, never
 *   as the tombstone text the database holds;
 * - the reply and quote references reach the store, and a reference that is
 *   not a UUID never does.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { authEnv, signedToken, withServer } from "./test-support/rest-server-harness.ts";
import { MessageBlockedError, MessageRevokeWindowClosedError } from "./domain/errors.ts";

const CONVERSATION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MESSAGE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

/** The message the fake store answers with, in the stored shape. */
function storedMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: MESSAGE_ID, conversationId: CONVERSATION_ID, senderId: "writer-user",
    body: "你好", createdAt: "2026-01-03T00:00:00.000Z",
    replyToMessageId: null, quotedMessageId: null, revokedAt: null,
    ...overrides,
  };
}

test("withdrawing a message answers an empty body and a withdrawal time", async () => {
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  await withServer(async (baseUrl) => {
    const authorization = "Bearer " + signedToken("writer-user");
    const response = await fetch(
      `${baseUrl}/api/v1/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/revoke`,
      { method: "POST", headers: { authorization } },
    );
    assert.equal(response.status, 200);
    // The tombstone text the database holds is never what a client reads: an
    // empty body plus `revokedAt` is the whole contract (ADR 0070 §6).
    assert.deepEqual(await response.json(), {
      data: {
        id: MESSAGE_ID, conversationId: CONVERSATION_ID, senderId: "writer-user",
        body: "", createdAt: "2026-01-03T00:00:00.000Z",
        replyToMessageId: null, quotedMessageId: null, revokedAt: "2026-01-03T00:01:00.000Z",
      },
    });
  }, {
    env: authEnv,
    store: {
      async revokeMessage(args) {
        calls.push({ method: "revokeMessage", args });
        return storedMessage({ body: "[withdrawn]", revokedAt: "2026-01-03T00:01:00.000Z" });
      },
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.args.actorId, "writer-user", "the actor comes from the token");
  assert.equal(calls[0]?.args.conversationId, CONVERSATION_ID);
  assert.equal(calls[0]?.args.messageId, MESSAGE_ID);
  assert.equal(typeof calls[0]?.args.windowSeconds, "number");
});

test("a message that is not there answers 404, and one that is not the caller's answers the same", async () => {
  await withServer(async (baseUrl) => {
    const authorization = "Bearer " + signedToken("writer-user");
    const response = await fetch(
      `${baseUrl}/api/v1/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/revoke`,
      { method: "POST", headers: { authorization } },
    );
    assert.equal(response.status, 404);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "NOT_FOUND");
  }, {
    env: authEnv,
    store: {
      // The store answers `null` for "not yours" as well as for "not there":
      // the withdrawal right is the authorship, and it is not a thing to probe.
      async revokeMessage() { return null; },
    },
  });
});

test("a withdrawal outside the window answers its own code, not a generic failure", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/v1/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/revoke`,
      { method: "POST", headers: { authorization: "Bearer " + signedToken("writer-user") } },
    );
    // 409, with a code the client can act on: this one is not retryable.
    assert.equal(response.status, 409);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      "MESSAGE_REVOKE_WINDOW_CLOSED",
    );
  }, {
    env: authEnv,
    store: {
      async revokeMessage() { throw new MessageRevokeWindowClosedError(); },
    },
  });
});

test("a blocked conversation answers MESSAGE_BLOCKED, not a generic 403", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST",
      headers: { authorization: "Bearer " + signedToken("writer-user"), "content-type": "application/json", "idempotency-key": "blocked-1" },
      body: JSON.stringify({ body: "还在吗" }),
    });
    assert.equal(response.status, 403);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "MESSAGE_BLOCKED");
  }, {
    env: authEnv,
    store: {
      async persistMessage() { throw new MessageBlockedError(); },
    },
  });
});

test("a reply and a quote reach the store, and a malformed reference never does", async () => {
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  await withServer(async (baseUrl) => {
    const authorization = "Bearer " + signedToken("writer-user");
    const headers = { authorization, "content-type": "application/json", "idempotency-key": "reply-1" };
    const sent = await fetch(`${baseUrl}/api/v1/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST", headers,
      body: JSON.stringify({
        body: "回复",
        replyToMessageId: "11111111-1111-4111-8111-111111111111",
        quotedMessageId: "22222222-2222-4222-8222-222222222222",
      }),
    });
    assert.equal(sent.status, 201);

    // A reference that is not a UUID is refused at the door: the store would
    // have to parse it anyway, and a client that sent one has a bug.
    const malformed = await fetch(`${baseUrl}/api/v1/conversations/${CONVERSATION_ID}/messages`, {
      method: "POST", headers: { ...headers, "idempotency-key": "reply-2" },
      body: JSON.stringify({ body: "回复", replyToMessageId: "not-a-uuid" }),
    });
    assert.equal(malformed.status, 400);
  }, {
    env: authEnv,
    store: {
      async persistMessage(args) {
        calls.push({ method: "persistMessage", args });
        return storedMessage();
      },
    },
  });

  assert.equal(calls.length, 1, "the malformed reference must not reach the store");
  assert.equal(calls[0]?.args.replyToMessageId, "11111111-1111-4111-8111-111111111111");
  assert.equal(calls[0]?.args.quotedMessageId, "22222222-2222-4222-8222-222222222222");
});

test("blocks and receiving preferences are the caller's own, and never anybody else's", async () => {
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  await withServer(async (baseUrl) => {
    const authorization = "Bearer " + signedToken("writer-user");
    const jsonHeaders = { authorization, "content-type": "application/json" };

    const listed = await fetch(`${baseUrl}/api/v1/blocks`, { headers: { authorization } });
    assert.equal(listed.status, 200);
    assert.deepEqual(await listed.json(), {
      data: [{ blockerId: "writer-user", blockedId: "reader-user", createdAt: "2026-01-01T00:00:00.000Z" }],
    });

    const created = await fetch(`${baseUrl}/api/v1/blocks`, {
      method: "POST", headers: jsonHeaders, body: JSON.stringify({ userId: "reader-user" }),
    });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), {
      data: { blockerId: "writer-user", blockedId: "reader-user", createdAt: "2026-01-01T00:00:00.000Z" },
    });

    // A body that names somebody else is refused: the block is recorded from
    // the caller's side, and the caller is never named by the client.
    const named = await fetch(`${baseUrl}/api/v1/blocks`, {
      method: "POST", headers: { ...jsonHeaders, "idempotency-key": "block-2" },
      body: JSON.stringify({ userId: "reader-user", blockerId: "someone-else" }),
    });
    assert.equal(named.status, 400);

    const removed = await fetch(`${baseUrl}/api/v1/blocks/reader-user`, { method: "DELETE", headers: { authorization } });
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { data: { deleted: true } });

    const preference = await fetch(`${baseUrl}/api/v1/message-preferences`, {
      method: "PUT", headers: jsonHeaders, body: JSON.stringify({ mode: "none" }),
    });
    assert.equal(preference.status, 200);
    assert.deepEqual(await preference.json(), {
      data: { userId: "writer-user", conversationId: null, mode: "none", updatedAt: "2026-01-01T00:00:00.000Z" },
    });

    // An unsupported mode is refused at the door rather than by a constraint.
    const unsupported = await fetch(`${baseUrl}/api/v1/message-preferences`, {
      method: "PUT", headers: jsonHeaders, body: JSON.stringify({ mode: "sometimes" }),
    });
    assert.equal(unsupported.status, 400);

    const scoped = await fetch(`${baseUrl}/api/v1/message-preferences?conversationId=${CONVERSATION_ID}`, {
      headers: { authorization },
    });
    assert.equal(scoped.status, 200);
  }, {
    env: authEnv,
    store: {
      async listMessageBlocks(args) {
        calls.push({ method: "listMessageBlocks", args });
        return [{ blockerId: "writer-user", blockedId: "reader-user", createdAt: "2026-01-01T00:00:00.000Z" }];
      },
      async createMessageBlock(args) {
        calls.push({ method: "createMessageBlock", args });
        return { blockerId: args.actorId, blockedId: args.blockedUserId, createdAt: "2026-01-01T00:00:00.000Z" };
      },
      async deleteMessageBlock(args) {
        calls.push({ method: "deleteMessageBlock", args });
        return true;
      },
      async getMessageReceivingPreference(args) {
        calls.push({ method: "getMessageReceivingPreference", args });
        return { userId: args.actorId, conversationId: args.conversationId ?? null, mode: "none", updatedAt: "2026-01-01T00:00:00.000Z" };
      },
      async setMessageReceivingPreference(args) {
        calls.push({ method: "setMessageReceivingPreference", args });
        return { userId: args.actorId, conversationId: args.conversationId ?? null, mode: args.mode, updatedAt: "2026-01-01T00:00:00.000Z" };
      },
    },
  });

  for (const call of calls) {
    assert.equal(call.args.actorId, "writer-user", `${call.method} must act as the signed-in account`);
  }
  assert.deepEqual(calls.find((call) => call.method === "createMessageBlock")?.args, {
    actorId: "writer-user", blockedUserId: "reader-user",
  });
});

test("deactivating the account is the caller's own, and it answers what it ended", async () => {
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/me/deactivation`, {
      method: "POST", headers: { authorization: "Bearer " + signedToken("writer-user") },
    });
    assert.equal(response.status, 200);
    // ADR 0071 §3: the receipt is queued with the deactivation, in the same
    // transaction. The answer says so, because "did the notice get queued" is
    // the question the caller actually has.
    assert.deepEqual(await response.json(), { data: { ok: true, revokedSessions: 3, receiptQueued: true } });
  }, {
    env: authEnv,
    store: {
      async isSessionRevoked() { return false; },
      async setIdentityAccountStatus(args) {
        calls.push({ method: "setIdentityAccountStatus", args });
        return { updated: true, revokedSessions: 3 };
      },
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.args.userId, "writer-user");
  assert.equal(calls[0]?.args.status, "deactivated");
});

test("a conversation's nested last message is serialized like any other message", async () => {
  // The conversation list, the conversation detail and the answer to opening
  // a conversation all carry a `lastMessage`. It is a message, so it obeys
  // the message contract: a withdrawn one reads as an empty body plus
  // `revokedAt`, never as the `[withdrawn]` tombstone the database holds
  // (ADR 0070 §6). The three routes used to pass the stored row straight
  // through, which leaked the tombstone text into a field the OpenAPI
  // document declares as a standard `Message`.
  const withdrawn = storedMessage({
    body: "[withdrawn]", revokedAt: "2026-01-03T00:01:00.000Z",
  });
  const conversation = {
    id: CONVERSATION_ID,
    createdBy: "writer-user",
    participantIds: ["writer-user", "reader-user"],
    createdAt: "2026-01-03T00:00:00.000Z",
    lastActivityAt: "2026-01-03T00:01:00.000Z",
    unreadCount: 1,
    lastMessage: withdrawn,
  };
  const expected = {
    id: CONVERSATION_ID,
    createdBy: "writer-user",
    participantIds: ["writer-user", "reader-user"],
    createdAt: "2026-01-03T00:00:00.000Z",
    lastActivityAt: "2026-01-03T00:01:00.000Z",
    unreadCount: 1,
    lastMessage: {
      id: MESSAGE_ID, conversationId: CONVERSATION_ID, senderId: "writer-user",
      body: "", createdAt: "2026-01-03T00:00:00.000Z",
      replyToMessageId: null, quotedMessageId: null, revokedAt: "2026-01-03T00:01:00.000Z",
    },
  };

  await withServer(async (baseUrl) => {
    const authorization = "Bearer " + signedToken("writer-user");

    const created = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json", "idempotency-key": "conversation-1" },
      body: JSON.stringify({ participantIds: ["reader-user"] }),
    });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), { data: expected });

    const listed = await fetch(`${baseUrl}/api/v1/conversations`, { headers: { authorization } });
    assert.equal(listed.status, 200);
    assert.deepEqual(await listed.json(), { data: [expected] });

    const detail = await fetch(`${baseUrl}/api/v1/conversations/${CONVERSATION_ID}`, { headers: { authorization } });
    assert.equal(detail.status, 200);
    assert.deepEqual(await detail.json(), { data: expected });
  }, {
    env: authEnv,
    store: {
      async createConversation() { return conversation; },
      async listConversations() { return [conversation]; },
      async getConversation() { return conversation; },
    },
  });
});

test("a conversation without a last message answers a null, not a missing field", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/conversations`, {
      headers: { authorization: "Bearer " + signedToken("writer-user") },
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { data: Array<{ lastMessage: unknown }> };
    assert.equal(body.data[0]?.lastMessage, null);
  }, {
    env: authEnv,
    store: {
      async listConversations() {
        return [{
          id: CONVERSATION_ID, createdBy: "writer-user",
          participantIds: ["writer-user", "reader-user"],
          createdAt: "2026-01-03T00:00:00.000Z", lastActivityAt: "2026-01-03T00:00:00.000Z",
          unreadCount: 0, lastMessage: null,
        }];
      },
    },
  });
});
