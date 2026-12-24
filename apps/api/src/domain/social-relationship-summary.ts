/**
 * Domain model for bidirectional follow relationships and mutual-follow eligibility.
 *
 * Keeps relationship classification, reciprocity metrics, and DM mutual-follow
 * checks deterministic and free of persistence or transport details.
 */

export type BidirectionalRelation = "self" | "none" | "following" | "followed_by" | "mutual";

export type RelationshipEdge = Readonly<{
  followerId: string;
  targetUserId: string;
  createdAt?: string;
}>;

export type RelationshipSummary = Readonly<{
  viewerId: string;
  targetUserId: string;
  relation: BidirectionalRelation;
  viewerFollowsTarget: boolean;
  targetFollowsViewer: boolean;
  isMutual: boolean;
}>;

export type FollowGraphStats = Readonly<{
  followingCount: number;
  followersCount: number;
  mutualCount: number;
  pendingFollowBackCount: number;
  oneWayFollowingCount: number;
  reciprocityRatio: number;
}>;

export function classifyBidirectionalRelation(input: {
  viewerId: string;
  targetUserId: string;
  viewerFollowsTarget: boolean;
  targetFollowsViewer: boolean;
}): RelationshipSummary {
  const { viewerId, targetUserId, viewerFollowsTarget, targetFollowsViewer } = input;
  if (viewerId === targetUserId) {
    return Object.freeze({
      viewerId,
      targetUserId,
      relation: "self",
      viewerFollowsTarget: false,
      targetFollowsViewer: false,
      isMutual: false,
    });
  }
  const relation: BidirectionalRelation =
    viewerFollowsTarget && targetFollowsViewer
      ? "mutual"
      : viewerFollowsTarget
        ? "following"
        : targetFollowsViewer
          ? "followed_by"
          : "none";

  return Object.freeze({
    viewerId,
    targetUserId,
    relation,
    viewerFollowsTarget,
    targetFollowsViewer,
    isMutual: relation === "mutual",
  });
}

export function deriveMutualUserIds(
  followingIds: Iterable<string>,
  followerIds: Iterable<string>,
): ReadonlySet<string> {
  const followingSet = new Set(followingIds);
  const mutuals = new Set<string>();
  for (const id of followerIds) {
    if (followingSet.has(id)) {
      mutuals.add(id);
    }
  }
  return mutuals;
}

export function computeFollowGraphStats(
  followingIds: Iterable<string>,
  followerIds: Iterable<string>,
): FollowGraphStats {
  const followingSet = new Set(followingIds);
  const followerSet = new Set(followerIds);
  const mutualSet = deriveMutualUserIds(followingSet, followerSet);
  const unionSize = followingSet.size + followerSet.size - mutualSet.size;
  const reciprocityRatio = unionSize === 0 ? 0 : Math.round((mutualSet.size / unionSize) * 1000) / 1000;

  return Object.freeze({
    followingCount: followingSet.size,
    followersCount: followerSet.size,
    mutualCount: mutualSet.size,
    pendingFollowBackCount: Math.max(0, followerSet.size - mutualSet.size),
    oneWayFollowingCount: Math.max(0, followingSet.size - mutualSet.size),
    reciprocityRatio,
  });
}

export function buildRelationshipIndex(
  viewerId: string,
  edges: readonly RelationshipEdge[],
): ReadonlyMap<string, RelationshipSummary> {
  const following = new Set<string>();
  const followers = new Set<string>();
  const counterparties = new Set<string>();

  for (const edge of edges) {
    if (edge.followerId === viewerId && edge.targetUserId !== viewerId) {
      following.add(edge.targetUserId);
      counterparties.add(edge.targetUserId);
    } else if (edge.targetUserId === viewerId && edge.followerId !== viewerId) {
      followers.add(edge.followerId);
      counterparties.add(edge.followerId);
    }
  }

  const index = new Map<string, RelationshipSummary>();
  for (const userId of counterparties) {
    index.set(
      userId,
      classifyBidirectionalRelation({
        viewerId,
        targetUserId: userId,
        viewerFollowsTarget: following.has(userId),
        targetFollowsViewer: followers.has(userId),
      }),
    );
  }
  return index;
}

export function canStartDirectMessage(input: {
  policy: "everyone" | "mutuals" | "nobody";
  isBlocked: boolean;
  relation: BidirectionalRelation;
}): { allowed: boolean; reason: "ok" | "self" | "blocked" | "policy_nobody" | "policy_mutuals_only" } {
  if (input.relation === "self") return { allowed: false, reason: "self" };
  if (input.isBlocked) return { allowed: false, reason: "blocked" };
  if (input.policy === "nobody") return { allowed: false, reason: "policy_nobody" };
  if (input.policy === "mutuals" && input.relation !== "mutual") {
    return { allowed: false, reason: "policy_mutuals_only" };
  }
  return { allowed: true, reason: "ok" };
}
