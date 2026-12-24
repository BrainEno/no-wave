import assert from "node:assert/strict";
import test from "node:test";
import {
  SOCIAL_RATE_LIMIT_POLICIES,
  computeSocialRateLimitKey,
  evaluateSocialBucketAllowance,
  getSocialRateLimitPolicy,
} from "./social-rate-limit-policy.ts";

test("social rate limit policies cover all social write actions with positive bounds", () => {
  const actions = Object.keys(SOCIAL_RATE_LIMIT_POLICIES) as Array<keyof typeof SOCIAL_RATE_LIMIT_POLICIES>;
  assert.equal(actions.length, 7);
  for (const action of actions) {
    const policy = getSocialRateLimitPolicy(action);
    assert.ok(policy.windowSeconds > 0);
    assert.ok(policy.maxRequests > 0);
    assert.ok(policy.burstAllowance > 0);
    assert.ok(policy.burstAllowance <= policy.maxRequests);
  }
});

test("computeSocialRateLimitKey scopes actor vs actor+target accurately", () => {
  assert.equal(
    computeSocialRateLimitKey({ action: "user.follow", actorId: "u1", targetId: "u2" }),
    "social:user.follow:u1",
  );
  assert.equal(
    computeSocialRateLimitKey({ action: "message.send", actorId: "u1", targetId: "conv-1" }),
    "social:message.send:u1:conv-1",
  );
  assert.equal(
    computeSocialRateLimitKey({ action: "comment.create", actorId: "u1", targetId: "slug-1" }),
    "social:comment.create:u1:slug-1",
  );
});

test("evaluateSocialBucketAllowance computes remaining budget and retry-after seconds", () => {
  const ok = evaluateSocialBucketAllowance({ action: "comment.create", currentCount: 4, windowElapsedSeconds: 10 });
  assert.equal(ok.allowed, true);
  assert.equal(ok.remaining, 6);
  assert.equal(ok.retryAfterSeconds, 0);

  const denied = evaluateSocialBucketAllowance({ action: "comment.create", currentCount: 10, windowElapsedSeconds: 18 });
  assert.equal(denied.allowed, false);
  assert.equal(denied.remaining, 0);
  assert.equal(denied.retryAfterSeconds, 42);
});
