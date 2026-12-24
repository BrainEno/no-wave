/**
 * Domain rules for social notification fan-out:
 * - Suppresses self-notifications (you never notify yourself)
 * - Enforces symmetric block silence (ADR 0070 §2)
 * - Deduplicates rapid follow/unfollow flapping within a cooldown window
 * - Resolves comment-reply recipients cleanly without duplicate deliveries
 */

export type SocialNotificationCandidate = Readonly<{
  recipientId: string;
  actorId: string;
  kind: "comment.reply" | "comment.on_article" | "user.followed" | "message.received";
  targetId: string;
  createdAtMs: number;
}>;

export type DispatchDecision =
  | Readonly<{ dispatch: true; dedupeKey: string }>
  | Readonly<{ dispatch: false; reason: "self-action" | "blocked" | "rate-deduped" | "duplicate-recipient" }>;

export function buildNotificationDedupeKey(candidate: SocialNotificationCandidate): string {
  return `${candidate.kind}:${candidate.recipientId}:${candidate.actorId}:${candidate.targetId}`;
}

export function evaluateSocialNotificationDispatch(input: {
  candidate: SocialNotificationCandidate;
  blockedUserIds: ReadonlySet<string>;
  recentSentAtByKey?: ReadonlyMap<string, number>;
  flapCooldownMs?: number;
}): DispatchDecision {
  const { candidate, blockedUserIds, recentSentAtByKey, flapCooldownMs = 15 * 60_000 } = input;
  if (!candidate.recipientId || candidate.recipientId === candidate.actorId) {
    return Object.freeze({ dispatch: false, reason: "self-action" });
  }
  if (blockedUserIds.has(candidate.actorId) || blockedUserIds.has(candidate.recipientId)) {
    return Object.freeze({ dispatch: false, reason: "blocked" });
  }
  const dedupeKey = buildNotificationDedupeKey(candidate);
  if (recentSentAtByKey && candidate.kind === "user.followed") {
    const previousMs = recentSentAtByKey.get(dedupeKey);
    if (previousMs !== undefined && candidate.createdAtMs - previousMs < flapCooldownMs) {
      return Object.freeze({ dispatch: false, reason: "rate-deduped" });
    }
  }
  return Object.freeze({ dispatch: true, dedupeKey });
}

export function planCommentNotificationRecipients(input: {
  commentAuthorId: string;
  articleAuthorId: string;
  parentCommentAuthorId?: string | null;
  blockedByRecipient?: ReadonlyMap<string, ReadonlySet<string>>;
}): readonly { recipientId: string; kind: "comment.reply" | "comment.on_article" }[] {
  const plan: Array<{ recipientId: string; kind: "comment.reply" | "comment.on_article" }> = [];
  const planned = new Set<string>();

  const isBlocked = (recipientId: string): boolean =>
    input.blockedByRecipient?.get(recipientId)?.has(input.commentAuthorId) ?? false;

  if (
    input.parentCommentAuthorId &&
    input.parentCommentAuthorId !== input.commentAuthorId &&
    !isBlocked(input.parentCommentAuthorId)
  ) {
    planned.add(input.parentCommentAuthorId);
    plan.push({ recipientId: input.parentCommentAuthorId, kind: "comment.reply" });
  }

  if (
    input.articleAuthorId &&
    input.articleAuthorId !== input.commentAuthorId &&
    !planned.has(input.articleAuthorId) &&
    !isBlocked(input.articleAuthorId)
  ) {
    planned.add(input.articleAuthorId);
    plan.push({ recipientId: input.articleAuthorId, kind: "comment.on_article" });
  }

  return Object.freeze(plan);
}
