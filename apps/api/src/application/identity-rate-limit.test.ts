import assert from "node:assert/strict";
import test from "node:test";

import { IdentityRateLimitError } from "../domain/errors.ts";
import {
  IDENTITY_LIMITS,
  createIdentityRateLimiter,
  identityRateKey,
  identityRateLimitKeysForRecovery,
  type IdentityRateLimitStore,
} from "./identity-rate-limit.ts";

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function createInMemoryRateLimitStore(now: () => number): IdentityRateLimitStore & {
  resetKey(key: string): void;
  counts(): Map<string, number>;
} {
  const buckets = new Map<string, { attempts: number; resetAtMs: number }>();
  return {
    async consumeRateLimit({ key, limit, windowSeconds }) {
      const currentMs = now();
      const existing = buckets.get(key);
      if (!existing || existing.resetAtMs <= currentMs) {
        const resetAtMs = currentMs + windowSeconds * 1000;
        buckets.set(key, { attempts: 1, resetAtMs });
        return { allowed: true, attempts: 1, resetAt: new Date(resetAtMs).toISOString() };
      }
      if (existing.attempts >= limit) {
        return {
          allowed: false,
          attempts: existing.attempts,
          resetAt: new Date(existing.resetAtMs).toISOString(),
        };
      }
      existing.attempts += 1;
      return {
        allowed: true,
        attempts: existing.attempts,
        resetAt: new Date(existing.resetAtMs).toISOString(),
      };
    },
    resetKey(key: string) {
      buckets.delete(key);
    },
    counts() {
      return new Map(Array.from(buckets.entries(), ([k, v]) => [k, v.attempts]));
    },
  };
}

test("single attacker IP exhausting 5 login attempts is throttled without locking out the legitimate user from another IP", async () => {
  let clockMs = Date.parse("2026-12-22T12:00:00.000Z");
  const store = createInMemoryRateLimitStore(() => clockMs);
  const limiter = createIdentityRateLimiter({ store, env: {}, now: () => clockMs });

  const victim = "victim@example.com";
  const attackerIp = "198.51.100.10";
  const victimIp = "203.0.113.42";

  for (let i = 0; i < IDENTITY_LIMITS.login.perIpEmail; i += 1) {
    await limiter.limitLogin(victim, attackerIp, SECRET);
  }

  // 6th attempt from the attacker IP is rejected with 429 + Retry-After.
  await assert.rejects(
    () => limiter.limitLogin(victim, attackerIp, SECRET),
    (error: unknown) =>
      error instanceof IdentityRateLimitError &&
      error.retryAfterSeconds >= 1 &&
      error.retryAfterSeconds <= IDENTITY_LIMITS.login.windowSeconds,
  );

  // Legitimate user on a different IP can still authenticate cleanly.
  await limiter.limitLogin(victim, victimIp, SECRET);
  await limiter.limitLogin(victim, victimIp, SECRET);

  // After the window expires, the original IP recovers cleanly.
  clockMs += IDENTITY_LIMITS.login.windowSeconds * 1000 + 1000;
  await limiter.limitLogin(victim, attackerIp, SECRET);
});

test("distributed login spraying across distinct IPs still hits the global per-email ceiling", async () => {
  const clockMs = Date.parse("2026-12-22T12:00:00.000Z");
  const store = createInMemoryRateLimitStore(() => clockMs);
  const limiter = createIdentityRateLimiter({ store, env: {}, now: () => clockMs });

  const victim = "victim@example.com";
  const ipsNeeded = IDENTITY_LIMITS.login.perEmailGlobal / IDENTITY_LIMITS.login.perIpEmail;
  for (let ipIdx = 0; ipIdx < ipsNeeded; ipIdx += 1) {
    const ip = `198.51.100.${ipIdx + 1}`;
    for (let attempt = 0; attempt < IDENTITY_LIMITS.login.perIpEmail; attempt += 1) {
      await limiter.limitLogin(victim, ip, SECRET);
    }
  }

  // Next attempt from a brand-new IP is blocked by the global per-email safety ceiling.
  await assert.rejects(
    () => limiter.limitLogin(victim, "203.0.113.99", SECRET),
    (error: unknown) =>
      error instanceof IdentityRateLimitError && error.retryAfterSeconds >= 1,
  );
});

test("single attacker IP exhausting 5 password-reset requests cannot lock out the victim on another IP", async () => {
  let clockMs = Date.parse("2026-12-22T12:00:00.000Z");
  const store = createInMemoryRateLimitStore(() => clockMs);
  const limiter = createIdentityRateLimiter({ store, env: {}, now: () => clockMs });

  const victim = "victim@example.com";
  const attackerIp = "198.51.100.77";
  const victimIp = "203.0.113.88";

  for (let i = 0; i < IDENTITY_LIMITS.passwordReset.perIpEmail; i += 1) {
    await limiter.limitPasswordResetRequest(victim, attackerIp, SECRET);
  }

  // Attacker is blocked on attempt #6.
  await assert.rejects(
    () => limiter.limitPasswordResetRequest(victim, attackerIp, SECRET),
    (error: unknown) =>
      error instanceof IdentityRateLimitError &&
      error.retryAfterSeconds >= 1 &&
      error.retryAfterSeconds <= IDENTITY_LIMITS.passwordReset.windowSeconds,
  );

  // Victim on another IP can still trigger a legitimate recovery email.
  await limiter.limitPasswordResetRequest(victim, victimIp, SECRET);

  // Window expiry restores quota cleanly.
  clockMs += IDENTITY_LIMITS.passwordReset.windowSeconds * 1000 + 1000;
  await limiter.limitPasswordResetRequest(victim, attackerIp, SECRET);
});

test("distributed password-reset spraying still enforces the global per-email ceiling", async () => {
  const clockMs = Date.parse("2026-12-22T12:00:00.000Z");
  const store = createInMemoryRateLimitStore(() => clockMs);
  const limiter = createIdentityRateLimiter({ store, env: {}, now: () => clockMs });

  const victim = "victim@example.com";
  const ipsNeeded =
    IDENTITY_LIMITS.passwordReset.perEmailGlobal / IDENTITY_LIMITS.passwordReset.perIpEmail;
  for (let ipIdx = 0; ipIdx < ipsNeeded; ipIdx += 1) {
    const ip = `198.51.100.${10 + ipIdx}`;
    for (let attempt = 0; attempt < IDENTITY_LIMITS.passwordReset.perIpEmail; attempt += 1) {
      await limiter.limitPasswordResetRequest(victim, ip, SECRET);
    }
  }

  await assert.rejects(
    () => limiter.limitPasswordResetRequest(victim, "203.0.113.200", SECRET),
    IdentityRateLimitError,
  );
});

test("rate-limit keys never contain raw emails or IPs and support deterministic operator recovery reset", async () => {
  const clockMs = Date.parse("2026-12-22T12:00:00.000Z");
  const store = createInMemoryRateLimitStore(() => clockMs);
  const limiter = createIdentityRateLimiter({ store, env: {}, now: () => clockMs });

  const email = "reader@example.com";
  const ip = "203.0.113.5";
  for (let i = 0; i < IDENTITY_LIMITS.login.perIpEmail; i += 1) {
    await limiter.limitLogin(email, ip, SECRET);
  }
  await assert.rejects(() => limiter.limitLogin(email, ip, SECRET), IdentityRateLimitError);

  const recoveryKeys = identityRateLimitKeysForRecovery({ secret: SECRET, email, ip });
  assert.ok(recoveryKeys.length >= 5);
  for (const entry of recoveryKeys) {
    assert.match(entry.key, /^[0-9a-f]{64}$/);
    assert.ok(!entry.key.includes(email));
    assert.ok(!entry.key.includes(ip));
  }
  assert.equal(
    recoveryKeys.find((entry) => entry.scope === "login:email")?.key,
    identityRateKey(SECRET, "login:email", email),
  );

  // Controlled recovery clearing the email and (ip, email) buckets unblocks login immediately.
  for (const entry of recoveryKeys) store.resetKey(entry.key);
  await limiter.limitLogin(email, ip, SECRET);
});
