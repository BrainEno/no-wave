import assert from "node:assert/strict";
import test from "node:test";
import { buildSocialActivityDigest } from "./social-activity-digest.ts";

test("buildSocialActivityDigest filters by window, aggregates counts, and ranks discussed slugs", () => {
  const digest = buildSocialActivityDigest({
    windowStartIso: "2026-12-22T00:00:00.000Z",
    windowEndIso: "2026-12-23T23:59:59.000Z",
    events: [
      { id: "e0", kind: "new_follower", actorId: "u0", createdAt: "2026-12-20T00:00:00.000Z" },
      { id: "e1", kind: "new_mutual", actorId: "u1", createdAt: "2026-12-22T10:00:00.000Z" },
      { id: "e2", kind: "unread_message", actorId: "u1", createdAt: "2026-12-22T11:00:00.000Z" },
      { id: "e3", kind: "comment_reply", actorId: "u2", targetSlug: "winter-notes", createdAt: "2026-12-23T08:00:00.000Z" },
      { id: "e4", kind: "article_comment", actorId: "u3", targetSlug: "winter-notes", createdAt: "2026-12-23T09:00:00.000Z" },
      { id: "e5", kind: "article_comment", actorId: "u4", targetSlug: "harbor", createdAt: "2026-12-23T10:00:00.000Z" },
    ],
  });
  assert.equal(digest.totalEvents, 5);
  assert.equal(digest.newMutuals, 1);
  assert.equal(digest.unreadMessages, 1);
  assert.equal(digest.commentReplies, 1);
  assert.equal(digest.articleComments, 2);
  assert.equal(digest.hasActionableItems, true);
  assert.deepEqual(digest.topDiscussedSlugs, [
    { slug: "winter-notes", count: 2 },
    { slug: "harbor", count: 1 },
  ]);
});
