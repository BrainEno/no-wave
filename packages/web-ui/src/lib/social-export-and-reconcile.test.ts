import assert from "node:assert/strict";
import test from "node:test";
import {
  formatConversationTranscript,
  sanitizeExportFilename,
} from "./messaging/conversation-export.ts";
import {
  diffFollowGraphs,
  formatReadingCircleMarkdown,
} from "./social/social-graph-export-and-diff.ts";
import {
  applyMarkCategoryReadOptimistic,
  applyMarkReadOptimistic,
} from "./notifications/notification-read-reconciler.ts";
import type { InteractionProfile } from "./interaction-lists.ts";

function prof(id: string, name: string, isFollowing = false): InteractionProfile {
  return { userId: id, displayName: name, bio: "", followerCount: 5, followingCount: 2, isFollowing };
}

test("conversation export formats markdown/text, masks withdrawn messages, and sanitizes filenames", () => {
  assert.equal(sanitizeExportFilename("conv/../../123!", "markdown"), "no-wave-chat-conv123.md");
  const md = formatConversationTranscript({
    conversationId: "conv-1",
    viewerId: "u1",
    senderLabels: new Map([["u2", "西川"]]),
    locale: "zh-CN",
    format: "markdown",
    exportedAtIso: "2026-12-23T12:00:00.000Z",
    messages: [
      { id: "m1", senderId: "u2", body: "你好，读了你的诗。", createdAt: "2026-12-23T10:00:00Z", revokedAt: null },
      { id: "m2", senderId: "u1", body: "谢谢！", createdAt: "2026-12-23T10:01:00Z", revokedAt: null, replyToMessageId: "m1" },
      { id: "m3", senderId: "u1", body: "secret", createdAt: "2026-12-23T10:02:00Z", revokedAt: "2026-12-23T10:03:00Z" },
    ],
  });
  assert.match(md, /无浪潮私信记录/);
  assert.match(md, /西川/);
  assert.match(md, /> 西川: 你好，读了你的诗。/);
  assert.match(md, /\[此消息已撤回\]/);
  assert.equal(md.includes("secret"), false);
});

test("follow graph diff and reading-circle markdown export detect new mutuals cleanly", () => {
  const prev = {
    following: [prof("u1", "Alpha", true)],
    followers: [prof("u2", "Beta", false)],
  };
  const curr = {
    following: [prof("u1", "Alpha", true), prof("u2", "Beta", true)],
    followers: [prof("u2", "Beta", true), prof("u3", "Gamma", false)],
  };
  const diff = diffFollowGraphs(prev, curr);
  assert.deepEqual(diff.gainedFollowers.map((p) => p.userId), ["u3"]);
  assert.deepEqual(diff.newlyFollowed.map((p) => p.userId), ["u2"]);
  assert.deepEqual(diff.newMutuals.map((p) => p.userId), ["u2"]);

  const md = formatReadingCircleMarkdown(curr, "zh-CN");
  assert.match(md, /互相关注（1）/);
  assert.match(md, /\[Beta\]/);
});

test("notification read reconciler updates single items and categories with safe unread clamping", () => {
  const state = {
    items: [
      { id: "n1", kind: "article.comment", read: false, createdAt: "2026-12-23T10:00:00Z" },
      { id: "n2", kind: "article.comment", read: false, createdAt: "2026-12-23T10:01:00Z" },
      { id: "n3", kind: "user.follow", read: false, createdAt: "2026-12-23T10:02:00Z" },
    ],
    unreadCount: 3,
  };
  const r1 = applyMarkReadOptimistic(state, "n1");
  assert.equal(r1.changed, true);
  assert.equal(r1.next.unreadCount, 2);

  const r2 = applyMarkCategoryReadOptimistic(r1.next, "comment");
  assert.deepEqual(r2.markedIds, ["n2"]);
  assert.equal(r2.next.unreadCount, 1);
  assert.equal(r2.next.items[2]?.read, false);
});
