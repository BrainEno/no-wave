/**
 * Declarative rate-limit policies for social write endpoints (messaging,
 * follow graph mutations, and article comments) so API handlers and ops docs
 * share a single source of truth.
 */

export type SocialWriteAction =
  | "conversation.create"
  | "message.send"
  | "message.revoke"
  | "user.follow"
  | "comment.create"
  | "comment.edit"
  | "comment.delete";

export type SocialRateLimitPolicy = Readonly<{
  action: SocialWriteAction;
  windowSeconds: number;
  maxRequests: number;
  burstAllowance: number;
  scope: "actor" | "actor+target";
}>;

export const SOCIAL_RATE_LIMIT_POLICIES: Readonly<Record<SocialWriteAction, SocialRateLimitPolicy>> = Object.freeze({
  "conversation.create": Object.freeze({
    action: "conversation.create",
    windowSeconds: 300,
    maxRequests: 15,
    burstAllowance: 5,
    scope: "actor",
  }),
  "message.send": Object.freeze({
    action: "message.send",
    windowSeconds: 60,
    maxRequests: 30,
    burstAllowance: 10,
    scope: "actor+target",
  }),
  "message.revoke": Object.freeze({
    action: "message.revoke",
    windowSeconds: 60,
    maxRequests: 12,
    burstAllowance: 4,
    scope: "actor",
  }),
  "user.follow": Object.freeze({
    action: "user.follow",
    windowSeconds: 60,
    maxRequests: 40,
    burstAllowance: 12,
    scope: "actor",
  }),
  "comment.create": Object.freeze({
    action: "comment.create",
    windowSeconds: 60,
    maxRequests: 10,
    burstAllowance: 3,
    scope: "actor+target",
  }),
  "comment.edit": Object.freeze({
    action: "comment.edit",
    windowSeconds: 60,
    maxRequests: 15,
    burstAllowance: 5,
    scope: "actor",
  }),
  "comment.delete": Object.freeze({
    action: "comment.delete",
    windowSeconds: 60,
    maxRequests: 15,
    burstAllowance: 5,
    scope: "actor",
  }),
});

export function getSocialRateLimitPolicy(action: SocialWriteAction): SocialRateLimitPolicy {
  return SOCIAL_RATE_LIMIT_POLICIES[action];
}

export function computeSocialRateLimitKey(input: {
  action: SocialWriteAction;
  actorId: string;
  targetId?: string | null;
}): string {
  const policy = SOCIAL_RATE_LIMIT_POLICIES[input.action];
  if (policy.scope === "actor+target" && input.targetId) {
    return `social:${input.action}:${input.actorId}:${input.targetId}`;
  }
  return `social:${input.action}:${input.actorId}`;
}

export function evaluateSocialBucketAllowance(input: {
  action: SocialWriteAction;
  currentCount: number;
  windowElapsedSeconds: number;
}): Readonly<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const policy = SOCIAL_RATE_LIMIT_POLICIES[input.action];
  const remaining = Math.max(0, policy.maxRequests - input.currentCount);
  if (input.currentCount < policy.maxRequests) {
    return Object.freeze({ allowed: true, remaining, retryAfterSeconds: 0 });
  }
  const retryAfterSeconds = Math.max(1, Math.ceil(policy.windowSeconds - Math.max(0, input.windowElapsedSeconds)));
  return Object.freeze({ allowed: false, remaining: 0, retryAfterSeconds });
}
