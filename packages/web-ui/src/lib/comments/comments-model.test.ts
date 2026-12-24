import assert from "node:assert/strict";
import test from "node:test";
import {
  countAllComments,
  countDescendants,
  filterAndSortComments,
  findAncestorIds,
  insertReplyInTree,
  removeCommentFromTree,
  type CommentNodeLike,
} from "./thread-model.ts";
import { buildCommentPermalink, parseCommentIdFromHash } from "./permalink.ts";
import {
  clearCommentReplyDraft,
  readCommentReplyDraft,
  writeCommentReplyDraft,
} from "./draft-storage.ts";
import type { StorageLike } from "../messaging/draft-store.ts";

const TREE: CommentNodeLike[] = [
  {
    id: "c1",
    authorId: "u-reader-1",
    content: "开篇节奏很好。",
    createdAt: "2026-12-24T08:00:00.000Z",
    replies: [
      {
        id: "c1-r1",
        authorId: "u-author",
        content: "谢谢细读！",
        createdAt: "2026-12-24T08:10:00.000Z",
        replies: [
          {
            id: "c1-r1-r1",
            authorId: "u-me",
            content: "期待下一章。",
            createdAt: "2026-12-24T08:20:00.000Z",
          },
        ],
      },
    ],
  },
  {
    id: "c2",
    authorId: "u-reader-2",
    content: "留白克制。",
    createdAt: "2026-12-24T09:00:00.000Z",
    replies: [],
  },
];

test("comment tree counting, sorting, filtering, and ancestor resolution work recursively", () => {
  assert.equal(countAllComments(TREE), 4);
  assert.equal(countDescendants(TREE[0]!), 2);
  assert.equal(countDescendants(TREE[1]!), 0);

  assert.deepEqual(
    filterAndSortComments({ comments: TREE, sort: "newest", filter: "all" }).map((c) => c.id),
    ["c2", "c1"],
  );
  assert.deepEqual(
    filterAndSortComments({ comments: TREE, sort: "oldest", filter: "all" }).map((c) => c.id),
    ["c1", "c2"],
  );
  assert.deepEqual(
    filterAndSortComments({ comments: TREE, sort: "most-replies", filter: "all" }).map((c) => c.id),
    ["c1", "c2"],
  );
  assert.deepEqual(
    filterAndSortComments({
      comments: TREE,
      sort: "newest",
      filter: "author",
      articleAuthorId: "u-author",
    }).map((c) => c.id),
    ["c1"],
  );
  assert.deepEqual(
    filterAndSortComments({
      comments: TREE,
      sort: "newest",
      filter: "mine",
      viewerId: "u-me",
    }).map((c) => c.id),
    ["c1"],
  );

  assert.deepEqual(findAncestorIds(TREE, "c1-r1-r1"), ["c1", "c1-r1"]);
  assert.deepEqual(findAncestorIds(TREE, "c1"), []);
});

test("insertReplyInTree and removeCommentFromTree are immutable and accurate", () => {
  const withReply = insertReplyInTree(TREE, "c2", {
    id: "c2-r1",
    authorId: "u-me",
    content: "同意。",
    createdAt: "2026-12-24T09:05:00.000Z",
  });
  assert.equal(countAllComments(withReply), 5);
  assert.equal(countAllComments(TREE), 4);

  const afterRemove = removeCommentFromTree(withReply, "c1-r1");
  assert.equal(countAllComments(afterRemove), 3);
});

test("permalink hash parsing and reply draft storage handle valid and invalid inputs", () => {
  assert.equal(parseCommentIdFromHash("#comment-abc_123-xyz"), "abc_123-xyz");
  assert.equal(parseCommentIdFromHash("#comment-../evil"), null);
  assert.equal(parseCommentIdFromHash("#other"), null);
  assert.equal(
    buildCommentPermalink("https://nowave.example/articles/sea?ref=1", "c_99"),
    "https://nowave.example/articles/sea?ref=1#comment-c_99",
  );

  const map = new Map<string, string>();
  const storage: StorageLike = {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
  let now = 1_000_000;
  writeCommentReplyDraft("sea", "c1", "很喜欢这一句", { storage, now: () => now });
  assert.equal(readCommentReplyDraft("sea", "c1", { storage, now: () => now }), "很喜欢这一句");
  now += 4 * 24 * 60 * 60_000;
  assert.equal(readCommentReplyDraft("sea", "c1", { storage, now: () => now }), "");
  writeCommentReplyDraft("sea", "c1", "新草稿", { storage, now: () => now });
  clearCommentReplyDraft("sea", "c1", { storage });
  assert.equal(readCommentReplyDraft("sea", "c1", { storage, now: () => now }), "");
});
