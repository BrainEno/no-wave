import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  AccountDeactivatedError,
  IdentityAuthenticationError, IdentityConflictError, IdentityInputError,
  IdentityRateLimitError, IdentitySessionNotFoundError, IdentityUnavailableError,
  MailDisabledError,
  MailProviderNotReadyError,
} from "../domain/errors.ts";
import { DEFAULT_AUTHOR_DISPLAY_NAME } from "../domain/profile.ts";
import { accessIssuerConfiguration, signAccessToken } from "../security/authentication.ts";
import { hashPassword, verifyPassword } from "../security/passwords.ts";
import { identityLink, isMailEnabled } from "./identity-mailer.ts";
import { resolveMailCapability } from "../infrastructure/mail/mail-provider-resolver.ts";
import {
  accountLifecycleEventKey,
  type AccountLifecycleAuditWrite,
  type AccountLifecycleReceiptWrite,
} from "./account-lifecycle.ts";
import type { IdentityMailOutboxIntent, IdentityMailRecipient, IdentityTokenPurpose } from "./identity-mail-contract.ts";
import { assertIdentityMailEncryptionConfiguration, sealIdentityMailLink } from "../security/identity-mail-link.ts";

const REFRESH_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
const WINDOW_SECONDS = 15 * 60;
/** Registration is throttled over a longer window than login: it creates rows. */
const REGISTER_WINDOW_SECONDS = 60 * 60;
/**
 * How many devices one account may look at in one answer.
 *
 * Bounded because the list is assembled inside a request and rendered as a
 * choice: an account with a hundred sessions is not a hundred decisions, and
 * the newest ones are the ones an owner can actually recognise.
 */
const SESSION_LIST_LIMIT = 50;
/** Reading and ending devices is cheap, but neither is free. */
const SESSION_REQUESTS_PER_WINDOW = 30;
/**
 * How long a recovery or verification token stays usable.
 *
 * A reset link is a credential that arrives by mail and sits in an inbox
 * nobody watches: thirty minutes is short enough that a forwarded or leaked
 * mailbox is not a standing key to the account. Verification is not a
 * credential — it only proves the address was reachable — so a day is enough
 * to survive an inbox that delivers slowly.
 */
const RESET_TOKEN_LIFETIME_SECONDS = 30 * 60;
const VERIFICATION_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;

/**
 * How many accounts one address may create in that window.
 *
 * Registration is the only unauthenticated write that creates rows, and behind
 * the Web proxy every browser shares an address, so the default is deliberately
 * tight. It is configurable because the right number belongs to whoever runs
 * the instance: readers behind one NAT legitimately share an address, and a
 * browser suite that registers one account per journey must not run at one
 * hundred per cent of a budget it cannot see — which is exactly what happened
 * when a journey needed two accounts in it. Only the operator can widen the
 * limit, and a value that does not parse, or that would switch the throttle
 * off, falls back to the default rather than leaving registration open.
 */
const DEFAULT_REGISTER_IP_LIMIT = 20;

/**
 * Refuse a request whose whole purpose is to put mail in an inbox, while mail is
 * switched off.
 *
 * Before any rate limit is spent and before any token is issued: issuing a
 * reset token nobody can receive would be worse than refusing, because the
 * account would look recoverable. The observation is recorded as `skipped`, not
 * `failed` — nothing failed, the feature simply is not on — so an operator can
 * see that visitors are asking for something this instance cannot do.
 *
 * The refusal is a 409 `MAIL_DISABLED`: not an outage, and not something
 * retrying will fix.
 */
function requireMail(env: NodeJS.ProcessEnv, purpose: IdentityTokenPurpose, onMailDelivery: MailDeliveryObserver | null): void {
  if (isMailEnabled(env) === false) {
    onMailDelivery?.({ purpose, outcome: "skipped", durationMs: 0, code: "MAIL_DISABLED" });
    throw new MailDisabledError();
  }
  // The switch is on but the delivery service is not configured. Refusing here
  // is the honest answer: accepting the request would issue a token nobody can
  // redeem and tell the visitor "check your mailbox" about a letter that was
  // never going to be sent. The provider's own absence is a fact about the
  // deployment, not about the visitor's account, so the refusal carries a
  // different code from the switched-off one.
  const capability = resolveMailCapability(env);
  if (capability.ready) return;
  onMailDelivery?.({ purpose, outcome: "skipped", durationMs: 0, code: capability.reason ?? "MAIL_PROVIDER_NOT_READY" });
  throw new MailProviderNotReadyError();
}

/** Validate before looking up an address so an invalid key cannot enumerate accounts. */
function requireIdentityMailEncryption(env: NodeJS.ProcessEnv): void {
  try { assertIdentityMailEncryptionConfiguration(env); }
  catch { throw new IdentityUnavailableError(); }
}

/** One mail delivery, sent or skipped, as the observability layer sees it. */
type MailDeliverySample = { purpose: string; outcome: string; durationMs: number; code?: string; message?: string };
type MailDeliveryObserver = (sample: MailDeliverySample) => void;

function registerIpLimit(env: NodeJS.ProcessEnv): number {
  const raw = env.AUTH_REGISTER_IP_LIMIT;
  if (typeof raw !== "string" || raw.trim() === "") return DEFAULT_REGISTER_IP_LIMIT;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_REGISTER_IP_LIMIT;
}

type IdentitySession = {
  sessionId: string; userId: string; accessTokenId: string; refreshHash: string;
  expiresAt: string; accessExpiresAt: string;
};
type Rotation = { status: "invalid" | "reused" } | {
  status: "rotated"; userId: string; sessionId: string; accessExpiresAt: string; refreshExpiresAt: string;
};
/** The account state a caller verified before asking for a write. */
type IdentityAccountProof = { email: string; passwordHash: string };
/**
 * Whether an account may act (ADR 0070 §7).
 *
 * There was no reusable status column before, so the state is explicit and
 * lives on `auth_accounts`. `active` is the default, which is why an existing
 * account keeps working after the migration without a backfill.
 */
export type IdentityAccountStatus = "active" | "deactivated";

export type IdentityStore = {
  createIdentityAccount(input: { userId: string; email: string; passwordHash: string; session: IdentitySession; displayName?: string }): Promise<boolean>;
  /**
   * The account behind one address, and its status.
   *
   * The status is part of the answer because the login path needs it: a
   * deactivated account has the right credentials and still may not sign in,
   * and the caller has to be able to tell that apart from a wrong password.
   */
  findIdentityAccount(input: { email: string }): Promise<{ userId: string; passwordHash: string; status: IdentityAccountStatus } | null>;
  /**
   * Switch an account between active and deactivated, as one atomic operation
   * (ADR 0070 §7, ADR 0071 §3).
   *
   * Deactivating ends **every** session of the account in the same
   * transaction: a deactivated account that keeps a live session is not
   * deactivated. The operation reuses the same account → session lock order
   * the password replacement uses, so it cannot interleave with a session
   * that is being created right now.
   *
   * The lifecycle audit row and the deactivation receipt are written in that
   * same transaction. Three facts are one fact here: what the account's
   * status is, who changed it, and whether the person was told. A store that
   * could answer one of them without the others would leave a deactivation
   * nobody can explain.
   *
   * `updated` is false when there was no transition to make: the account does
   * not exist, its status is already the requested one, or the proof the
   * caller verified no longer holds. A move that changes nothing writes no
   * audit row and queues no receipt — one deactivation is one letter.
   */
  setIdentityAccountStatus(input: {
    userId: string;
    status: IdentityAccountStatus;
    /** The moment of deactivation, as an ISO timestamp. `null` when reactivating. */
    deactivatedAt: string | null;
    /**
     * The credential the caller verified outside the transaction. The write
     * lands only while the account still holds it, under the account lock.
     */
    proof?: IdentityAccountProof | null;
    /** The session to create in the same transaction, when restoring. */
    session?: IdentitySession | null;
    /** The lifecycle audit row written with the move. */
    audit: AccountLifecycleAuditWrite;
    /** The receipt queued with the move; `null` when no receipt is due. */
    receipt?: AccountLifecycleReceiptWrite | null;
  }): Promise<{ updated: boolean; revokedSessions: number; auditId: string | null }>;
  /** Create a session only while the account still has the credentials just verified. */
  createIdentitySession(session: IdentitySession, proof: { email: string; passwordHash: string }): Promise<boolean>;
  /** Quota metadata only; rotation must still recheck/revoke atomically. Includes consumed hashes of live families. */
  findIdentityRefreshSession(input: { refreshHash: string }): Promise<{ sessionId: string } | null>;
  rotateIdentityRefresh(input: { refreshHash: string; nextRefreshHash: string; accessTokenId: string; issuedAt: string; accessExpiresAt: string }): Promise<Rotation>;
  revokeIdentityRefresh(input: { refreshHash: string }): Promise<unknown>;
  consumeRateLimit(input: { key: string; limit: number; windowSeconds: number }): Promise<{ allowed: boolean; resetAt: string }>;
  issueIdentityToken(input: {
    userId: string; purpose: IdentityTokenPurpose; email: string; tokenHash: string; expiresAt: string;
    mailDelivery?: IdentityMailOutboxIntent | null;
  }): Promise<unknown>;
  findIdentityMailDelivery(input: { tokenHash: string; purpose: IdentityTokenPurpose }): Promise<IdentityMailRecipient | null>;
  consumeIdentityToken(input: { tokenHash: string; purpose: IdentityTokenPurpose }): Promise<{ userId: string; email: string } | null>;
  /**
   * Replace a password and end the sessions that did not ask for it, as one
   * atomic operation.
   *
   * `exceptSessionId` names the session making the change — the one that proved
   * it knew the old password. `null` (a reset) spares nothing.
   *
   * Two separate calls could not express this: the second one failing left a
   * new password behind with the old sessions still live, which is exactly the
   * state a password change exists to end. `revokedSessions` is how many were
   * signed out, so the response can say so.
   */
  replaceIdentityPassword(input: {
    userId: string; passwordHash: string; exceptSessionId?: string | null;
    /** For recovery, require the consumed proof still to belong to this address. */
    consumedTokenHash?: string;
    /**
     * For a signed-in change, the account state the caller verified: the
     * address it checked and the password hash it compared. The write happens
     * only while the account still has both, under the same lock that a reset
     * takes — otherwise a change that began before a reset would land after it
     * and put the password back under the control of whoever held the old one.
     */
    proof?: IdentityAccountProof;
  }): Promise<{ updated: boolean; revokedSessions: number }>;
  /**
   * Move an account to another address, and drop its proof of the old one.
   *
   * `false` means the address belongs to somebody else — the unique index is
   * the arbiter, so two callers racing for one address cannot both win. The
   * address is normalised and the account is known to exist before this is
   * called, so `false` has only that one meaning... unless `proof` is given:
   * then `false` also means the proof no longer matches the account, and the
   * caller has to tell those apart by re-reading the account.
   */
  setIdentityEmail(input: { userId: string; email: string; proof?: IdentityAccountProof }): Promise<boolean>;
  /** The credential of one account, and nothing else about it. */
  findIdentityCredentials(input: { userId: string }): Promise<{ userId: string; passwordHash: string } | null>;
  /** Live sessions of one account, newest first, bounded by `limit`. */
  listIdentitySessions(input: { userId: string; limit: number }): Promise<Array<{
    sessionId: string; createdAt: string; lastUsedAt: string | null; expiresAt: string;
  }>>;
  /** End one session of one account. `false` when it is not one of its live ones. */
  revokeIdentitySession(input: { userId: string; sessionId: string }): Promise<boolean>;
  /** End every live session of one account except `exceptSessionId`; returns how many. */
  revokeIdentitySessions(input: { userId: string; exceptSessionId?: string | null }): Promise<number>;
  markIdentityEmailVerified(input: { userId: string; verifiedAt: string; consumedTokenHash?: string }): Promise<boolean>;
  findIdentityAccountByUserId(input: { userId: string }): Promise<{ userId: string; email: string; emailVerifiedAt: string | null; status: IdentityAccountStatus } | null>;
  pruneExpiredIdentityState(): Promise<unknown>;
};

function configuration(env: NodeJS.ProcessEnv): ReturnType<typeof accessIssuerConfiguration> {
  try { return accessIssuerConfiguration(env); }
  catch { throw new IdentityUnavailableError(); }
}
function requireOnly(body: Record<string, unknown>, fields: readonly string[]): void {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !fields.includes(key))) {
    throw new IdentityInputError();
  }
}
function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") throw new IdentityInputError();
  const email = value.trim().toLowerCase();
  if (email.length > 254) throw new IdentityInputError();
  const parts = email.split("@");
  if (parts.length !== 2) throw new IdentityInputError();
  const [local, domain] = parts;
  const labels = domain.split(".");
  if (local.length < 1 || local.length > 64 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
      local.startsWith(".") || local.endsWith(".") || local.includes("..") || labels.length < 2 ||
      labels.some((label) => label.length < 1 || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
    throw new IdentityInputError();
  }
  return email;
}
function passwordInput(value: unknown, registration: boolean): string {
  if (typeof value !== "string") throw new IdentityInputError();
  const length = Array.from(value).length;
  if (length < (registration ? 12 : 1) || length > 128 || Buffer.byteLength(value, "utf8") > 512) throw new IdentityInputError();
  return value;
}
function tokenInput(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new IdentityInputError();
  const decoded = Buffer.from(value, "base64url");
  if (decoded.length !== 32 || decoded.toString("base64url") !== value) throw new IdentityInputError();
  return value;
}
function refreshHash(token: string): string { return createHash("sha256").update(token, "utf8").digest("hex"); }
/** Same shape as a refresh credential, so `tokenInput` accepts it unchanged. */
function randomToken(): string { return randomBytes(32).toString("base64url"); }
function tokenHash(token: string): string { return createHash("sha256").update(token, "utf8").digest("hex"); }
function randomRefresh(): string { return randomBytes(32).toString("base64url"); }
function rateKey(secret: string, scope: string, subject: string): string {
  // Domain-separate throttle identifiers from JWT signatures even though both
  // are rooted in the server-only authentication secret.
  const key = createHmac("sha256", secret).update("bot-thk:identity-rate-limit:v1").digest();
  return createHmac("sha256", key).update(JSON.stringify([scope, subject])).digest("hex");
}
function timestamp(seconds: number): string { return new Date(seconds * 1000).toISOString(); }

/** Transport-independent registration, login, rotation and logout use cases. */
export function createIdentityService({ store, env, onMailDelivery = null }: {
  store: IdentityStore;
  env: NodeJS.ProcessEnv;
  onMailDelivery?: MailDeliveryObserver | null;
}) {
  async function consume(scope: string, subject: string, limit: number, windowSeconds: number, secret: string): Promise<void> {
    // Expired state is swept by the explicit maintenance runner, never by an identity request.
    const result = await store.consumeRateLimit({ key: rateKey(secret, scope, subject), limit, windowSeconds });
    if (!result.allowed) {
      const wait = Math.ceil((new Date(result.resetAt).getTime() - Date.now()) / 1000);
      throw new IdentityRateLimitError(Number.isFinite(wait) ? Math.max(1, wait) : windowSeconds);
    }
  }
  async function limitPasswordRequest(action: "register" | "login", email: string, ip: string, secret: string): Promise<void> {
    const window = action === "register" ? REGISTER_WINDOW_SECONDS : WINDOW_SECONDS;
    await consume(`${action}:ip`, ip, action === "register" ? registerIpLimit(env) : 60, window, secret);
    await consume(`${action}:email`, email, 5, window, secret);
  }
  async function limitTokenRequest(action: "refresh" | "logout", ip: string, secret: string): Promise<void> {
    await consume(`${action}:ip`, ip, 120, WINDOW_SECONDS, secret);
  }
  function prepareSession(userId: string, config: ReturnType<typeof accessIssuerConfiguration>): { refreshToken: string; issuedAt: number; session: IdentitySession } {
    const issuedAt = Math.floor(Date.now() / 1000);
    const refreshToken = randomRefresh();
    return {
      refreshToken,
      issuedAt,
      session: {
        sessionId: randomUUID(), userId, accessTokenId: randomUUID(), refreshHash: refreshHash(refreshToken),
        expiresAt: timestamp(issuedAt + REFRESH_LIFETIME_SECONDS),
        accessExpiresAt: timestamp(issuedAt + config.ttlSeconds),
      },
    };
  }
  function tokens({ userId, sessionId, accessTokenId, issuedAt, accessExpiresAt, refreshExpiresAt, refreshToken }: {
    userId: string; sessionId: string; accessTokenId: string; issuedAt: number; accessExpiresAt: string; refreshExpiresAt: string; refreshToken: string;
  }) {
    const expiresAt = Math.floor(new Date(accessExpiresAt).getTime() / 1000);
    return {
      accessToken: signAccessToken({ subject: userId, tokenId: accessTokenId, sessionId, issuedAt, expiresAt, env }),
      tokenType: "Bearer",
      accessExpiresAt: timestamp(expiresAt),
      refreshToken,
      refreshExpiresAt: new Date(refreshExpiresAt).toISOString(),
    };
  }
  return Object.freeze({
    async register(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["email", "password"]);
      const email = normalizeEmail(body.email);
      const password = passwordInput(body.password, true);
      const config = configuration(env);
      await limitPasswordRequest("register", email, ip, config.secret);
      const passwordHash = await hashPassword(password);
      const userId = randomUUID();
      const prepared = prepareSession(userId, config);
      const response = tokens({ userId, sessionId: prepared.session.sessionId, accessTokenId: prepared.session.accessTokenId, issuedAt: prepared.issuedAt,
        accessExpiresAt: prepared.session.accessExpiresAt, refreshExpiresAt: prepared.session.expiresAt, refreshToken: prepared.refreshToken });
      const created = await store.createIdentityAccount({ userId, email, passwordHash, session: prepared.session, displayName: DEFAULT_AUTHOR_DISPLAY_NAME });
      if (!created) throw new IdentityConflictError();
      return response;
    },
    async login(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["email", "password"]);
      const email = normalizeEmail(body.email);
      const password = passwordInput(body.password, false);
      const config = configuration(env);
      await limitPasswordRequest("login", email, ip, config.secret);
      const account = await store.findIdentityAccount({ email });
      const valid = await verifyPassword(password, account?.passwordHash ?? null);
      if (!account || !valid) throw new IdentityAuthenticationError();
      // The credentials were right and the account is switched off. Those are
      // different facts and a client has to be able to tell them apart, so
      // this is its own answer and not the generic "credentials are invalid".
      if (account.status === "deactivated") throw new AccountDeactivatedError();
      const prepared = prepareSession(account.userId, config);
      const response = tokens({ userId: account.userId, sessionId: prepared.session.sessionId, accessTokenId: prepared.session.accessTokenId, issuedAt: prepared.issuedAt,
        accessExpiresAt: prepared.session.accessExpiresAt, refreshExpiresAt: prepared.session.expiresAt, refreshToken: prepared.refreshToken });
      const created = await store.createIdentitySession(prepared.session, { email, passwordHash: account.passwordHash });
      if (created !== true) throw new IdentityAuthenticationError();
      return response;
    },
    async refresh(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["refreshToken"]);
      const token = tokenInput(body.refreshToken);
      const config = configuration(env);
      const currentHash = refreshHash(token);
      const session = await store.findIdentityRefreshSession({ refreshHash: currentHash });
      if (session) await consume("refresh:session", session.sessionId, 120, WINDOW_SECONDS, config.secret);
      else await limitTokenRequest("refresh", ip, config.secret);
      const issuedAt = Math.floor(Date.now() / 1000);
      const nextRefresh = randomRefresh();
      const accessTokenId = randomUUID();
      const result = await store.rotateIdentityRefresh({ refreshHash: currentHash, nextRefreshHash: refreshHash(nextRefresh),
        accessTokenId, issuedAt: timestamp(issuedAt), accessExpiresAt: timestamp(issuedAt + config.ttlSeconds) });
      if (result.status !== "rotated") throw new IdentityAuthenticationError();
      return tokens({ userId: result.userId, sessionId: result.sessionId, accessTokenId, issuedAt, accessExpiresAt: result.accessExpiresAt,
        refreshExpiresAt: result.refreshExpiresAt, refreshToken: nextRefresh });
    },
    async logout(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["refreshToken"]);
      const token = tokenInput(body.refreshToken);
      const config = configuration(env);
      await limitTokenRequest("logout", ip, config.secret);
      await store.revokeIdentityRefresh({ refreshHash: refreshHash(token) });
      return { ok: true };
    },
    /**
     * Ask for a recovery link.
     *
     * The answer is identical whether or not the address exists. Registration
     * already answers a duplicate address with a conflict and therefore leaks
     * which addresses have accounts; this endpoint is the one an attacker would
     * actually automate, so it does not repeat the mistake. The work is only
     * done when there is an account to do it for.
     */
    async requestPasswordReset(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["email"]);
      const email = normalizeEmail(body.email);
      const config = configuration(env);
      requireMail(env, "password_reset", onMailDelivery);
      requireIdentityMailEncryption(env);
      await consume("password-reset:ip", ip, 20, REGISTER_WINDOW_SECONDS, config.secret);
      await consume("password-reset:email", email, 5, REGISTER_WINDOW_SECONDS, config.secret);
      const account = await store.findIdentityAccount({ email });
      if (account) {
        const token = randomToken();
        const digest = tokenHash(token);
        const encryptedLink = sealIdentityMailLink({
          link: identityLink({ env, purpose: "password_reset", token }),
          purpose: "password_reset", tokenHash: digest, env,
        });
        await store.issueIdentityToken({
          userId: account.userId, purpose: "password_reset", email, tokenHash: digest,
          expiresAt: timestamp(Math.floor(Date.now() / 1000) + RESET_TOKEN_LIFETIME_SECONDS),
          mailDelivery: { outboxId: randomUUID(), encryptedLink },
        });
      }
      return { ok: true };
    },
    async resetPassword(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["token", "password"]);
      const token = tokenInput(body.token);
      // A recovered account is being handed a new credential, so hold it to the
      // same length rules as registration rather than the laxer login check.
      const password = passwordInput(body.password, true);
      const config = configuration(env);
      await consume("reset-password:ip", ip, 20, WINDOW_SECONDS, config.secret);
      await consume("reset-password:token", tokenHash(token), 5, WINDOW_SECONDS, config.secret);
      const consumedTokenHash = tokenHash(token);
      const consumed = await store.consumeIdentityToken({ tokenHash: consumedTokenHash, purpose: "password_reset" });
      if (!consumed) throw new IdentityAuthenticationError();
      const passwordHash = await hashPassword(password);
      // Recheck the consumed proof inside the password/revocation transaction:
      // an address change or a newer link may invalidate it while hashing.
      const replacement = await store.replaceIdentityPassword({ userId: consumed.userId, passwordHash, exceptSessionId: null, consumedTokenHash });
      if (!replacement.updated) throw new IdentityAuthenticationError();
      return { ok: true };
    },
    /**
     * Change the password of an account that is already signed in.
     *
     * The old credential is required first, so a stolen session on its own
     * gains nothing: it cannot take the account over, and it cannot lock the
     * owner out by pointing the password somewhere they do not know. The new
     * password is held to the registration rules rather than the laxer login
     * check, because it is a new credential — exactly as after a reset.
     *
     * Every *other* session of the account is signed out and this one is kept:
     * the device that just proved it knew the old password stays signed in, so
     * changing a password does not throw the visitor out of the page they are
     * using. A reset has no device that proved anything, which is why it signs
     * out everything instead.
     *
     * `sessionId` is the session, not the access token: a token is minted afresh
     * on every refresh, so naming one would spare nothing and sign the visitor
     * out with their own request. `null` means the session could not be
     * established (a token issued before tokens carried one) — nothing is
     * spared, which is the safe direction and is bounded by the access token's
     * own lifetime.
     */
    async changePassword({ userId, sessionId, body, ip }: {
      userId: string; sessionId: string | null; body: Record<string, unknown>; ip: string;
    }) {
      requireOnly(body, ["currentPassword", "newPassword"]);
      const current = passwordInput(body.currentPassword, false);
      const next = passwordInput(body.newPassword, true);
      const config = configuration(env);
      await consume("change-password:user", userId, 5, WINDOW_SECONDS, config.secret);
      await consume("change-password:ip", ip, 20, WINDOW_SECONDS, config.secret);
      const account = await store.findIdentityCredentials({ userId });
      // A missing account costs the same KDF work as a wrong password, so the
      // response time does not say which one it was.
      const valid = await verifyPassword(current, account?.passwordHash ?? null);
      if (!account || !valid) throw new IdentityAuthenticationError();
      const verifiedEmail = (await store.findIdentityAccountByUserId({ userId }))?.email;
      if (!verifiedEmail) throw new IdentityAuthenticationError();
      const passwordHash = await hashPassword(next);
      // One call, one transaction: the new credential and the end of the other
      // sessions have to be observable together or not at all. The proof is the
      // state verified above, re-checked under the write lock: a reset that
      // committed while this password crossed the KDF must not be overwritten
      // by a change that started before it.
      const replaced = await store.replaceIdentityPassword({
        userId, passwordHash, exceptSessionId: sessionId, proof: { email: verifiedEmail, passwordHash: account.passwordHash },
      });
      if (!replaced.updated) throw new IdentityAuthenticationError();
      return { ok: true, revokedSessions: replaced.revokedSessions };
    },
    /**
     * The devices this account is signed in on.
     *
     * The answer names no device, no address and no user agent, because the
     * store holds none of them: a session is an id, a birthday, a last refresh
     * and an expiry. That is a deliberate limit rather than an unfinished
     * feature — fingerprinting every visitor's browser to label a list is a
     * worse bargain than asking them to recognise one timestamp.
     *
     * One row is marked `current`: the session that asked. It is the device the
     * owner is holding, and it is the one "end every other device" spares.
     */
    async listSessions({ userId, sessionId, ip }: {
      userId: string; sessionId: string | null; ip: string;
    }) {
      const config = configuration(env);
      await consume("sessions:user", userId, SESSION_REQUESTS_PER_WINDOW, WINDOW_SECONDS, config.secret);
      await consume("sessions:ip", ip, 120, WINDOW_SECONDS, config.secret);
      const sessions = await store.listIdentitySessions({ userId, limit: SESSION_LIST_LIMIT });
      return {
        sessions: sessions.map((session) => ({
          sessionId: session.sessionId,
          createdAt: session.createdAt,
          lastUsedAt: session.lastUsedAt,
          expiresAt: session.expiresAt,
          current: sessionId !== null && session.sessionId === sessionId,
        })),
      };
    },
    /**
     * End one device.
     *
     * Ending the device you are holding is allowed — it is the same thing the
     * logout endpoint does, and a visitor who taps "end" on the row marked
     * "this device" should not be told no. What is not allowed is ending a
     * session that is not this account's: an id belonging to somebody else is
     * simply not found, so the endpoint cannot be used to probe for one.
     */
    async endSession({ userId, sessionId, ip }: {
      userId: string; sessionId: string; ip: string;
    }) {
      const config = configuration(env);
      await consume("sessions:user", userId, SESSION_REQUESTS_PER_WINDOW, WINDOW_SECONDS, config.secret);
      await consume("sessions:ip", ip, 120, WINDOW_SECONDS, config.secret);
      if (!sessionId || sessionId.trim() !== sessionId) throw new IdentitySessionNotFoundError();
      const ended = await store.revokeIdentitySession({ userId, sessionId });
      if (!ended) throw new IdentitySessionNotFoundError();
      return { ok: true };
    },
    /**
     * End every other device: the "I left my phone on the train" answer that
     * does not require changing the password.
     *
     * The session that asks is spared, for the same reason a password change
     * spares it — it is the device that just proved who it is. A token that
     * cannot name its session spares nothing: the safe direction, and bounded
     * by the token's own lifetime.
     */
    async endOtherSessions({ userId, sessionId, ip }: {
      userId: string; sessionId: string | null; ip: string;
    }) {
      const config = configuration(env);
      await consume("sessions:user", userId, SESSION_REQUESTS_PER_WINDOW, WINDOW_SECONDS, config.secret);
      await consume("sessions:ip", ip, 120, WINDOW_SECONDS, config.secret);
      const revokedSessions = await store.revokeIdentitySessions({ userId, exceptSessionId: sessionId });
      return { ok: true, revokedSessions };
    },
    /**
     * Move the signed-in account to another address.
     *
     * The current password is required for the same reason it is required to
     * change the password, and the reason is sharper here: whoever controls an
     * account's address controls its recovery, so a stolen session that could
     * move the address could then take the account over through the mailbox.
     *
     * The address is marked unverified, because the proof on file is proof of
     * the *old* one. Verification itself gates nothing (an unverified account
     * still signs in and publishes), and no mail is sent: on an instance where
     * mail is switched off, forcing a round trip through an inbox nobody can
     * reach would make changing an address impossible rather than merely slow.
     *
     * No session is revoked. Changing an address is not replacing a credential:
     * the devices already signed in are still the owner's devices, and signing
     * them out would only punish the person who just proved who they are.
     */
    async changeEmail({ userId, body, ip }: { userId: string; body: Record<string, unknown>; ip: string }) {
      requireOnly(body, ["password", "email"]);
      const password = passwordInput(body.password, false);
      const email = normalizeEmail(body.email);
      const config = configuration(env);
      await consume("change-email:user", userId, 5, REGISTER_WINDOW_SECONDS, config.secret);
      await consume("change-email:ip", ip, 20, REGISTER_WINDOW_SECONDS, config.secret);
      const credentials = await store.findIdentityCredentials({ userId });
      const valid = await verifyPassword(password, credentials?.passwordHash ?? null);
      if (!credentials || !valid) throw new IdentityAuthenticationError();
      const account = await store.findIdentityAccountByUserId({ userId });
      if (!account) throw new IdentityAuthenticationError();
      // Asking for the address the account already has is not a change, and
      // must not cost it a proof it has already earned.
      if (account.email === email) {
        return { ok: true, email: account.email, emailVerifiedAt: account.emailVerifiedAt };
      }
      const proof = { email: account.email, passwordHash: credentials.passwordHash };
      const changed = await store.setIdentityEmail({ userId, email, proof });
      if (!changed) {
        // Two reasons to say no: the address is taken, or the password this
        // request verified is no longer the account's. Tell them apart by
        // re-reading, so a reset that landed meanwhile answers "sign in again"
        // rather than pretending somebody else owns the address.
        const current = await store.findIdentityAccountByUserId({ userId });
        const currentCredentials = await store.findIdentityCredentials({ userId });
        if (!current || !currentCredentials || current.email !== proof.email || currentCredentials.passwordHash !== proof.passwordHash) {
          throw new IdentityAuthenticationError();
        }
        throw new IdentityConflictError();
      }
      return { ok: true, email, emailVerifiedAt: null };
    },
    /**
     * Send (or re-send) the verification link for the signed-in user's address.
     *
     * Authenticated, because the address it proves belongs to the caller is the
     * one already on the account — letting an unauthenticated caller ask would
     * turn this into a mail-bomb aimed at any address in the database.
     */
    async requestEmailVerification(userId: string, ip: string) {
      const config = configuration(env);
      requireMail(env, "email_verification", onMailDelivery);
      requireIdentityMailEncryption(env);
      await consume("email-verification:user", userId, 5, REGISTER_WINDOW_SECONDS, config.secret);
      await consume("email-verification:ip", ip, 20, REGISTER_WINDOW_SECONDS, config.secret);
      const account = await store.findIdentityAccountByUserId({ userId });
      if (!account) throw new IdentityAuthenticationError();
      if (account.emailVerifiedAt) return { ok: true, alreadyVerified: true };
      const token = randomToken();
      const digest = tokenHash(token);
      const encryptedLink = sealIdentityMailLink({
        link: identityLink({ env, purpose: "email_verification", token }),
        purpose: "email_verification", tokenHash: digest, env,
      });
      await store.issueIdentityToken({
        userId, purpose: "email_verification", email: account.email, tokenHash: digest,
        expiresAt: timestamp(Math.floor(Date.now() / 1000) + VERIFICATION_TOKEN_LIFETIME_SECONDS),
        mailDelivery: { outboxId: randomUUID(), encryptedLink },
      });
      return { ok: true, alreadyVerified: false };
    },
    async verifyEmail(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["token"]);
      const token = tokenInput(body.token);
      const config = configuration(env);
      await consume("verify-email:ip", ip, 30, WINDOW_SECONDS, config.secret);
      const consumedTokenHash = tokenHash(token);
      const consumed = await store.consumeIdentityToken({ tokenHash: consumedTokenHash, purpose: "email_verification" });
      if (!consumed) throw new IdentityAuthenticationError();
      const verified = await store.markIdentityEmailVerified({ userId: consumed.userId,
        verifiedAt: timestamp(Math.floor(Date.now() / 1000)), consumedTokenHash });
      if (!verified) throw new IdentityAuthenticationError();
      return { ok: true };
    },
    /**
     * What the account holder is allowed to know about their own account.
     *
     * Deliberately not gated on verification: proving an address must not be a
     * precondition for reading your own state, or the screen that explains why
     * you should verify would be behind the thing it explains.
     */
    async describeAccount(userId: string) {
      const account = await store.findIdentityAccountByUserId({ userId });
      if (!account) return { id: userId, email: null, emailVerifiedAt: null, status: "active" as IdentityAccountStatus };
      // Only two states exist, and anything else reads as `active` rather than
      // travelling to a client as `undefined` (ADR 0070 §7).
      const status: IdentityAccountStatus = account.status === "deactivated" ? "deactivated" : "active";
      return { id: account.userId, email: account.email, emailVerifiedAt: account.emailVerifiedAt, status };
    },
    /**
     * Switch the signed-in account off (ADR 0070 §7, ADR 0071 §3).
     *
     * The status change, the end of every session, the lifecycle audit row and
     * the deactivation receipt are one operation: an account that is
     * deactivated but still holds a live session is not deactivated, and the
     * two facts must never be observed apart. The messages and conversations
     * of the account stay where they are — the other side of a conversation
     * keeps its history, and so does this database.
     *
     * The receipt is queued only when mail is switched on. An instance that
     * has mail off says so in the audit row instead of leaving a durable event
     * that nobody will ever deliver — and the deactivation itself is never
     * refused because a mailbox is unreachable.
     */
    async deactivate({ userId, ip }: { userId: string; ip: string }) {
      const config = configuration(env);
      await consume("deactivate:user", userId, 5, REGISTER_WINDOW_SECONDS, config.secret);
      await consume("deactivate:ip", ip, 20, WINDOW_SECONDS, config.secret);
      const occurredAt = new Date().toISOString();
      const auditId = randomUUID();
      const receipt: AccountLifecycleReceiptWrite | null = isMailEnabled(env)
        ? {
          outboxId: randomUUID(),
          eventKey: accountLifecycleEventKey(auditId),
          payload: { purpose: "account_deactivated", auditId, subjectId: userId, occurredAt },
        }
        : null;
      const result = await store.setIdentityAccountStatus({
        userId, status: "deactivated", deactivatedAt: occurredAt,
        audit: { id: auditId, actorId: userId, action: "deactivated", occurredAt },
        receipt,
      });
      if (!result.updated) throw new IdentityAuthenticationError();
      return { ok: true, revokedSessions: result.revokedSessions, receiptQueued: receipt !== null };
    },
    /**
     * Switch a deactivated account back on (ADR 0070 §7, ADR 0071 §3).
     *
     * The password is required again, because deactivation ended every
     * session: without that proof, whoever happened to hold a session at the
     * moment of deactivation could keep the account alive forever — and a
     * deactivated account is exactly the one an attacker wants to keep.
     *
     * The status change, the new session and the lifecycle audit row are one
     * transaction. There is no window in which the account is active but has
     * no session, and no window in which the account was restored without a
     * record saying so. Two restores racing each other produce one restored
     * account, one session and one audit row.
     */
    async reactivate(body: Record<string, unknown>, ip: string) {
      requireOnly(body, ["email", "password"]);
      const email = normalizeEmail(body.email);
      const password = passwordInput(body.password, false);
      const config = configuration(env);
      await limitPasswordRequest("login", email, ip, config.secret);
      const account = await store.findIdentityAccount({ email });
      const valid = await verifyPassword(password, account?.passwordHash ?? null);
      if (!account || !valid) throw new IdentityAuthenticationError();
      if (account.status !== "deactivated") throw new IdentityConflictError();
      const prepared = prepareSession(account.userId, config);
      const response = tokens({ userId: account.userId, sessionId: prepared.session.sessionId, accessTokenId: prepared.session.accessTokenId,
        issuedAt: prepared.issuedAt, accessExpiresAt: prepared.session.accessExpiresAt, refreshExpiresAt: prepared.session.expiresAt, refreshToken: prepared.refreshToken });
      const occurredAt = new Date().toISOString();
      const restored = await store.setIdentityAccountStatus({
        userId: account.userId, status: "active", deactivatedAt: null,
        proof: { email, passwordHash: account.passwordHash },
        session: prepared.session,
        audit: { id: randomUUID(), actorId: account.userId, action: "reactivated", occurredAt },
        receipt: null,
      });
      if (!restored.updated) throw new IdentityAuthenticationError();
      return response;
    },
  });
}
