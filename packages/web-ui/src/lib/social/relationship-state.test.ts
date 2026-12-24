import assert from "node:assert/strict";
import test from "node:test";
import type { InteractionProfile } from "../interaction-lists.ts";
import {
  applyFollowMutationToGraph,
  deriveRelationshipStatus,
  relationshipActionCopy,
  summarizeFollowGraph,
} from "./relationship-state.ts";
import {
  filterAndSortProfiles,
  filterInteractionComments,
  mergeUniqueById,
} from "./interactions-filter.ts";

const ALICE: InteractionProfile = {
  userId: "u-alice",
  displayName: "林晓",
  bio: "写诗与短篇",
  followerCount: 18,
  followingCount: 9,
  isFollowing: true,
};

const BOB: InteractionProfile = {
  userId: "u-bob",
  displayName: "周屿",
  bio: "摄影与随笔",
  followerCount: 42,
  followingCount: 12,
  isFollowing: false,
};

const CARA: InteractionProfile = {
  userId: "u-cara",
  displayName: "沈岸",
  bio: "译者",
  followerCount: 9,
  followingCount: 3,
  isFollowing: true,
};

test("deriveRelationshipStatus and relationshipActionCopy cover all 4 states in zh-CN and en", () => {
  assert.equal(deriveRelationshipStatus({ isFollowing: true, followsViewer: true }), "mutual");
  assert.equal(deriveRelationshipStatus({ isFollowing: true, followsViewer: false }), "following");
  assert.equal(deriveRelationshipStatus({ isFollowing: false, followsViewer: true }), "followed_by");
  assert.equal(deriveRelationshipStatus({ isFollowing: false, followsViewer: false }), "none");

  assert.equal(relationshipActionCopy("mutual", "zh-CN").label, "互相关注");
  assert.equal(relationshipActionCopy("mutual", "zh-CN").nextVerb, "DELETE");
  assert.equal(relationshipActionCopy("followed_by", "zh-CN").label, "回关");
  assert.equal(relationshipActionCopy("followed_by", "zh-CN").nextVerb, "POST");
  assert.equal(relationshipActionCopy("mutual", "en").badge, "Mutual follow");
});

test("summarizeFollowGraph and applyFollowMutationToGraph reconcile mutual follows atomically", () => {
  const initial = { following: [ALICE, CARA], followers: [ALICE, BOB] };
  const s1 = summarizeFollowGraph(initial);
  assert.deepEqual(s1.counts, { mutual: 1, following: 2, followers: 2 });
  assert.equal(s1.mutualIds.has("u-alice"), true);
  assert.equal(s1.mutualIds.has("u-bob"), false);

  const afterFollowBack = applyFollowMutationToGraph(initial, BOB, true);
  const s2 = summarizeFollowGraph(afterFollowBack);
  assert.deepEqual(s2.counts, { mutual: 2, following: 3, followers: 2 });
  assert.equal(s2.mutualIds.has("u-bob"), true);

  const afterUnfollow = applyFollowMutationToGraph(afterFollowBack, ALICE, false);
  const s3 = summarizeFollowGraph(afterUnfollow);
  assert.deepEqual(s3.counts, { mutual: 1, following: 2, followers: 2 });
  assert.equal(s3.mutualIds.has("u-alice"), false);
  assert.equal(afterUnfollow.followers.find((p) => p.userId === "u-alice")?.isFollowing, false);
});

test("filterAndSortProfiles, filterInteractionComments, and mergeUniqueById work accurately", () => {
  const byFollowers = filterAndSortProfiles({
    profiles: [ALICE, BOB, CARA],
    query: "",
    sort: "followers",
  });
  assert.deepEqual(byFollowers.map((p) => p.userId), ["u-bob", "u-alice", "u-cara"]);

  const searched = filterAndSortProfiles({
    profiles: [ALICE, BOB, CARA],
    query: "译者",
    sort: "recent",
  });
  assert.deepEqual(searched.map((p) => p.userId), ["u-cara"]);

  const comments = filterInteractionComments(
    [
      {
        id: "c1",
        articleSlug: "sea",
        articleTitle: "海边札记",
        articleStatus: "published",
        content: "节奏很好。",
        createdAt: "2026-12-24T10:00:00Z",
        editedAt: null,
      },
      {
        id: "c2",
        articleSlug: "rain",
        articleTitle: "冬雨",
        articleStatus: "published",
        content: "意象克制。",
        createdAt: "2026-12-24T11:00:00Z",
        editedAt: null,
      },
    ],
    "海边",
  );
  assert.deepEqual(comments.map((c) => c.id), ["c1"]);

  assert.deepEqual(
    mergeUniqueById([{ id: "1" }, { id: "2" }], [{ id: "2" }, { id: "3" }]).map((x) => x.id),
    ["1", "2", "3"],
  );
});
