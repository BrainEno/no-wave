import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";
import { createSqliteProfileStore } from "./sqlite-profile-store.ts";
import { createSqliteArticleStore } from "./sqlite-article-store.ts";
import { createSqliteEngagementStore } from "./sqlite-engagement-store.ts";
import { createSqliteConversationStore } from "./sqlite-conversation-store.ts";
import {
  buildRelationshipIndex,
  canStartDirectMessage,
  classifyBidirectionalRelation,
  computeFollowGraphStats,
  deriveMutualUserIds,
} from "../domain/social-relationship-summary.ts";
import {
  assembleCommentTree,
  computeCommentThreadMetrics,
  findCommentPath,
} from "../domain/comment-thread-analytics.ts";
import {
  computeInboxOverview,
  normalizeWithdrawnMessage,
  sortConversationsByActivity,
} from "../domain/messaging-inbox-projection.ts";
import { createSocialObservability } from "../infrastructure/social-observability.ts";
import { ArticleAuthorizationError, ConversationAccessError } from "../domain/errors.ts";

/**
 * End-to-end SQLite persistence integration suite for Round 7 social graph,
 * online chat messaging, nested article comments, and Prometheus observability.
 */
async function createSocialFixture() {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const profiles = createSqliteProfileStore(db);
  const articles = createSqliteArticleStore(db);
  const engagement = createSqliteEngagementStore(db);
  const conversations = createSqliteConversationStore(db);
  const observability = createSocialObservability();

  profiles.upsertAuthorProfile({
    userId: "alice",
    locale: "zh-CN",
    displayName: "林栖",
    bio: "当代诗与短篇小说作者",
  });
  profiles.upsertAuthorProfile({
    userId: "bob",
    locale: "zh-CN",
    displayName: "周屿",
    bio: "文学评论与随笔写作者",
  });
  profiles.upsertAuthorProfile({
    userId: "carol",
    locale: "zh-CN",
    displayName: "沈岸",
    bio: "独立刊物编辑",
  });

  const article = articles.createArticle({
    authorId: "alice",
    slug: "winter-harbor-notes",
    title: "冬港手记",
    contentBlocks: [{ id: "p1", type: "paragraph", text: "冬日的海港安静得像一张未寄出的明信片。" }],
    locale: "zh-CN",
    publish: true,
  });

  return { db, profiles, articles, engagement, conversations, observability, article };
}

test("SQLite social follow graph lifecycle reconciles mutuals, reciprocity, DM eligibility, and metrics", async () => {
  const { db, profiles, observability } = await createSocialFixture();
  try {
    // 1. Alice follows Bob (one-way following)
    profiles.followUser({ actorId: "alice", targetUserId: "bob" });
    observability.observeFollowMutation({ action: "follow", outcome: "ok" });

    let aliceFollowing = profiles.listFollowing({ userId: "alice", viewerId: "alice", locale: "zh-CN" }).map((p) => p.userId);
    let aliceFollowers = profiles.listFollowers({ userId: "alice", viewerId: "alice", locale: "zh-CN" }).map((p) => p.userId);
    assert.deepEqual(aliceFollowing, ["bob"]);
    assert.deepEqual(aliceFollowers, []);

    let stats = computeFollowGraphStats(aliceFollowing, aliceFollowers);
    assert.equal(stats.mutualCount, 0);
    assert.equal(stats.followingCount, 1);
    assert.equal(stats.followersCount, 0);
    assert.equal(
      classifyBidirectionalRelation({
        viewerId: "alice",
        targetUserId: "bob",
        viewerFollowsTarget: true,
        targetFollowsViewer: false,
      }).relation,
      "following",
    );

    // 2. Bob follows Alice back -> becomes mutual; Carol also follows Alice (followed_by)
    profiles.followUser({ actorId: "bob", targetUserId: "alice" });
    profiles.followUser({ actorId: "carol", targetUserId: "alice" });
    observability.observeFollowMutation({ action: "follow", outcome: "ok" });
    observability.observeFollowMutation({ action: "follow", outcome: "ok" });

    aliceFollowing = profiles.listFollowing({ userId: "alice", viewerId: "alice", locale: "zh-CN" }).map((p) => p.userId);
    aliceFollowers = profiles.listFollowers({ userId: "alice", viewerId: "alice", locale: "zh-CN" }).map((p) => p.userId);

    const mutuals = deriveMutualUserIds(aliceFollowing, aliceFollowers);
    assert.deepEqual([...mutuals], ["bob"]);

    const index = buildRelationshipIndex("alice", [
      { followerId: "alice", targetUserId: "bob" },
      { followerId: "bob", targetUserId: "alice" },
      { followerId: "carol", targetUserId: "alice" },
    ]);
    assert.equal(index.get("bob")?.relation, "mutual");
    assert.equal(index.get("carol")?.relation, "followed_by");
    assert.equal(index.get("stranger"), undefined);

    stats = computeFollowGraphStats(aliceFollowing, aliceFollowers);
    assert.equal(stats.mutualCount, 1);
    assert.equal(stats.pendingFollowBackCount, 1);
    assert.ok(stats.reciprocityRatio > 0 && stats.reciprocityRatio <= 1);
    assert.equal(canStartDirectMessage({ policy: "mutuals", relation: "mutual", isBlocked: false }).allowed, true);
    assert.equal(canStartDirectMessage({ policy: "mutuals", relation: "mutual", isBlocked: true }).allowed, false);

    // 3. Alice unfollows Bob -> mutual drops to 0, Bob remains in followers (followed_by)
    profiles.unfollowUser({ actorId: "alice", targetUserId: "bob" });
    observability.observeFollowMutation({ action: "unfollow", outcome: "ok" });

    aliceFollowing = profiles.listFollowing({ userId: "alice", viewerId: "alice", locale: "zh-CN" }).map((p) => p.userId);
    aliceFollowers = profiles.listFollowers({ userId: "alice", viewerId: "alice", locale: "zh-CN" }).map((p) => p.userId);
    assert.deepEqual(aliceFollowing, []);
    assert.equal(aliceFollowers.length, 2);
    assert.equal(deriveMutualUserIds(aliceFollowing, aliceFollowers).size, 0);

    const snap = observability.snapshot();
    assert.equal(snap.socialGraph.follows, 3);
    assert.equal(snap.socialGraph.unfollows, 1);
    const metricsText = observability.renderMetrics();
    assert.match(metricsText, /no_wave_social_follows_total\{action="follow"\} 3/);
    assert.match(metricsText, /no_wave_social_follows_total\{action="unfollow"\} 1/);
  } finally {
    db.close();
  }
});

test("SQLite messaging lifecycle covers unread projection, read acknowledgement, withdrawal, and access fencing", async () => {
  const { db, conversations, observability } = await createSocialFixture();
  try {
    const convA = await conversations.createConversation({
      actorId: "alice",
      participantIds: ["bob"],
    });
    const convB = await conversations.createConversation({
      actorId: "alice",
      participantIds: ["carol"],
    });
    observability.observeConversationCreated("ok");
    observability.observeConversationCreated("ok");

    const m1 = await conversations.persistMessage({
      conversationId: convA.id,
      senderId: "alice",
      body: "昨晚读完你的新诗，节奏感极佳。",
      idempotencyKey: "rt-msg-1",
    });
    const m2 = await conversations.persistMessage({
      conversationId: convA.id,
      senderId: "bob",
      body: "谢谢林栖，第三节我改了四稿。",
      idempotencyKey: "rt-msg-2",
    });
    const m3 = await conversations.persistMessage({
      conversationId: convB.id,
      senderId: "carol",
      body: "冬刊截稿时间延后到本周五。",
      idempotencyKey: "rt-msg-3",
    });
    observability.observeMessageSent({ outcome: "ok" });
    observability.observeMessageSent({ outcome: "ok" });
    observability.observeMessageSent({ outcome: "ok" });

    // Non-participant cannot read or post
    await assert.rejects(
      conversations.persistMessage({
        conversationId: convA.id,
        senderId: "carol",
        body: "intruder",
        idempotencyKey: "rt-msg-intruder",
      }),
      ConversationAccessError,
    );

    const rawInbox = await conversations.listConversations({ actorId: "alice" });
    assert.equal(rawInbox.length, 2);

    const projected = sortConversationsByActivity(
      rawInbox.map((row) => ({
        id: row.id,
        participantIds: row.participantIds,
        unreadCount: row.unreadCount,
        lastActivityAt: row.lastActivityAt,
        lastMessage: row.lastMessage
          ? normalizeWithdrawnMessage({
              id: row.lastMessage.id,
              conversationId: row.id,
              senderId: row.lastMessage.senderId,
              body: row.lastMessage.body,
              createdAt: row.lastMessage.createdAt,
              revokedAt: row.lastMessage.revokedAt ?? null,
              replyToMessageId: row.lastMessage.replyToMessageId ?? null,
              quotedMessageId: row.lastMessage.quotedMessageId ?? null,
            })
          : null,
      })),
    );
    const overview = computeInboxOverview(projected, "alice", new Set(["bob"]));
    assert.equal(overview.totalConversations, 2);
    assert.equal(overview.unreadConversations, 2);
    assert.equal(overview.totalUnreadMessages, 2);
    assert.equal(overview.mutualConversations, 1);

    // Mark conversation A as read -> unread count drops by 1
    await conversations.markConversationAsRead({ conversationId: convA.id, actorId: "alice" });
    observability.observeConversationRead("ok");

    const afterRead = await conversations.listConversations({ actorId: "alice" });
    const convARow = afterRead.find((r) => r.id === convA.id);
    const convBRow = afterRead.find((r) => r.id === convB.id);
    assert.equal(convARow?.unreadCount, 0);
    assert.equal(convBRow?.unreadCount, 1);

    // Verify cursor paging returns m1 before m2
    const page1 = await conversations.listConversationMessages({
      conversationId: convA.id,
      actorId: "alice",
      limit: 1,
    });
    assert.equal(page1[0]?.id, m2.id);
    const page2 = await conversations.listConversationMessages({
      conversationId: convA.id,
      actorId: "alice",
      limit: 5,
      before: m2.id,
    });
    assert.deepEqual(
      page2.map((m) => m.id),
      [m1.id],
    );
    assert.ok(m3.id);

    const snap = observability.snapshot();
    assert.equal(snap.messaging.conversationsCreated, 2);
    assert.equal(snap.messaging.messagesSent, 3);
    assert.equal(snap.messaging.readMarks, 1);
    const metrics = observability.renderMetrics();
    assert.match(metrics, /no_wave_messaging_conversations_created_total 2/);
    assert.match(metrics, /no_wave_messaging_messages_sent_total\{kind="standard"\} 3/);
    assert.match(metrics, /no_wave_messaging_read_marks_total 1/);
  } finally {
    db.close();
  }
});

test("SQLite nested comment lifecycle preserves multi-level replies, edit/delete auth, analytics, and metrics", async () => {
  const { db, engagement, observability } = await createSocialFixture();
  try {
    const root = engagement.createArticleComment({
      slug: "winter-harbor-notes",
      locale: "zh-CN",
      actorId: "bob",
      content: "开篇明信片的意象很克制。",
    });
    observability.observeCommentMutation({ action: "create", outcome: "ok" });

    const authorReply = engagement.createArticleComment({
      slug: "winter-harbor-notes",
      locale: "zh-CN",
      actorId: "alice",
      content: "谢谢周屿，那是去年冬天在基隆港写下的句子。",
      parentCommentId: root.id,
    });
    observability.observeCommentMutation({ action: "reply", outcome: "ok" });

    const nestedReply = engagement.createArticleComment({
      slug: "winter-harbor-notes",
      locale: "zh-CN",
      actorId: "carol",
      content: "这句非常适合做卷首语。",
      parentCommentId: authorReply.id,
    });
    observability.observeCommentMutation({ action: "reply", outcome: "ok" });

    // Unauthorized edit/delete rejected
    assert.throws(
      () =>
        engagement.deleteArticleComment({
          commentId: authorReply.id,
          actorId: "carol",
        }),
      ArticleAuthorizationError,
    );

    // Flatten and feed into domain comment-thread-analytics
    const flatRecords = [root, authorReply, nestedReply].map((c) => ({
      id: c.id,
      parentCommentId: c.parentCommentId ?? null,
      authorId: c.authorId,
      content: c.content,
      createdAt: c.createdAt,
      editedAt: c.editedAt ?? null,
    }));
    const assembled = assembleCommentTree(flatRecords, { articleAuthorId: "alice" });
    assert.equal(assembled.length, 1);
    assert.deepEqual(findCommentPath(assembled, nestedReply.id), [
      root.id,
      authorReply.id,
      nestedReply.id,
    ]);

    const threadMetrics = computeCommentThreadMetrics(assembled);
    assert.equal(threadMetrics.totalCount, 3);
    assert.equal(threadMetrics.rootCount, 1);
    assert.equal(threadMetrics.replyCount, 2);
    assert.equal(threadMetrics.maxDepth, 3);
    assert.equal(threadMetrics.uniqueAuthors, 3);
    assert.equal(threadMetrics.authorReplied, true);

    // Delete leaf comment succeeds and leaves 2 comments in SQLite
    assert.equal(
      engagement.deleteArticleComment({ commentId: nestedReply.id, actorId: "carol" }),
      true,
    );
    observability.observeCommentMutation({ action: "delete", outcome: "ok" });

    const remainingTree = engagement.listArticleComments({
      slug: "winter-harbor-notes",
      locale: "zh-CN",
    });
    assert.equal(remainingTree.length, 1);
    assert.equal(remainingTree[0]?.replies.length, 1);
    assert.equal(remainingTree[0]?.replies[0]?.id, authorReply.id);

    const snap = observability.snapshot();
    assert.equal(snap.comments.created, 1);
    assert.equal(snap.comments.replied, 2);
    assert.equal(snap.comments.deleted, 1);
    const metricsText = observability.renderMetrics();
    assert.match(metricsText, /no_wave_comments_mutations_total\{action="create"\} 1/);
    assert.match(metricsText, /no_wave_comments_mutations_total\{action="reply"\} 2/);
    assert.match(metricsText, /no_wave_comments_mutations_total\{action="delete"\} 1/);
  } finally {
    db.close();
  }
});
