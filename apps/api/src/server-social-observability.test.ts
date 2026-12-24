/**
 * End-to-end HTTP integration tests for social observability metrics:
 * messaging (create/send/reply/revoke/read), follow graph (follow/unfollow/reads),
 * and article comments (create/reply/edit/delete) scraped from live `/metrics`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { authEnv, signedToken, withServer } from "./test-support/rest-server-harness.ts";
import { auditPrometheusCardinality } from "./infrastructure/social-observability-reporter.ts";

test("live /metrics exports exact messaging, social graph, and comment counters with zero PII", async () => {
  const convId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const msg1Id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const msg2Id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const comment1Id = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const comment2Id = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const secretActorId = "secret-actor-user-991";
  const targetUserId = "target-author-user-882";

  const mockStore = {
    async isSessionRevoked() { return false; },
    async listActiveHolds() { return []; },
    async createConversation() {
      return {
        id: convId,
        createdBy: secretActorId,
        participantIds: [secretActorId, targetUserId],
        createdAt: "2026-12-23T10:00:00.000Z",
        lastActivityAt: "2026-12-23T10:00:00.000Z",
        unreadCount: 0,
        lastMessage: null,
      };
    },
    async persistMessage(input: { body: string; replyToMessageId?: string | null; quotedMessageId?: string | null }) {
      const isReply = Boolean(input.replyToMessageId || input.quotedMessageId);
      return {
        id: isReply ? msg2Id : msg1Id,
        conversationId: convId,
        senderId: secretActorId,
        body: input.body,
        createdAt: "2026-12-23T10:01:00.000Z",
        replyToMessageId: input.replyToMessageId ?? null,
        quotedMessageId: input.quotedMessageId ?? null,
        revokedAt: null,
      };
    },
    async revokeMessage() {
      return {
        id: msg1Id,
        conversationId: convId,
        senderId: secretActorId,
        body: "[withdrawn]",
        createdAt: "2026-12-23T10:01:00.000Z",
        replyToMessageId: null,
        quotedMessageId: null,
        revokedAt: "2026-12-23T10:02:00.000Z",
      };
    },
    async markConversationAsRead() {
      return { conversationId: convId, unreadCount: 0 };
    },
    async followUser() { return; },
    async unfollowUser() { return; },
    async getAuthorProfile(input: { userId: string }) {
      return {
        userId: input.userId,
        displayName: "Target Author",
        bio: "Literary essayist",
        followerCount: 12,
        followingCount: 4,
        isFollowing: true,
      };
    },
    async listFollowing() {
      return [{
        userId: targetUserId,
        displayName: "Target Author",
        bio: "Literary essayist",
        followerCount: 12,
        followingCount: 4,
        isFollowing: true,
      }];
    },
    async listFollowers() {
      return [{
        userId: targetUserId,
        displayName: "Target Author",
        bio: "Literary essayist",
        followerCount: 12,
        followingCount: 4,
        isFollowing: true,
      }];
    },
    async createArticleComment(input: { content: string; parentCommentId?: string | null }) {
      return {
        id: input.parentCommentId ? comment2Id : comment1Id,
        authorId: secretActorId,
        content: input.content,
        createdAt: "2026-12-23T10:05:00.000Z",
        editedAt: null,
        author: { displayName: "Secret Actor", username: "secret-actor" },
        replies: [],
      };
    },
    async updateArticleComment(input: { content: string }) {
      return {
        id: comment1Id,
        authorId: secretActorId,
        content: input.content,
        createdAt: "2026-12-23T10:05:00.000Z",
        editedAt: "2026-12-23T10:06:00.000Z",
        author: { displayName: "Secret Actor", username: "secret-actor" },
        replies: [],
      };
    },
    async deleteArticleComment() { return true; },
  };

  await withServer(async (baseUrl) => {
    const auth = "Bearer " + signedToken(secretActorId);
    const jsonHeaders = { authorization: auth, "content-type": "application/json" };

    // 1. Messaging: create conversation, send standard message, send reply, revoke, mark read
    const cRes = await fetch(baseUrl + "/api/v1/conversations", {
      method: "POST",
      headers: { ...jsonHeaders, "idempotency-key": "obs-conv-1" },
      body: JSON.stringify({ participantIds: [targetUserId] }),
    });
    assert.equal(cRes.status, 201);

    const m1Res = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages`, {
      method: "POST",
      headers: { ...jsonHeaders, "idempotency-key": "obs-msg-1" },
      body: JSON.stringify({ body: "Hello from Round 7" }),
    });
    assert.equal(m1Res.status, 201);

    const m2Res = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages`, {
      method: "POST",
      headers: { ...jsonHeaders, "idempotency-key": "obs-msg-2" },
      body: JSON.stringify({ body: "Replying to message 1", replyToMessageId: msg1Id }),
    });
    assert.equal(m2Res.status, 201);

    const revRes = await fetch(`${baseUrl}/api/v1/conversations/${convId}/messages/${msg1Id}/revoke`, {
      method: "POST",
      headers: { authorization: auth },
    });
    assert.equal(revRes.status, 200);

    const readRes = await fetch(`${baseUrl}/api/v1/conversations/${convId}/read`, {
      method: "PUT",
      headers: { authorization: auth },
    });
    assert.equal(readRes.status, 200);

    // 2. Social graph: follow, unfollow, list following, list followers
    const fRes = await fetch(`${baseUrl}/api/v1/users/${targetUserId}/follow?locale=zh-CN`, {
      method: "POST",
      headers: { authorization: auth },
    });
    assert.equal(fRes.status, 200);

    const ufRes = await fetch(`${baseUrl}/api/v1/users/${targetUserId}/follow?locale=zh-CN`, {
      method: "DELETE",
      headers: { authorization: auth },
    });
    assert.equal(ufRes.status, 200);

    const listFollowingRes = await fetch(`${baseUrl}/api/v1/me/following?locale=zh-CN`, {
      headers: { authorization: auth },
    });
    assert.equal(listFollowingRes.status, 200);

    const listFollowersRes = await fetch(`${baseUrl}/api/v1/me/followers?locale=zh-CN`, {
      headers: { authorization: auth },
    });
    assert.equal(listFollowersRes.status, 200);

    // 3. Comments: create, reply, edit, delete
    const cm1Res = await fetch(`${baseUrl}/api/v1/articles/night-train/comments?locale=zh-CN`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ content: "A thoughtful top-level comment" }),
    });
    assert.equal(cm1Res.status, 201);

    const cm2Res = await fetch(`${baseUrl}/api/v1/articles/night-train/comments?locale=zh-CN`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ content: "A threaded reply", parentCommentId: comment1Id }),
    });
    assert.equal(cm2Res.status, 201);

    const cmEditRes = await fetch(`${baseUrl}/api/v1/comments/${comment1Id}?locale=zh-CN`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ content: "Edited top-level comment" }),
    });
    assert.equal(cmEditRes.status, 200);

    const cmDelRes = await fetch(`${baseUrl}/api/v1/comments/${comment1Id}`, {
      method: "DELETE",
      headers: { authorization: auth },
    });
    assert.equal(cmDelRes.status, 200);

    // 4. Scrape live /metrics and verify exact counters & zero-PII audit
    const metricsRes = await fetch(`${baseUrl}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsText = await metricsRes.text();

    assert.match(metricsText, /no_wave_messaging_conversations_created_total 1/);
    assert.match(metricsText, /no_wave_messaging_messages_sent_total\{kind="standard"\} 1/);
    assert.match(metricsText, /no_wave_messaging_messages_sent_total\{kind="reply"\} 1/);
    assert.match(metricsText, /no_wave_messaging_messages_revoked_total 1/);
    assert.match(metricsText, /no_wave_messaging_read_marks_total 1/);
    assert.match(metricsText, /no_wave_messaging_errors_total 0/);

    assert.match(metricsText, /no_wave_social_follows_total\{action="follow"\} 1/);
    assert.match(metricsText, /no_wave_social_follows_total\{action="unfollow"\} 1/);
    assert.match(metricsText, /no_wave_social_graph_queries_total 2/);
    assert.match(metricsText, /no_wave_social_graph_errors_total 0/);

    assert.match(metricsText, /no_wave_comments_mutations_total\{action="create"\} 1/);
    assert.match(metricsText, /no_wave_comments_mutations_total\{action="reply"\} 1/);
    assert.match(metricsText, /no_wave_comments_mutations_total\{action="edit"\} 1/);
    assert.match(metricsText, /no_wave_comments_mutations_total\{action="delete"\} 1/);
    assert.match(metricsText, /no_wave_comments_errors_total 0/);

    // Zero PII / high-cardinality leakage
    assert.equal(metricsText.includes(secretActorId), false);
    assert.equal(metricsText.includes(targetUserId), false);
    assert.equal(metricsText.includes(convId), false);
    assert.equal(metricsText.includes("night-train"), false);

    const audit = auditPrometheusCardinality(metricsText);
    assert.equal(audit.valid, true, `Cardinality violations: ${audit.violations.join("; ")}`);
  }, {
    env: { ...authEnv, API_METRICS_ENABLED: "true" },
    store: mockStore as never,
  });
});
