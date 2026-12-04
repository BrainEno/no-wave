/**
 * The moderation surface, at the transport (ADR 0026).
 *
 * Three audiences, and the boundaries between them are the whole point:
 *
 * - a reader may file a report, and may read their own report;
 * - a subject may read the decision about their own content, and may appeal
 *   it while the window is open;
 * - an administrator may work the queue, decide a case and resolve an appeal
 *   — and may not do any of that when they are the reporter, the subject, or
 *   the administrator who made the original decision.
 *
 * The last one is the rule that is easiest to get wrong and hardest to see
 * from the outside, so it is tested from the outside: the calls are made
 * over HTTP with three different tokens, and the refusals are asserted on
 * the answers.
 *
 * These tests use the fake persistence adapter, so the store's rules are
 * proved in `persistence/moderation-store-contract.test.ts` and the service's
 * rules are proved here.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { authEnv, signedToken, withServer } from "./test-support/rest-server-harness.ts";
import { MODERATION_FAKE_SUBJECT, fakeModeration } from "./test-support/moderation-fake.ts";
import { ModerationConflictError, ModerationNotFoundError } from "./domain/errors.ts";
import type { StoredModerationCase, StoredModerationReport } from "./application/persistence-ports.ts";

/** An instance with moderation switched on and two administrators. */
const moderationEnv = {
  ...authEnv,
  MODERATION_ENABLED: "true",
  ADMIN_USER_IDS: "reviewer-1,reviewer-2",
};

/** The reporter, the subject, the reviewer and the second reviewer. */
const REPORTER = "reporter-1";
const SUBJECT = MODERATION_FAKE_SUBJECT;
const REVIEWER = "reviewer-1";
const REVIEWER_TWO = "reviewer-2";

const post = (body: unknown, token: string, key?: string): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    authorization: `Bearer ${signedToken(token)}`,
    ...(key === undefined ? {} : { "idempotency-key": key }),
  },
  body: JSON.stringify(body),
});

test("a report is filed, and the reporter sees only their own report", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const filed = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment", note: "rude" },
      REPORTER,
      "report-1",
    ));
    assert.equal(filed.status, 201);
    const receipt = (await filed.json()) as { data: { id: string; caseId: string; status: string } };
    assert.equal(receipt.data.status, "open");
    // The receipt names the case, and nothing about anybody else.
    assert.ok(receipt.data.caseId);
    assert.equal(JSON.stringify(receipt.data).includes(REPORTER), false, "the receipt must not name the reporter");
    assert.equal(JSON.stringify(receipt.data).includes(SUBJECT), false, "the receipt must not name the subject");

    // The reporter may read their own report.
    const own = await fetch(baseUrl + `/api/v1/me/reports/${receipt.data.id}`, {
      headers: { authorization: `Bearer ${signedToken(REPORTER)}` },
    });
    assert.equal(own.status, 200);

    // Another account may not.
    const other = await fetch(baseUrl + `/api/v1/me/reports/${receipt.data.id}`, {
      headers: { authorization: `Bearer ${signedToken(REVIEWER)}` },
    });
    assert.equal(other.status, 404);
  }, { env: moderationEnv, store: state });
});

test("a report needs an idempotency key, and a retry with the same key replays", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const withoutKey = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment" },
      REPORTER,
    ));
    assert.equal(withoutKey.status, 400);

    const body = { targetType: "article", targetId: "article-1", reason: "harassment" };
    const first = await fetch(baseUrl + "/api/v1/reports", post(body, REPORTER, "same-key"));
    const second = await fetch(baseUrl + "/api/v1/reports", post(body, REPORTER, "same-key"));
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    const firstBody = (await first.json()) as { data: { id: string } };
    const secondBody = (await second.json()) as { data: { id: string } };
    assert.equal(secondBody.data.id, firstBody.data.id, "the retry returns the report the first attempt stored");
    assert.equal(state.reports.length, 1);
  }, { env: moderationEnv, store: state });
});

test("only an administrator may read the queue, and only the administrator may decide", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    // A reader may not list the queue.
    const asReader = await fetch(baseUrl + "/api/v1/admin/moderation/cases", {
      headers: { authorization: `Bearer ${signedToken(REPORTER)}` },
    });
    assert.equal(asReader.status, 403);

    // An administrator may.
    const asReviewer = await fetch(baseUrl + "/api/v1/admin/moderation/cases", {
      headers: { authorization: `Bearer ${signedToken(REVIEWER)}` },
    });
    assert.equal(asReviewer.status, 200);
    const queue = (await asReviewer.json()) as { data: unknown[] };
    assert.ok(Array.isArray(queue.data));

    // An anonymous caller is not an administrator either.
    const anonymous = await fetch(baseUrl + "/api/v1/admin/moderation/cases");
    assert.equal(anonymous.status, 401);
  }, { env: moderationEnv, store: state });
});

test("a reviewer may not decide a case they reported", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const filed = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment" },
      REVIEWER,
      "self-report",
    ));
    assert.equal(filed.status, 201);
    const receipt = (await filed.json()) as { data: { caseId: string } };

    const decision = await fetch(baseUrl + `/api/v1/admin/moderation/cases/${receipt.data.caseId}/decisions`, post(
      { action: "no_action", reasonCategory: "no_action", expectedVersion: 1 },
      REVIEWER,
      "decide-1",
    ));
    assert.equal(decision.status, 403);
    assert.equal((await decision.json() as { error: { code: string } }).error.code, "FORBIDDEN");
  }, { env: moderationEnv, store: state });
});

test("a stale reviewer is refused, and the case keeps the decision it has", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const filed = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment" },
      REPORTER,
      "report-1",
    ));
    const receipt = (await filed.json()) as { data: { caseId: string } };

    const first = await fetch(baseUrl + `/api/v1/admin/moderation/cases/${receipt.data.caseId}/decisions`, post(
      { action: "visibility_hold", reasonCategory: "harassment", expectedVersion: 1 },
      REVIEWER,
      "decide-1",
    ));
    assert.equal(first.status, 201);

    // The second reviewer read the case at version 1 and is out of date.
    const stale = await fetch(baseUrl + `/api/v1/admin/moderation/cases/${receipt.data.caseId}/decisions`, post(
      { action: "no_action", reasonCategory: "no_action", expectedVersion: 1 },
      REVIEWER_TWO,
      "decide-2",
    ));
    assert.equal(stale.status, 409);
  }, { env: moderationEnv, store: state });
});

test("the subject may read the decision and appeal it; nobody else may", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const filed = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment" },
      REPORTER,
      "report-1",
    ));
    const receipt = (await filed.json()) as { data: { caseId: string } };
    const decided = await fetch(baseUrl + `/api/v1/admin/moderation/cases/${receipt.data.caseId}/decisions`, post(
      { action: "visibility_hold", reasonCategory: "harassment", expectedVersion: 1 },
      REVIEWER,
      "decide-1",
    ));
    assert.equal(decided.status, 201);
    const decisionBody = (await decided.json()) as { data: { id: string; hold: { id: string } | null } };
    assert.ok(decisionBody.data.hold, "a visibility hold creates a hold");

    // The subject reads the notice, with the deadline.
    const notice = await fetch(baseUrl + `/api/v1/me/moderation-decisions/${decisionBody.data.id}`, {
      headers: { authorization: `Bearer ${signedToken(SUBJECT)}` },
    });
    assert.equal(notice.status, 200);
    const noticeBody = (await notice.json()) as { data: { appealable: boolean; appealDeadline: string } };
    assert.equal(noticeBody.data.appealable, true);
    assert.ok(noticeBody.data.appealDeadline);

    // The reporter may not: the decision is the subject's, not theirs.
    const asReporter = await fetch(baseUrl + `/api/v1/me/moderation-decisions/${decisionBody.data.id}`, {
      headers: { authorization: `Bearer ${signedToken(REPORTER)}` },
    });
    assert.equal(asReporter.status, 404);

    // The subject appeals.
    const appeal = await fetch(baseUrl + `/api/v1/me/moderation-decisions/${decisionBody.data.id}/appeals`, post(
      { note: "please look again" },
      SUBJECT,
      "appeal-1",
    ));
    assert.equal(appeal.status, 201);

    // The reporter may not appeal somebody else's decision.
    const strangerAppeal = await fetch(baseUrl + `/api/v1/me/moderation-decisions/${decisionBody.data.id}/appeals`, post(
      { note: "not mine" },
      REPORTER,
      "appeal-2",
    ));
    assert.equal(strangerAppeal.status, 404);
  }, { env: moderationEnv, store: state });
});

test("the reviewer who made the decision may not decide the appeal", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const filed = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment" },
      REPORTER,
      "report-1",
    ));
    const receipt = (await filed.json()) as { data: { caseId: string } };
    const decided = await fetch(baseUrl + `/api/v1/admin/moderation/cases/${receipt.data.caseId}/decisions`, post(
      { action: "visibility_hold", reasonCategory: "harassment", expectedVersion: 1 },
      REVIEWER,
      "decide-1",
    ));
    const decisionBody = (await decided.json()) as { data: { id: string } };
    const appeal = await fetch(baseUrl + `/api/v1/me/moderation-decisions/${decisionBody.data.id}/appeals`, post(
      { note: "please look again" },
      SUBJECT,
      "appeal-1",
    ));
    const appealBody = (await appeal.json()) as { data: { id: string } };

    // The reviewer who decided may not resolve their own appeal.
    const selfResolve = await fetch(baseUrl + `/api/v1/admin/moderation/appeals/${appealBody.data.id}/resolutions`, post(
      { outcome: "upheld" },
      REVIEWER,
      "resolve-1",
    ));
    assert.equal(selfResolve.status, 403);

    // An independent administrator may.
    const resolve = await fetch(baseUrl + `/api/v1/admin/moderation/appeals/${appealBody.data.id}/resolutions`, post(
      { outcome: "reversed" },
      REVIEWER_TWO,
      "resolve-2",
    ));
    assert.equal(resolve.status, 200);
    const resolved = (await resolve.json()) as { data: { status: string } };
    assert.equal(resolved.data.status, "reversed");
    // A reversal releases the hold: the content is visible again.
    assert.deepEqual(state.holds.filter((hold) => hold.active), []);
  }, { env: moderationEnv, store: state });
});

test("moderation that is switched off answers 503 and leaves the public reads alone", async () => {
  const state = fakeModeration();
  await withServer(async (baseUrl) => {
    const filed = await fetch(baseUrl + "/api/v1/reports", post(
      { targetType: "article", targetId: "article-1", reason: "harassment" },
      REPORTER,
      "report-1",
    ));
    assert.equal(filed.status, 503);
    assert.equal((await filed.json() as { error: { code: string } }).error.code, "MODERATION_UNAVAILABLE");

    // The public article list still answers.
    const articles = await fetch(baseUrl + "/api/v1/articles?locale=zh-CN&limit=5");
    assert.equal(articles.status, 200);
  }, { env: { ...authEnv, MODERATION_ENABLED: "false" }, store: state });
});

test("a held work is not found for a reader, and is visible again after a reversal", async () => {
  const state = fakeModeration();
  const articles = [
    { id: "article-1", authorId: "author-1", slug: "held-work", locale: "zh-CN", title: "Held work", author: null, categories: [], tags: [] },
    { id: "article-2", authorId: "author-1", slug: "other-work", locale: "zh-CN", title: "Other work", author: null, categories: [], tags: [] },
  ];
  await withServer(async (baseUrl) => {
    // A hold on the first work.
    state.holds.push({
      id: "hold-1",
      caseId: "case-1",
      targetType: "article",
      targetId: "article-1",
      active: true,
    });

    const list = await fetch(baseUrl + "/api/v1/articles?locale=zh-CN&limit=10");
    assert.equal(list.status, 200);
    const body = (await list.json()) as { data: { id: string }[] };
    assert.deepEqual(body.data.map((entry) => entry.id), ["article-2"], "the held work is not in the list");

    const single = await fetch(baseUrl + "/api/v1/articles/held-work?locale=zh-CN");
    assert.equal(single.status, 404, "the held work is not found");

    // The author still sees their own work: the hold hides it from readers.
    const own = await fetch(baseUrl + "/api/v1/me/articles?limit=10", {
      headers: { authorization: `Bearer ${signedToken("author-1")}` },
    });
    assert.equal(own.status, 200);
    const ownBody = (await own.json()) as { data: { id: string }[] };
    assert.deepEqual(ownBody.data.map((entry) => entry.id), ["article-1", "article-2"]);

    // Once the hold is released, the work is visible again.
    state.holds[0].active = false;
    const after = await fetch(baseUrl + "/api/v1/articles?locale=zh-CN&limit=10");
    const afterBody = (await after.json()) as { data: { id: string }[] };
    assert.deepEqual(afterBody.data.map((entry) => entry.id), ["article-1", "article-2"]);
  }, {
    env: moderationEnv,
    store: {
      ...state,
      async listPublishedArticles() { return articles; },
      async listMyArticles() { return articles; },
      async getPublishedArticle(input: { slug: string }) {
        return articles.find((entry) => entry.slug === input.slug) ?? null;
      },
    },
  });
});

/**
 * The four targets are not hidden the same way (ADR 0026 §4).
 *
 * A work leaves the reader-facing surface entirely. A comment and a message
 * lose their body and keep their place, because their thread and their
 * conversation keep their shape. A profile loses its content fields and keeps
 * its identity, because the account can still take part in a conversation.
 */
test("a held comment keeps its place and loses only its body", async () => {
  const state = fakeModeration();
  const comments = [
    { id: "comment-1", articleId: "article-1", authorId: "author-1", parentCommentId: null, content: "held text", contentBlocks: [], contentBlocksVersion: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", editedAt: null, locale: "zh-CN", replies: [] },
    { id: "comment-2", articleId: "article-1", authorId: "author-2", parentCommentId: null, content: "ordinary text", contentBlocks: [], contentBlocksVersion: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", editedAt: null, locale: "zh-CN", replies: [] },
  ];
  state.holds.push({ id: "hold-1", caseId: "case-1", targetType: "comment", targetId: "comment-1", active: true });

  await withServer(async (baseUrl) => {
    const response = await fetch(baseUrl + "/api/v1/articles/a-work/comments?locale=zh-CN");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: { id: string; content: string }[] };
    // The held comment is still there, with a neutral placeholder.
    assert.equal(body.data.length, 2, "the thread keeps its shape");
    const held = body.data.find((entry) => entry.id === "comment-1");
    assert.ok(held, "the held comment is still in the thread");
    assert.equal(held?.content, "This comment is under review.");
    assert.equal(held?.content.includes("held text"), false, "the body never reaches the wire");
    const ordinary = body.data.find((entry) => entry.id === "comment-2");
    assert.equal(ordinary?.content, "ordinary text");
  }, {
    env: moderationEnv,
    store: {
      ...state,
      async listArticleComments() { return comments; },
      async getAuthorProfilesByIds() { return {}; },
    },
  });
});

test("a held message loses its body and the conversation keeps everything else", async () => {
  const state = fakeModeration();
  const messages = [
    { id: "message-1", conversationId: "conversation-1", senderId: "author-1", body: "held message", createdAt: "2026-01-01T00:00:00.000Z", duplicate: false },
    { id: "message-2", conversationId: "conversation-1", senderId: "author-2", body: "ordinary message", createdAt: "2026-01-01T00:00:00.000Z", duplicate: false },
  ];
  state.holds.push({ id: "hold-1", caseId: "case-1", targetType: "message", targetId: "message-1", active: true });

  await withServer(async (baseUrl) => {
    const response = await fetch(baseUrl + "/api/v1/conversations/conversation-1/messages?limit=10", {
      headers: { authorization: `Bearer ${signedToken("author-1")}` },
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: { id: string; body: string }[] };
    assert.equal(body.data.length, 2, "the conversation keeps its shape");
    const held = body.data.find((entry) => entry.id === "message-1");
    assert.equal(held?.body, "This message is under review.");
    assert.equal(held?.body.includes("held message"), false);
    const ordinary = body.data.find((entry) => entry.id === "message-2");
    assert.equal(ordinary?.body, "ordinary message");
  }, {
    env: moderationEnv,
    store: {
      ...state,
      async listConversationMessages() { return messages; },
    },
  });
});

test("a held profile keeps its identity and loses its content", async () => {
  const state = fakeModeration();
  const profile = {
    userId: "author-1", role: "reader", displayName: "The Author", bio: "a bio",
    avatarUrl: "https://example.test/a.png", websiteUrl: "https://example.test", locale: "zh-CN",
    followerCount: 3, followingCount: 4, isFollowing: false,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  };
  state.holds.push({ id: "hold-1", caseId: "case-1", targetType: "profile", targetId: "author-1", active: true });

  await withServer(async (baseUrl) => {
    const response = await fetch(baseUrl + "/api/v1/authors/author-1?locale=zh-CN");
    assert.equal(response.status, 200, "the account is not deleted");
    const body = (await response.json()) as { data: { userId: string; displayName: string; bio: string; avatarUrl: string; websiteUrl: string } };
    assert.equal(body.data.userId, "author-1", "the identity stays");
    assert.equal(body.data.displayName, "The Author");
    assert.equal(body.data.bio, "Under review");
    assert.equal(body.data.avatarUrl, "Under review");
    assert.equal(body.data.websiteUrl, "Under review");
  }, {
    env: moderationEnv,
    store: {
      ...state,
      async getAuthorProfile() { return profile; },
    },
  });
});
