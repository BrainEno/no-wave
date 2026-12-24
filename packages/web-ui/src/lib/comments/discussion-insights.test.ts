import assert from "node:assert/strict";
import test from "node:test";
import { analyzeDiscussion, flattenVisibleCommentIds } from "./discussion-insights.ts";
import { resolveCommentShortcut, stepFocusedCommentId } from "./comment-keyboard-nav.ts";

test("analyzeDiscussion computes depth, participants, author reply, and hottest thread", () => {
  const tree = [
    {
      id: "c1",
      authorId: "reader-1",
      content: "First comment",
      createdAt: "2026-12-23T10:00:00.000Z",
      replies: [
        {
          id: "c1-r1",
          authorId: "author-1",
          content: "Author reply",
          createdAt: "2026-12-23T10:05:00.000Z",
          replies: [
            {
              id: "c1-r1-r1",
              authorId: "reader-2",
              content: "Deep reply",
              createdAt: "2026-12-23T10:06:00.000Z",
            },
          ],
        },
      ],
    },
    {
      id: "c2",
      authorId: "reader-2",
      content: "Second root",
      createdAt: "2026-12-23T11:00:00.000Z",
    },
  ];
  const summary = analyzeDiscussion(tree, "author-1");
  assert.equal(summary.totalComments, 4);
  assert.equal(summary.topLevelCount, 2);
  assert.equal(summary.replyCount, 2);
  assert.equal(summary.maxDepth, 3);
  assert.equal(summary.uniqueParticipants, 3);
  assert.equal(summary.authorReplied, true);
  assert.equal(summary.firstAuthorCommentId, "c1-r1");
  assert.equal(summary.mostDiscussedRootId, "c1");

  const visibleAll = flattenVisibleCommentIds(tree, new Set());
  assert.deepEqual(visibleAll, ["c1", "c1-r1", "c1-r1-r1", "c2"]);
  const visibleCollapsed = flattenVisibleCommentIds(tree, new Set(["c1"]));
  assert.deepEqual(visibleCollapsed, ["c1", "c2"]);
});

test("comment keyboard shortcuts ignore editable targets and step cleanly", () => {
  assert.equal(resolveCommentShortcut({ key: "j" }).type, "next");
  assert.equal(resolveCommentShortcut({ key: "k" }).type, "prev");
  assert.equal(resolveCommentShortcut({ key: "r" }).type, "reply");
  assert.equal(resolveCommentShortcut({ key: "j", target: { tagName: "TEXTAREA" } }).type, "none");
  assert.equal(resolveCommentShortcut({ key: "j", target: { isContentEditable: true } }).type, "none");
  assert.equal(resolveCommentShortcut({ key: "j", ctrlKey: true }).type, "none");

  assert.equal(stepFocusedCommentId(["c1", "c2", "c3"], null, "next"), "c1");
  assert.equal(stepFocusedCommentId(["c1", "c2", "c3"], "c1", "next"), "c2");
  assert.equal(stepFocusedCommentId(["c1", "c2", "c3"], "c3", "next"), "c3");
  assert.equal(stepFocusedCommentId(["c1", "c2", "c3"], "c2", "prev"), "c1");
});
