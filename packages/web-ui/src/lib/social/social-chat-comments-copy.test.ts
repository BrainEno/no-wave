import assert from "node:assert/strict";
import test from "node:test";
import { getSocialChatCommentsCopy } from "./social-chat-comments-copy.ts";

test("getSocialChatCommentsCopy returns complete, non-empty bilingual strings for zh-CN and en", () => {
  const zh = getSocialChatCommentsCopy("zh-CN");
  const en = getSocialChatCommentsCopy("en");

  assert.notEqual(zh.interactionsTabs.mutuals, en.interactionsTabs.mutuals);
  assert.notEqual(zh.socialStats.reciprocity, en.socialStats.reciprocity);
  assert.notEqual(zh.chatInbox.searchPlaceholder, en.chatInbox.searchPlaceholder);
  assert.notEqual(zh.comments.authorRepliedBadge, en.comments.authorRepliedBadge);

  assert.ok(zh.interactionsTabs.mutualsEmptyTitle.length > 0);
  assert.ok(en.interactionsTabs.mutualsEmptyTitle.length > 0);
  assert.ok(zh.followBackBanner.pendingHeadline(3).includes("3"));
  assert.equal(en.followBackBanner.pendingHeadline(1), "1 follower not followed back yet");
  assert.equal(en.followBackBanner.pendingHeadline(4), "4 followers not followed back yet");
  assert.ok(zh.followBackBanner.reciprocityBadge(75).includes("75%"));
  assert.equal(en.followBackBanner.reciprocityBadge(75), "Reciprocity 75%");
});

test("getSocialChatCommentsCopy interpolates pluralization and dynamic labels cleanly", () => {
  const zh = getSocialChatCommentsCopy("zh-CN");
  const en = getSocialChatCommentsCopy("en");

  assert.equal(en.chatThread.unreadDivider(1), "1 new message");
  assert.equal(en.chatThread.unreadDivider(5), "5 new messages");
  assert.ok(zh.chatThread.unreadDivider(5).includes("5"));

  assert.equal(en.comments.showReplies(1), "Show 1 reply");
  assert.equal(en.comments.showReplies(3), "Show 3 replies");
  assert.equal(en.comments.hideReplies(1), "Hide 1 reply");
  assert.equal(en.comments.hideReplies(2), "Hide 2 replies");

  assert.equal(en.comments.participants(1), "1 participant");
  assert.equal(en.comments.participants(4), "4 participants");
  assert.equal(en.comments.nestedReplies(1), "1 reply");
  assert.equal(en.comments.nestedReplies(6), "6 replies");

  assert.equal(en.comments.replyingTo("Alice"), "Replying to Alice");
  assert.equal(zh.comments.replyingTo("林栖"), "回复 林栖");
  assert.equal(en.chatThread.replyingTo("Bob"), "Replying to Bob");
  assert.equal(zh.chatThread.replyingTo("周屿"), "正在回复 周屿");
});

test("getSocialChatCommentsCopy covers every notification category in both locales", () => {
  const categories = ["all", "comment", "follow", "message", "system"] as const;
  const zh = getSocialChatCommentsCopy("zh-CN").notifications;
  const en = getSocialChatCommentsCopy("en").notifications;

  for (const cat of categories) {
    assert.ok(zh.categoryTab(cat).length > 0);
    assert.ok(en.categoryTab(cat).length > 0);
    assert.notEqual(zh.categoryTab(cat), en.categoryTab(cat));
    assert.ok(zh.clusterCategory(cat).length > 0);
    assert.ok(en.clusterCategory(cat).length > 0);
  }
  assert.ok(zh.clusterUpdates(4).includes("4"));
  assert.equal(en.clusterUpdates(4), "4 updates");
  assert.ok(zh.clusterUnread(2).includes("2"));
  assert.equal(en.clusterUnread(2), " (2 unread)");
});
