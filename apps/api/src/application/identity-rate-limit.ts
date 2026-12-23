import { createHmac } from "node:crypto";
import { IdentityRateLimitError } from "../domain/errors.ts";

/**
 * Identity rate-limit policy and HMAC-keyed quota enforcement (issue #440).
 *
 * Design goals:
 * 1. Keep strict per-IP and per-(IP, email) anti-brute-force floors (`5/15m` for
 *    login, `5/h` for password reset) so a single attacker cannot guess passwords
 *    or flood recovery emails.
 * 2. Prevent single-source targeted account lockout: previously, a shared `5/15m`
 *    `login:email` bucket and `5/h` `password-reset:email` bucket were charged
 *    before credential verification, letting one attacker IP lock out a victim's
 *    legitimate login and password recovery indefinitely with ~10 req/hour.
 *    Splitting enforcement into a tight `(ip, email)` bucket (`5`) plus a higher
 *    global `email` safety ceiling (`20` for login, `15` for password reset)
 *    blocks single-IP lockout while still bounding distributed credential
 *    stuffing and email bombing.
 * 3. Never store raw emails, IPs, or session IDs in rate-limit keys — every key
 *    is derived via domain-separated HMAC-SHA256 (`bot-thk:identity-rate-limit:v1`).
 */

export const IDENTITY_RATE_LIMIT_DOMAIN = "bot-thk:identity-rate-limit:v1";

export const IDENTITY_WINDOW_SECONDS = 15 * 60;
export const IDENTITY_HOURLY_WINDOW_SECONDS = 60 * 60;

export const IDENTITY_LIMITS = Object.freeze({
  login: Object.freeze({
    perIp: 60,
    perIpEmail: 5,
    perEmailGlobal: 20,
    windowSeconds: IDENTITY_WINDOW_SECONDS,
  }),
  register: Object.freeze({
    defaultPerIp: 20,
    perEmailGlobal: 5,
    windowSeconds: IDENTITY_HOURLY_WINDOW_SECONDS,
  }),
  passwordReset: Object.freeze({
    perIp: 20,
    perIpEmail: 5,
    perEmailGlobal: 15,
    windowSeconds: IDENTITY_HOURLY_WINDOW_SECONDS,
  }),
  tokenAction: Object.freeze({
    perIp: 120,
    perSession: 120,
    windowSeconds: IDENTITY_WINDOW_SECONDS,
  }),
});

export type RateLimitConsumeResult = {
  allowed: boolean;
  attempts?: number;
  resetAt: string;
};

export type IdentityRateLimitStore = {
  consumeRateLimit(input: {
    key: string;
    limit: number;
    windowSeconds: number;
  }): Promise<RateLimitConsumeResult>;
};

export function identityRateKey(secret: string, scope: string, subject: string): string {
  const key = createHmac("sha256", secret).update(IDENTITY_RATE_LIMIT_DOMAIN).digest();
  return createHmac("sha256", key).update(JSON.stringify([scope, subject])).digest("hex");
}

export function ipEmailSubject(ip: string, email: string): string {
  return `${ip}\0${email}`;
}

export function resolveRegisterIpLimit(env: NodeJS.ProcessEnv): number {
  const raw = env.AUTH_REGISTER_IP_LIMIT?.trim();
  if (!raw) return IDENTITY_LIMITS.register.defaultPerIp;
  if (!/^\d+$/.test(raw)) return IDENTITY_LIMITS.register.defaultPerIp;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1
    ? parsed
    : IDENTITY_LIMITS.register.defaultPerIp;
}

/**
 * Computes the deterministic HMAC rate-limit keys associated with a given
 * account/IP pair, for controlled operator unlock or test cleanup without
 * duplicating HMAC derivation logic.
 */
export function identityRateLimitKeysForRecovery(input: {
  secret: string;
  email: string;
  ip?: string;
}): readonly { scope: string; key: string }[] {
  const entries: Array<{ scope: string; key: string }> = [
    { scope: "login:email", key: identityRateKey(input.secret, "login:email", input.email) },
    {
      scope: "password-reset:email",
      key: identityRateKey(input.secret, "password-reset:email", input.email),
    },
    { scope: "register:email", key: identityRateKey(input.secret, "register:email", input.email) },
  ];
  if (input.ip) {
    const pair = ipEmailSubject(input.ip, input.email);
    entries.push(
      { scope: "login:ip-email", key: identityRateKey(input.secret, "login:ip-email", pair) },
      {
        scope: "password-reset:ip-email",
        key: identityRateKey(input.secret, "password-reset:ip-email", pair),
      },
    );
  }
  return Object.freeze(entries);
}

export function createIdentityRateLimiter(options: {
  store: IdentityRateLimitStore;
  env: NodeJS.ProcessEnv;
  now?: () => number;
}) {
  const { store, env } = options;
  const now = options.now ?? Date.now;

  async function consume(
    scope: string,
    subject: string,
    limit: number,
    windowSeconds: number,
    secret: string,
  ): Promise<void> {
    // Expired state is swept by the explicit maintenance runner, never by an identity request.
    const result = await store.consumeRateLimit({
      key: identityRateKey(secret, scope, subject),
      limit,
      windowSeconds,
    });
    if (!result.allowed) {
      const wait = Math.ceil((new Date(result.resetAt).getTime() - now()) / 1000);
      throw new IdentityRateLimitError(Number.isFinite(wait) ? Math.max(1, wait) : windowSeconds);
    }
  }

  async function limitLogin(email: string, ip: string, secret: string): Promise<void> {
    const { perIp, perIpEmail, perEmailGlobal, windowSeconds } = IDENTITY_LIMITS.login;
    await consume("login:ip", ip, perIp, windowSeconds, secret);
    await consume("login:ip-email", ipEmailSubject(ip, email), perIpEmail, windowSeconds, secret);
    await consume("login:email", email, perEmailGlobal, windowSeconds, secret);
  }

  async function limitRegister(email: string, ip: string, secret: string): Promise<void> {
    const { perEmailGlobal, windowSeconds } = IDENTITY_LIMITS.register;
    await consume("register:ip", ip, resolveRegisterIpLimit(env), windowSeconds, secret);
    await consume("register:email", email, perEmailGlobal, windowSeconds, secret);
  }

  async function limitPasswordResetRequest(
    email: string,
    ip: string,
    secret: string,
  ): Promise<void> {
    const { perIp, perIpEmail, perEmailGlobal, windowSeconds } = IDENTITY_LIMITS.passwordReset;
    await consume("password-reset:ip", ip, perIp, windowSeconds, secret);
    await consume(
      "password-reset:ip-email",
      ipEmailSubject(ip, email),
      perIpEmail,
      windowSeconds,
      secret,
    );
    await consume("password-reset:email", email, perEmailGlobal, windowSeconds, secret);
  }

  async function limitTokenAction(
    action: "refresh" | "logout",
    ip: string,
    secret: string,
  ): Promise<void> {
    const { perIp, windowSeconds } = IDENTITY_LIMITS.tokenAction;
    await consume(`${action}:ip`, ip, perIp, windowSeconds, secret);
  }

  return Object.freeze({
    consume,
    limitLogin,
    limitRegister,
    limitPasswordResetRequest,
    limitTokenAction,
  });
}
