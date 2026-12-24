/**
 * Four-state social relationship model (none / following / followed_by / mutual)
 * and atomic cross-list reconciliation for the account's follow graph.
 */

import type { InteractionProfile } from "../interaction-lists.ts";

export type RelationshipStatus = "none" | "following" | "followed_by" | "mutual";

export type FollowGraphSnapshot = Readonly<{
  following: readonly InteractionProfile[];
  followers: readonly InteractionProfile[];
}>;

export type ReconciledGraphSummary = Readonly<{
  mutuals: readonly InteractionProfile[];
  mutualIds: ReadonlySet<string>;
  followingIds: ReadonlySet<string>;
  followerIds: ReadonlySet<string>;
  counts: Readonly<{
    mutual: number;
    following: number;
    followers: number;
  }>;
}>;

export function deriveRelationshipStatus(input: {
  isFollowing: boolean;
  followsViewer: boolean;
}): RelationshipStatus {
  if (input.isFollowing && input.followsViewer) return "mutual";
  if (input.isFollowing) return "following";
  if (input.followsViewer) return "followed_by";
  return "none";
}

export function relationshipActionCopy(
  status: RelationshipStatus,
  locale: "zh-CN" | "en",
): Readonly<{
  label: string;
  hoverLabel: string;
  badge: string | null;
  ariaLabel: string;
  nextVerb: "POST" | "DELETE";
}> {
  if (locale === "en") {
    switch (status) {
      case "mutual":
        return Object.freeze({
          label: "Mutual",
          hoverLabel: "Unfollow",
          badge: "Mutual follow",
          ariaLabel: "Mutual follow — click to unfollow",
          nextVerb: "DELETE",
        });
      case "following":
        return Object.freeze({
          label: "Following",
          hoverLabel: "Unfollow",
          badge: null,
          ariaLabel: "Following — click to unfollow",
          nextVerb: "DELETE",
        });
      case "followed_by":
        return Object.freeze({
          label: "Follow back",
          hoverLabel: "Follow back",
          badge: "Follows you",
          ariaLabel: "Follows you — click to follow back",
          nextVerb: "POST",
        });
      default:
        return Object.freeze({
          label: "Follow",
          hoverLabel: "Follow",
          badge: null,
          ariaLabel: "Follow this author",
          nextVerb: "POST",
        });
    }
  }

  switch (status) {
    case "mutual":
      return Object.freeze({
        label: "互相关注",
        hoverLabel: "取消关注",
        badge: "互相关注",
        ariaLabel: "已互相关注，点击取消关注",
        nextVerb: "DELETE",
      });
    case "following":
      return Object.freeze({
        label: "已关注",
        hoverLabel: "取消关注",
        badge: null,
        ariaLabel: "已关注，点击取消关注",
        nextVerb: "DELETE",
      });
    case "followed_by":
      return Object.freeze({
        label: "回关",
        hoverLabel: "回关",
        badge: "关注了你",
        ariaLabel: "对方关注了你，点击回关",
        nextVerb: "POST",
      });
    default:
      return Object.freeze({
        label: "关注",
        hoverLabel: "关注",
        badge: null,
        ariaLabel: "关注这位作者",
        nextVerb: "POST",
      });
  }
}

export function summarizeFollowGraph(graph: FollowGraphSnapshot): ReconciledGraphSummary {
  const followingIds = new Set<string>();
  const followerIds = new Set<string>();

  for (const profile of graph.following) {
    followingIds.add(profile.userId);
  }
  for (const profile of graph.followers) {
    followerIds.add(profile.userId);
  }

  const mutualIds = new Set<string>();
  const mutuals: InteractionProfile[] = [];
  for (const profile of graph.followers) {
    if (profile.isFollowing || followingIds.has(profile.userId)) {
      if (!mutualIds.has(profile.userId)) {
        mutualIds.add(profile.userId);
        mutuals.push({ ...profile, isFollowing: true });
      }
    }
  }
  for (const profile of graph.following) {
    if (followerIds.has(profile.userId) && !mutualIds.has(profile.userId)) {
      mutualIds.add(profile.userId);
      mutuals.push({ ...profile, isFollowing: true });
    }
  }

  return Object.freeze({
    mutuals: Object.freeze(mutuals),
    mutualIds,
    followingIds,
    followerIds,
    counts: Object.freeze({
      mutual: mutuals.length,
      following: graph.following.length,
      followers: graph.followers.length,
    }),
  });
}

export function applyFollowMutationToGraph(
  graph: FollowGraphSnapshot,
  target: InteractionProfile,
  nextFollowing: boolean,
): { following: InteractionProfile[]; followers: InteractionProfile[] } {
  const updatedFollowers = graph.followers.map((row) =>
    row.userId === target.userId
      ? {
          ...row,
          isFollowing: nextFollowing,
          followerCount: Math.max(
            0,
            row.followerCount + (nextFollowing === row.isFollowing ? 0 : nextFollowing ? 1 : -1),
          ),
        }
      : row,
  );

  let updatedFollowing: InteractionProfile[];
  if (nextFollowing) {
    const exists = graph.following.some((row) => row.userId === target.userId);
    if (exists) {
      updatedFollowing = graph.following.map((row) =>
        row.userId === target.userId ? { ...row, isFollowing: true } : row,
      );
    } else {
      updatedFollowing = [
        {
          ...target,
          isFollowing: true,
          followerCount: Math.max(0, target.followerCount + 1),
        },
        ...graph.following,
      ];
    }
  } else {
    updatedFollowing = graph.following.filter((row) => row.userId !== target.userId);
  }

  return {
    following: updatedFollowing,
    followers: updatedFollowers,
  };
}
