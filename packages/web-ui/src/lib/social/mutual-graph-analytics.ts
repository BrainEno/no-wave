import type { InteractionProfile } from "@/lib/interaction-lists.ts";
import type { FollowGraphSnapshot } from "./relationship-state.ts";

export type MutualGraphMetrics = Readonly<{
  followingCount: number;
  followersCount: number;
  mutualCount: number;
  pendingFollowBackCount: number;
  oneWayFollowingCount: number;
  reciprocityRatio: number;
}>;

export type FollowBackSuggestion = Readonly<{
  profile: InteractionProfile;
  score: number;
  reason: "active-author" | "high-reach" | "recent-follower";
}>;

export function computeMutualGraphMetrics(graph: FollowGraphSnapshot): MutualGraphMetrics {
  const followingIds = new Set(graph.following.map((p) => p.userId));
  const followerIds = new Set(graph.followers.map((p) => p.userId));

  let mutualCount = 0;
  for (const id of followingIds) {
    if (followerIds.has(id)) mutualCount += 1;
  }

  const pendingFollowBackCount = Math.max(0, followerIds.size - mutualCount);
  const oneWayFollowingCount = Math.max(0, followingIds.size - mutualCount);
  const unionSize = followingIds.size + followerIds.size - mutualCount;
  const reciprocityRatio = unionSize === 0 ? 0 : Math.round((mutualCount / unionSize) * 1000) / 1000;

  return Object.freeze({
    followingCount: followingIds.size,
    followersCount: followerIds.size,
    mutualCount,
    pendingFollowBackCount,
    oneWayFollowingCount,
    reciprocityRatio,
  });
}

export function rankFollowBackSuggestions(
  graph: FollowGraphSnapshot,
  limit = 6,
): readonly FollowBackSuggestion[] {
  const followingIds = new Set(graph.following.map((p) => p.userId));
  const candidates = graph.followers.filter((profile) => !followingIds.has(profile.userId) && !profile.isFollowing);

  const scored: FollowBackSuggestion[] = candidates.map((profile, index) => {
    const hasBio = profile.bio.trim().length > 0 ? 15 : 0;
    const reach = Math.min(50, Math.log10(profile.followerCount + 1) * 20);
    const recency = Math.max(0, 20 - index);
    const score = Math.round((hasBio + reach + recency) * 10) / 10;
    const reason: FollowBackSuggestion["reason"] =
      profile.followerCount >= 10
        ? "high-reach"
        : profile.bio.trim().length > 0
          ? "active-author"
          : "recent-follower";
    return Object.freeze({ profile, score, reason });
  });

  scored.sort((a, b) => b.score - a.score || a.profile.displayName.localeCompare(b.profile.displayName));
  return Object.freeze(scored.slice(0, Math.max(0, limit)));
}

export function findMutualOverlap(
  graphA: readonly InteractionProfile[],
  graphB: readonly InteractionProfile[],
): readonly InteractionProfile[] {
  const idsB = new Set(graphB.map((p) => p.userId));
  const seen = new Set<string>();
  const overlap: InteractionProfile[] = [];
  for (const profile of graphA) {
    if (idsB.has(profile.userId) && !seen.has(profile.userId)) {
      seen.add(profile.userId);
      overlap.push(profile);
    }
  }
  return Object.freeze(overlap);
}
