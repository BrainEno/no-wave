import assert from "node:assert/strict";
import test from "node:test";
import {
  countAllComments,
  filterAndSortComments,
  findAncestorIds,
  insertReplyInTree,
  removeCommentFromTree,
  type CommentNode,
} from "./thread-model.ts";
import {
  buildCommentPermalink,
  commentElementId,
  parseCommentPermalinkHash,
} from "./permalink.ts";

const TREE: readonly CommentNode[] = [
  {
    id: "root-1",
    authorId: "reader-a",
    content: "First reflection",
    createdAt: "2026-12-23T09:00:00.000Z",
    replies: [
      {
        id: "r-1-1",
        authorId: "author-1",
        content: "Author response",
        createdAt: "2026-12-23T09:30:00.000Z",
        replies: [
          {
            id: "r-1-1-1",
            authorId: "reader-b",
            content: "Deep nested follow-up",
            createdAt: "2026-12-23T09:45:00.000Z",
          },
        ],
      },
    ],
  },
  {
    id: "root-2",
    authorId: "reader-b",
    content: "Second reflection",
    createdAt: "2026-12-23T11:00:00.000Z",
    replies: [],
  },
];

test("comment tree counting, ancestor resolution, insertion, and deletion preserve immutability", () => {
  assert.equal(countAllComments(TREE), 4);
  assert.deepEqual(findAncestorIds(TREE, "r-1-1-1"), ["root-1", "r-1-1"]);
  assert.deepEqual(findAncestorIds(TREE, "root-2"), []);
  assert.deepEqual(findAncestorIds(TREE, "non-existent"), []);

  const inserted = insertReplyInTree(TREE, "r-1-1-1", {
    id: "r-1-1-1-1",
    authorId: "reader-a",
    content: "Level 4 reply",
    createdAt: "2026-12-23T10:00:00.000Z",
  });
  assert.equal(countAllComments(inserted), 5);
  assert.equal(countAllComments(TREE), 4);

  const removed = removeCommentFromTree(inserted, "r-1-1");
  assert.equal(countAllComments(removed), 2);
});

test("filterAndSortComments handles newest, oldest, most-replies, author, and mine modes", () => {
  const newest = filterAndSortComments({ comments: TREE, sort: "newest", filter: "all" });
  assert.deepEqual(newest.map((c) => c.id), ["root-2", "root-1"]);

  const oldest = filterAndSortComments({ comments: TREE, sort: "oldest", filter: "all" });
  assert.deepEqual(oldest.map((c) => c.id), ["root-1", "root-2"]);

  const mostReplies = filterAndSortComments({ comments: TREE, sort: "most-replies", filter: "all" });
  assert.deepEqual(mostReplies.map((c) => c.id), ["root-1", "root-2"]);

  const authorOnly = filterAndSortComments({
    comments: TREE,
    sort: "newest",
    filter: "author",
    articleAuthorId: "author-1",
  });
  assert.deepEqual(authorOnly.map((c) => c.id), ["root-1"]);

  const mineOnly = filterAndSortComments({
    comments: TREE,
    sort: "newest",
    filter: "mine",
    viewerId: "reader-b",
  });
  assert.equal(mineOnly.length, 2);
});

test("permalink parser and builder handle hashes, query params, and malformed fragments", () => {
  assert.equal(commentElementId("abc-123"), "comment-abc-123");
  assert.equal(parseCommentPermalinkHash("#comment-abc-123"), "abc-123");
  assert.equal(parseCommentPermalinkHash("comment-abc-123"), "abc-123");
  assert.equal(parseCommentPermalinkHash("#top"), null);
  assert.equal(parseCommentPermalinkHash("#comment-"), null);

  const url = buildCommentPermalink("https://no-wave.org/articles/poem?locale=zh-CN#old", "xyz-9");
  assert.equal(url, "https://no-wave.org/articles/poem?locale=zh-CN#comment-xyz-9");
});
