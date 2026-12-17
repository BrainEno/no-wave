import assert from "node:assert/strict";
import test from "node:test";
import { createIdentityService } from "./identity.ts";
import { hashPassword } from "../security/passwords.ts";
import {
  IdentityAuthenticationError, IdentityConflictError, IdentityInputError,
} from "../domain/errors.ts";

/**
 * ADR 0070 §7: bringing a deactivated account back.
 *
 * Deactivation ends every session of the account, so the reader has nothing
 * left to sign in with. Restoring therefore asks for the password again —
 * the only proof left — and answers with a fresh session, so from the
 * reader's side it is a sign-in that happens to work.
 *
 * The cases that matter are the ones where the answer must *not* be a session:
 * a wrong password, an account that was never deactivated, and a body that
 * carries something other than the address and the password.
 */

const ENV = {
  AUTH_JWT_SECRET: "fixture-secret-not-a-real-key-32-bytes",
  AUTH_JWT_ISSUER: "test",
  AUTH_JWT_AUDIENCE: "test",
} as const;

const PASSWORD = "fixture-password-for-restore";

type AccountStatus = "active" | "deactivated";

/**
 * A store that knows one account, and records what it was asked to do.
 *
 * The status is held here rather than in the database because these tests are
 * about the *use case*: which answers it gives, and in what order.
 */
async function storeWith(status: AccountStatus) {
  const calls: { status?: AccountStatus; deactivatedAt?: string | null; sessionProof?: unknown } = {};
  const passwordHash = await hashPassword(PASSWORD);
  const store = {
    async consumeRateLimit() { return { allowed: true, resetAt: new Date(Date.now() + 60_000).toISOString() }; },
    async findIdentityAccount({ email }: { email: string }) {
      if (email !== "restore@example.test") return null;
      return { userId: "restore-user", passwordHash, status };
    },
    async setIdentityAccountStatus(input: { status: AccountStatus; deactivatedAt: string | null }) {
      calls.status = input.status;
      calls.deactivatedAt = input.deactivatedAt;
      return { updated: true, revokedSessions: 2 };
    },
    async createIdentitySession(_session: unknown, proof: { email: string; passwordHash: string }) {
      calls.sessionProof = proof;
      return true;
    },
  };
  return { store, calls, passwordHash };
}

test("a deactivated account is restored with its password and gets a session", async () => {
  const { store, calls, passwordHash } = await storeWith("deactivated");
  const service = createIdentityService({ env: ENV, store });
  const result = await service.reactivate({ email: "restore@example.test", password: PASSWORD }, "192.0.2.10");

  assert.equal(calls.status, "active", "the account is switched back on");
  assert.equal(calls.deactivatedAt, null, "the moment of deactivation is cleared");
  assert.ok(result.accessToken, "a restored account is signed straight in");
  assert.ok(result.refreshToken, "and it gets a refresh token to stay signed in");
  assert.deepEqual(
    calls.sessionProof,
    { email: "restore@example.test", passwordHash },
    "the session is created against the verified credentials",
  );
});

test("restoring refuses a wrong password", async () => {
  const { store, calls } = await storeWith("deactivated");
  const service = createIdentityService({ env: ENV, store });
  await assert.rejects(
    service.reactivate({ email: "restore@example.test", password: "not-the-password" }, "192.0.2.10"),
    IdentityAuthenticationError,
  );
  assert.equal(calls.status, undefined, "a failed proof does not switch the account back on");
});

test("restoring an account that was never deactivated is a conflict", async () => {
  const { store, calls } = await storeWith("active");
  const service = createIdentityService({ env: ENV, store });
  await assert.rejects(
    service.reactivate({ email: "restore@example.test", password: PASSWORD }, "192.0.2.10"),
    IdentityConflictError,
  );
  assert.equal(calls.status, undefined, "an active account is left alone");
});

test("restoring refuses a body that carries anything else", async () => {
  const { store } = await storeWith("deactivated");
  const service = createIdentityService({ env: ENV, store });
  await assert.rejects(
    service.reactivate({ email: "restore@example.test", password: PASSWORD, userId: "restore-user" }, "192.0.2.10"),
    IdentityInputError,
  );
  await assert.rejects(
    service.reactivate({ email: "restore@example.test" }, "192.0.2.10"),
    IdentityInputError,
    "the password is not optional",
  );
});

test("restoring an address nobody holds is an authentication failure", async () => {
  const { store, calls } = await storeWith("deactivated");
  const service = createIdentityService({ env: ENV, store });
  await assert.rejects(
    service.reactivate({ email: "nobody@example.test", password: PASSWORD }, "192.0.2.10"),
    IdentityAuthenticationError,
  );
  assert.equal(calls.status, undefined, "an unknown account is not created by a restore");
});
