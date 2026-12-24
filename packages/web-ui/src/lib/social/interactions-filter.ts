/**
 * Filtering, sorting, and deduplication helpers for the Interactions
 * social dashboard (Mutuals / Following / Followers / Comments).
 */

import type { InteractionComment, InteractionProfile } from "../interaction-lists.ts";

export type InteractionsTab = "mutuals" | "following" | "followers" | "comments";
export type ProfileSortMode = "recent" | "name" | "followers";

export function filterAndSortProfiles(input: {
  profiles: readonly InteractionProfile[];
  query: string;
  sort: ProfileSortMode;
}): InteractionProfile[] {
  const q = input.query.trim().toLowerCase();
  const filtered = q
    ? input.profiles.filter((profile) => {
        const haystack = [profile.displayName, profile.userId, profile.bio]
          .join(" ")
          .toLowerCase();
        return haystack.includes(q);
      })
    : [...input.profiles];

  if (input.sort === "name") {
    filtered.sort((a, b) =>
      (a.displayName || a.userId).localeCompare(b.displayName || b.userId, "zh-Hans-CN"),
    );
  } else if (input.sort === "followers") {
    filtered.sort((a, b) => b.followerCount - a.followerCount || a.userId.localeCompare(b.userId));
  }
  return filtered;
}

export function filterInteractionComments(
  comments: readonly InteractionComment[],
  query: string,
): InteractionComment[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...comments];
  return comments.filter((comment) => {
    const haystack = [
      comment.content,
      comment.articleTitle,
      comment.articleSlug,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function mergeUniqueById<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of existing) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}
