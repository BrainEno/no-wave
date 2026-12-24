/**
 * Pure domain aggregator for periodic social activity digests
 * (new mutuals, unread direct messages, comment replies, and active works).
 */

export type SocialActivityEvent = Readonly<{
  id: string;
  kind: "new_follower" | "new_mutual" | "unread_message" | "comment_reply" | "article_comment";
  actorId: string;
  targetSlug?: string | null;
  createdAt: string;
}>;

export type SocialActivityDigest = Readonly<{
  windowStartIso: string;
  windowEndIso: string;
  totalEvents: number;
  newFollowers: number;
  newMutuals: number;
  unreadMessages: number;
  commentReplies: number;
  articleComments: number;
  topDiscussedSlugs: readonly { slug: string; count: number }[];
  hasActionableItems: boolean;
}>;

export function buildSocialActivityDigest(input: {
  events: readonly SocialActivityEvent[];
  windowStartIso: string;
  windowEndIso: string;
  topSlugsLimit?: number;
}): SocialActivityDigest {
  const startMs = Date.parse(input.windowStartIso);
  const endMs = Date.parse(input.windowEndIso);
  const topLimit = Math.max(1, input.topSlugsLimit ?? 5);

  let newFollowers = 0;
  let newMutuals = 0;
  let unreadMessages = 0;
  let commentReplies = 0;
  let articleComments = 0;
  let totalEvents = 0;
  const slugCounts = new Map<string, number>();

  for (const event of input.events) {
    const ts = Date.parse(event.createdAt);
    if (Number.isFinite(startMs) && ts < startMs) continue;
    if (Number.isFinite(endMs) && ts > endMs) continue;
    totalEvents += 1;

    switch (event.kind) {
      case "new_follower": newFollowers += 1; break;
      case "new_mutual": newMutuals += 1; break;
      case "unread_message": unreadMessages += 1; break;
      case "comment_reply": commentReplies += 1; break;
      case "article_comment": articleComments += 1; break;
    }

    if (event.targetSlug) {
      slugCounts.set(event.targetSlug, (slugCounts.get(event.targetSlug) ?? 0) + 1);
    }
  }

  const topDiscussedSlugs = Array.from(slugCounts.entries())
    .map(([slug, count]) => Object.freeze({ slug, count }))
    .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug))
    .slice(0, topLimit);

  return Object.freeze({
    windowStartIso: input.windowStartIso,
    windowEndIso: input.windowEndIso,
    totalEvents,
    newFollowers,
    newMutuals,
    unreadMessages,
    commentReplies,
    articleComments,
    topDiscussedSlugs: Object.freeze(topDiscussedSlugs),
    hasActionableItems: unreadMessages > 0 || commentReplies > 0 || newMutuals > 0,
  });
}
