import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyNotificationCategory,
  clusterNotifications,
  summarizeNotificationCategories,
} from "./notification-grouping.ts";

test("notification classification, category counts, and clustering work accurately", () => {
  assert.equal(classifyNotificationCategory("article.comment.created"), "comment");
  assert.equal(classifyNotificationCategory("user.followed"), "follow");
  assert.equal(classifyNotificationCategory("direct_message.received"), "message");
  assert.equal(classifyNotificationCategory("account.security"), "system");

  const items = [
    { id: "n1", kind: "article.comment", read: false, createdAt: "2026-12-23T10:00:00.000Z", targetSlug: "poem-1" },
    { id: "n2", kind: "article.comment", read: false, createdAt: "2026-12-23T10:10:00.000Z", targetSlug: "poem-1" },
    { id: "n3", kind: "user.follow", read: true, createdAt: "2026-12-23T10:12:00.000Z" },
    { id: "n4", kind: "direct_message", read: false, createdAt: "2026-12-23T10:15:00.000Z" },
  ];

  const counts = summarizeNotificationCategories(items);
  assert.equal(counts.all.total, 4);
  assert.equal(counts.all.unread, 3);
  assert.equal(counts.comment.unread, 2);
  assert.equal(counts.follow.unread, 0);
  assert.equal(counts.message.unread, 1);

  const clusters = clusterNotifications(items);
  assert.equal(clusters.length, 3);
  assert.equal(clusters[0]?.items.length, 2);
  assert.equal(clusters[0]?.unreadCount, 2);
});
