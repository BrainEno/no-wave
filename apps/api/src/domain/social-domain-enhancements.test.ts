import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRelationshipIndex,
  canStartDirectMessage,
  classifyBidirectionalRelation,
  computeFollowGraphStats,
  deriveMutualUserIds,
} from "./social-relationship-summary.ts";
import {
  assembleCommentTree,
  computeCommentThreadMetrics,
  findCommentPath,
} from "./comment-thread-analytics.ts";
import {
  computeInboxOverview,
  normalizeWithdrawnMessage,
  sortConversationsByActivity,
  validateMessageReferences,
} from "./messaging-inbox-projection.ts";
import { createSocialObservability } from "../infrastructure/social-observability.ts";
import {
  auditPrometheusCardinality,
  summarizeSocialHealth,
} from "../infrastructure/social-observability-reporter.ts";

test("social relationship summary classifies all 5 bidirectional states and DM policies", () => {
  assert.equal(
    classifyBidirectionalRelation({
      viewerId: "u1",
      targetUserId: "u1",
      viewerFollowsTarget: false,
      targetFollowsViewer: false,
    }).relation,
    "self",
  );
  assert.equal(
    classifyBidirectionalRelation({
      viewerId: "u1",
      targetUserId: "u2",
      viewerFollowsTarget: true,
      targetFollowsViewer: true,
    }).relation,
    "mutual",
  );

  const index = buildRelationshipIndex("u1", [
    { followerId: "u1", targetUserId: "u2" },
    { followerId: "u2", targetUserId: "u1" },
    { followerId: "u3", targetUserId: "u1" },
    { followerId: "u1", targetUserId: "u4" },
  ]);
  assert.equal(index.get("u2")?.relation, "mutual");
  assert.equal(index.get("u3")?.relation, "followed_by");
  assert.equal(index.get("u4")?.relation, "following");

  const stats = computeFollowGraphStats(["u2", "u4"], ["u2", "u3"]);
  assert.equal(stats.mutualCount, 1);
  assert.equal(stats.pendingFollowBackCount, 1);
  assert.equal(stats.oneWayFollowingCount, 1);
  assert.deepEqual([...deriveMutualUserIds(["u2", "u4"], ["u2", "u3"])], ["u2"]);

  assert.equal(
    canStartDirectMessage({ policy: "mutuals", isBlocked: false, relation: "following" }).reason,
    "policy_mutuals_only",
  );
  assert.equal(
    canStartDirectMessage({ policy: "mutuals", isBlocked: false, relation: "mutual" }).allowed,
    true,
  );
  assert.equal(
    canStartDirectMessage({ policy: "everyone", isBlocked: true, relation: "mutual" }).reason,
    "blocked",
  );
});

test("comment thread analytics builds bounded trees, masks held rows, and resolves paths", () => {
  const tree = assembleCommentTree(
    [
      { id: "c1", parentCommentId: null, authorId: "reader1", content: "Root", createdAt: "2026-12-23T10:00:00Z" },
      { id: "c2", parentCommentId: "c1", authorId: "author1", content: "Author reply", createdAt: "2026-12-23T10:01:00Z" },
      { id: "c3", parentCommentId: "c2", authorId: "reader2", content: "Secret held", createdAt: "2026-12-23T10:02:00Z", held: true },
    ],
    { articleAuthorId: "author1" },
  );
  assert.equal(tree.length, 1);
  assert.equal(tree[0]?.replies[0]?.isArticleAuthor, true);
  assert.equal(tree[0]?.replies[0]?.replies[0]?.content, "");

  const metrics = computeCommentThreadMetrics(tree);
  assert.equal(metrics.totalCount, 3);
  assert.equal(metrics.maxDepth, 3);
  assert.equal(metrics.authorReplied, true);
  assert.equal(metrics.heldCount, 1);
  assert.deepEqual(findCommentPath(tree, "c3"), ["c1", "c2", "c3"]);
});

test("messaging inbox projection normalizes tombstones, sorts unread-first, and validates refs", () => {
  const m1 = normalizeWithdrawnMessage({
    id: "m1",
    conversationId: "conv1",
    senderId: "u1",
    body: "[withdrawn]",
    createdAt: "2026-12-23T10:00:00Z",
    revokedAt: "2026-12-23T10:01:00Z",
    replyToMessageId: null,
    quotedMessageId: null,
  });
  assert.equal(m1.body, "");

  const sorted = sortConversationsByActivity(
    [
      { id: "c1", participantIds: ["u1", "u2"], unreadCount: 0, lastActivityAt: "2026-12-23T12:00:00Z", lastMessage: null },
      { id: "c2", participantIds: ["u1", "u3"], unreadCount: 2, lastActivityAt: "2026-12-23T11:00:00Z", lastMessage: null },
    ],
    "unread-first",
  );
  assert.equal(sorted[0]?.id, "c2");

  const overview = computeInboxOverview(sorted, "u1", new Set(["u2"]));
  assert.equal(overview.unreadConversations, 1);
  assert.equal(overview.totalUnreadMessages, 2);
  assert.equal(overview.mutualConversations, 1);

  const map = new Map([["m1", m1]]);
  assert.equal(
    validateMessageReferences({ conversationId: "conv1", replyToMessageId: "m1", existingMessagesById: map }).ok,
    true,
  );
  assert.deepEqual(
    validateMessageReferences({ conversationId: "conv2", replyToMessageId: "m1", existingMessagesById: map }),
    { ok: false, reason: "cross_conversation_reference" },
  );
});

test("social observability reporter computes error rates and audits zero-PII cardinality", () => {
  const obs = createSocialObservability();
  for (let i = 0; i < 20; i += 1) obs.observeMessageSent({ outcome: "ok" });
  obs.observeMessageSent({ outcome: "error" });
  obs.observeFollowMutation({ action: "follow", outcome: "ok" });
  obs.observeCommentMutation({ action: "create", outcome: "ok" });

  const health = summarizeSocialHealth(obs.snapshot());
  assert.equal(health.messagingOperations, 21);
  assert.equal(health.healthy, true);

  const audit = auditPrometheusCardinality(obs.renderMetrics());
  assert.equal(audit.valid, true);
  assert.ok(audit.seriesCount >= 10);
  assert.deepEqual(audit.violations, []);

  const badAudit = auditPrometheusCardinality('no_wave_bad{actor_id="u1"} 1\n');
  assert.equal(badAudit.valid, false);
});
