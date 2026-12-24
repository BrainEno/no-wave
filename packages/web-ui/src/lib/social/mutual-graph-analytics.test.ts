import assert from "node:assert/strict";
import test from "node:test";
import {
  computeMutualGraphMetrics,
  findMutualOverlap,
  rankFollowBackSuggestions,
} from "./mutual-graph-analytics.ts";
import type { InteractionProfile } from "@/lib/interaction-lists.ts";

function makeProfile(id: string, overrides: Partial<InteractionProfile> = {}): InteractionProfile {
  return {
    userId: id,
    displayName: `User ${id}`,
    bio: "",
    followerCount: 1,
    followingCount: 1,
    isFollowing: false,
    ...overrides,
  };
}

test("computeMutualGraphMetrics calculates exact reciprocity and pending follow-backs", () => {
  const graph = {
    following: [makeProfile("u1", { isFollowing: true }), makeProfile("u2", { isFollowing: true })],
    followers: [makeProfile("u1", { isFollowing: true }), makeProfile("u3", { isFollowing: false })],
  };
  const metrics = computeMutualGraphMetrics(graph);
  assert.equal(metrics.followingCount, 2);
  assert.equal(metrics.followersCount, 2);
  assert.equal(metrics.mutualCount, 1);
  assert.equal(metrics.pendingFollowBackCount, 1);
  assert.equal(metrics.oneWayFollowingCount, 1);
  assert.equal(metrics.reciprocityRatio, 0.333);
});

test("rankFollowBackSuggestions prioritizes high-reach and bio-rich unfollowed followers", () => {
  const graph = {
    following: [makeProfile("u1", { isFollowing: true })],
    followers: [
      makeProfile("u1", { isFollowing: true }),
      makeProfile("u2", { bio: "", followerCount: 1, isFollowing: false }),
      makeProfile("u3", { bio: "Novelist", followerCount: 50, isFollowing: false }),
    ],
  };
  const suggestions = rankFollowBackSuggestions(graph, 5);
  assert.equal(suggestions.length, 2);
  assert.equal(suggestions[0]?.profile.userId, "u3");
  assert.equal(suggestions[0]?.reason, "high-reach");
});

test("findMutualOverlap returns deduplicated intersection", () => {
  const overlap = findMutualOverlap(
    [makeProfile("u1"), makeProfile("u2"), makeProfile("u1")],
    [makeProfile("u2"), makeProfile("u3")],
  );
  assert.deepEqual(overlap.map((p) => p.userId), ["u2"]);
});
