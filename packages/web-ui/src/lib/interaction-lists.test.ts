import assert from "node:assert/strict";
import test from "node:test";

import {
  commentExcerpt,
  commentWorkHref,
  commentWorkLabel,
  readInteractionComments,
  readInteractionGraph,
  readInteractionProfiles,
} from "./interaction-lists.ts";

/**
 * 我的互动 — the parsing rules of the interaction lists (ADR 0072).
 *
 * These are the rules that decide what the reader is shown, and they are the
 * kind of rule that gets duplicated and then disagrees. Each test is written
 * to fail on one specific way this could look right and be wrong.
 */

/** A profile row as the API answers it. */
const profile = (overrides: Record<string, unknown> = {}) => ({
  userId: "user-1",
  displayName: "读者",
  bio: "一句介绍",
  followerCount: 3,
  followingCount: 4,
  isFollowing: true,
  ...overrides,
});

test("a well-formed page is read as the rows it holds", () => {
  const rows = readInteractionProfiles({ data: [profile(), profile({ userId: "user-2" })] });
  assert.equal(rows?.length, 2);
  assert.equal(rows?.[0]?.userId, "user-1");
  assert.equal(rows?.[1]?.userId, "user-2");
});

test("an empty page is empty, not broken", () => {
  // "You follow nobody" and "the read broke" are different statements, and the
  // reader acts differently on each.
  assert.deepEqual(readInteractionProfiles({ data: [] }), []);
});

test("a page that is not an envelope is a broken read", () => {
  assert.equal(readInteractionProfiles(null), null);
  assert.equal(readInteractionProfiles({}), null);
  assert.equal(readInteractionProfiles({ data: "not-an-array" }), null);
  assert.equal(readInteractionProfiles("nope"), null);
});

test("a page where every row was malformed is a broken read", () => {
  // Answering "you follow nobody" when the parse broke would be a lie about
  // the reader's own relationships.
  assert.equal(readInteractionProfiles({ data: [{ userId: 42 }, { nope: true }] }), null);
});

test("a row without an id is dropped, because it cannot be linked to", () => {
  const rows = readInteractionProfiles({ data: [profile(), { displayName: "没有 id" }] });
  assert.equal(rows?.length, 1);
  assert.equal(rows?.[0]?.userId, "user-1");
});

test("a page where every row was malformed is a broken read", () => {
  assert.equal(readInteractionProfiles({ data: [{ displayName: "没有 id" }] }), null);
});

test("a row with an empty id is dropped too", () => {
  const rows = readInteractionProfiles({ data: [profile({ userId: "" }), profile({ userId: "user-2" })] });
  assert.equal(rows?.length, 1);
  assert.equal(rows?.[0]?.userId, "user-2");
});

test("a missing display name falls back to the id", () => {
  const rows = readInteractionProfiles({ data: [profile({ displayName: undefined })] });
  assert.equal(rows?.[0]?.displayName, "user-1");
});

test("a missing count is zero, and a negative count is zero", () => {
  const rows = readInteractionProfiles({
    data: [profile({ followerCount: undefined, followingCount: -5 })],
  });
  assert.equal(rows?.[0]?.followerCount, 0);
  assert.equal(rows?.[0]?.followingCount, 0);
});

test("the follow state is only true when it is true", () => {
  const rows = readInteractionProfiles({ data: [profile({ isFollowing: "yes" })] });
  assert.equal(rows?.[0]?.isFollowing, false);
});

test("both directions are read together, or neither is", () => {
  const graph = readInteractionGraph({ data: [profile()] }, { data: [] });
  assert.equal(graph?.following.length, 1);
  assert.equal(graph?.followers.length, 0);
});

test("one broken direction breaks the whole graph", () => {
  // The page is one picture. Half of it being a lie is worse than none of it.
  assert.equal(readInteractionGraph({ data: [profile()] }, { nope: true }), null);
  assert.equal(readInteractionGraph({ nope: true }, { data: [] }), null);
});

test("comments are read as the rows they hold", () => {
  const rows = readInteractionComments({
    data: [
      {
        id: "comment-1",
        articleSlug: "the-work",
        articleTitle: "那篇作品",
        articleStatus: "published",
        content: "一段评论",
        createdAt: "2026-12-04T00:00:00.000Z",
        editedAt: null,
      },
    ],
  });
  assert.equal(rows?.length, 1);
  assert.equal(rows?.[0]?.articleSlug, "the-work");
  assert.equal(rows?.[0]?.articleStatus, "published");
  assert.equal(rows?.[0]?.editedAt, null);
});

test("a comment list that is not an envelope is a broken read", () => {
  assert.equal(readInteractionComments({}), null);
  assert.equal(readInteractionComments({ data: 7 }), null);
});

test("an empty comment list is empty, not broken", () => {
  assert.deepEqual(readInteractionComments({ data: [] }), []);
});

test("a comment without an id is dropped", () => {
  // The one good row survives; the malformed one does not become a row that
  // does nothing.
  const rows = readInteractionComments({
    data: [{ id: "comment-1" }, { content: "没有 id" }],
  });
  assert.equal(rows?.length, 1);
  assert.equal(rows?.[0]?.id, "comment-1");
});

test("a comment page where every row was malformed is a broken read", () => {
  assert.equal(readInteractionComments({ data: [{ content: "没有 id" }] }), null);
});

test("a comment with missing fields reads as empty fields", () => {
  const rows = readInteractionComments({ data: [{ id: "comment-1" }] });
  assert.equal(rows?.[0]?.articleSlug, "");
  assert.equal(rows?.[0]?.articleTitle, "");
  assert.equal(rows?.[0]?.articleStatus, "");
  assert.equal(rows?.[0]?.content, "");
  assert.equal(rows?.[0]?.createdAt, "");
  assert.equal(rows?.[0]?.editedAt, null);
});

test("an edited comment keeps its edit time", () => {
  const rows = readInteractionComments({
    data: [{ id: "comment-1", editedAt: "2026-12-05T00:00:00.000Z" }],
  });
  assert.equal(rows?.[0]?.editedAt, "2026-12-05T00:00:00.000Z");
});

test("a work is named by its title, and a missing work is named as removed", () => {
  const copy = { commentOn: (title: string) => `评论于《${title}》`, commentUntitled: "评论于一篇已删除的作品" };
  assert.equal(
    commentWorkLabel(
      { id: "c", articleSlug: "s", articleTitle: "那篇作品", articleStatus: "published", content: "", createdAt: "", editedAt: null },
      copy,
    ),
    "评论于《那篇作品》",
  );
  assert.equal(
    commentWorkLabel(
      { id: "c", articleSlug: "s", articleTitle: "", articleStatus: "deleted", content: "", createdAt: "", editedAt: null },
      copy,
    ),
    "评论于一篇已删除的作品",
  );
});

test("an excerpt is bounded and says that something was left out", () => {
  assert.equal(commentExcerpt("短", 160), "短");
  assert.equal(commentExcerpt("abcdef", 3), "abc…");
  assert.equal(commentExcerpt("abcdef", 6), "abcdef");
  // A limit of zero is a limit, not a crash.
  assert.equal(commentExcerpt("abcdef", 0), "");
});

test("the address of a work points at its comment section", () => {
  const comment = {
    id: "c", articleSlug: "the-work", articleTitle: "", articleStatus: "published",
    content: "", createdAt: "", editedAt: null,
  };
  assert.equal(commentWorkHref(comment, "zh-CN"), "/articles/the-work#nw-comments-title");
  assert.equal(commentWorkHref(comment, "en"), "/en/articles/the-work#nw-comments-title");
});

test("an address is escaped, so a slug cannot break out of the path", () => {
  const comment = {
    id: "c", articleSlug: "a/b?c=d", articleTitle: "", articleStatus: "published",
    content: "", createdAt: "", editedAt: null,
  };
  assert.equal(commentWorkHref(comment, "zh-CN"), "/articles/a%2Fb%3Fc%3Dd#nw-comments-title");
});
