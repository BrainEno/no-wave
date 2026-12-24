import assert from "node:assert/strict";
import test from "node:test";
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
import type { InteractionComment, InteractionProfile } from "../interaction-lists.ts";

function makeProfile(id: string, name: string, followers: number, isFollowing: boolean): InteractionProfile {
  return { userId: id, displayName: name, bio: `Bio of ${name}`, followerCount: followers, followingCount: 3, isFollowing };
}

test("applyFollowMutationToGraph reconciles unfollow and follow-back across both lists without regressions", () => {
  const initial = {
    following: [makeProfile("u1", "Alpha", 20, true), makeProfile("u2", "Beta", 10, true)],
    followers: [makeProfile("u1", "Alpha", 20, true), makeProfile("u3", "Gamma", 5, false)],
  };

  // Unfollow a mutual follower (the Round 7 bug fix: followers list must flip isFollowing -> false)
  const afterUnfollow = applyFollowMutationToGraph(initial, initial.following[0]!, false);
  assert.deepEqual(afterUnfollow.following.map((p) => p.userId), ["u2"]);
  const u1InFollowers = afterUnfollow.followers.find((p) => p.userId === "u1");
  assert.equal(u1InFollowers?.isFollowing, false);
  assert.equal(summarizeFollowGraph(afterUnfollow).mutuals.length, 0);

  // Follow back a follower -> must appear in following list AND flip isFollowing -> true in followers
  const afterFollowBack = applyFollowMutationToGraph(afterUnfollow, afterUnfollow.followers[1]!, true);
  assert.ok(afterFollowBack.following.some((p) => p.userId === "u3" && p.isFollowing === true));
  assert.equal(afterFollowBack.followers.find((p) => p.userId === "u3")?.isFollowing, true);
  assert.deepEqual(summarizeFollowGraph(afterFollowBack).mutuals.map((p) => p.userId), ["u3"]);
});

test("relationship status & bilingual action copy cover all 4 states", () => {
  assert.equal(deriveRelationshipStatus({ isFollowing: true, followsViewer: true }), "mutual");
  assert.equal(deriveRelationshipStatus({ isFollowing: true, followsViewer: false }), "following");
  assert.equal(deriveRelationshipStatus({ isFollowing: false, followsViewer: true }), "followed_by");
  assert.equal(deriveRelationshipStatus({ isFollowing: false, followsViewer: false }), "none");

  assert.equal(relationshipActionCopy("mutual", "zh-CN").nextVerb, "DELETE");
  assert.equal(relationshipActionCopy("followed_by", "zh-CN").nextVerb, "POST");
  assert.equal(relationshipActionCopy("none", "en").nextVerb, "POST");
});

test("profile and comment filters handle sorting, case-insensitive matching, and deduplication", () => {
  const profiles = [
    makeProfile("u1", "Zeta", 5, true),
    makeProfile("u2", "Alpha", 50, true),
    makeProfile("u3", "Beta", 12, false),
  ];
  const byFollowers = filterAndSortProfiles({ profiles, query: "", sort: "followers", locale: "en" });
  assert.deepEqual(byFollowers.map((p) => p.userId), ["u2", "u3", "u1"]);

  const byName = filterAndSortProfiles({ profiles, query: "", sort: "name", locale: "en" });
  assert.deepEqual(byName.map((p) => p.userId), ["u2", "u3", "u1"]);

  const comments: InteractionComment[] = [
    { id: "cm1", articleSlug: "rain", articleTitle: "Rainy Night", articleStatus: "published", content: "Poetic rhythm", createdAt: "2026-12-23T10:00:00Z", editedAt: null },
    { id: "cm2", articleSlug: "wind", articleTitle: "Wind", articleStatus: "published", content: "Quiet pacing", createdAt: "2026-12-23T11:00:00Z", editedAt: null },
  ];
  assert.equal(filterInteractionComments(comments, "poetic").length, 1);
  assert.equal(mergeUniqueById([{ id: "1" }], [{ id: "1" }, { id: "2" }]).length, 2);
});
