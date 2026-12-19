/**
 * The administrator read of the account lifecycle audit (ADR 0071 §5).
 *
 * The persistence contract (`account-lifecycle-contract.test.ts`) proves the
 * stores behave; this file proves the **transport** does what the decision
 * says, which is a different question with a different failure mode:
 *
 * - only an administrator may read the audit, and the refusal is a 401 for
 *   nobody and a 403 for somebody who is not on the allowlist;
 * - the answer is `no-store`: it is an operational view, and a cached copy of
 *   it is a copy somebody else may read;
 * - the answer carries no address — the rows are a record of what happened,
 *   not a directory of who exists;
 * - the page is bounded, and the filter is an account id rather than a search
 *   term.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { authEnv, signedToken, withServer } from "./test-support/rest-server-harness.ts";
import type { StoredAccountLifecycleAuditEntry } from "./application/account-lifecycle.ts";

const OPERATOR = "operator-1";
const READER = "reader-1";
const lifecycleEnv = { ...authEnv, ADMIN_USER_IDS: OPERATOR };

function auditEntry(overrides: Partial<StoredAccountLifecycleAuditEntry> = {}): StoredAccountLifecycleAuditEntry {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    subjectId: "subject-1",
    actorId: "subject-1",
    action: "deactivated",
    occurredAt: "2026-01-03T00:00:00.000Z",
    receiptStatus: "sent",
    receiptOutboxId: "22222222-2222-4222-8222-222222222222",
    receiptSentAt: "2026-01-03T00:00:01.000Z",
    receiptAttempts: 1,
    ...overrides,
  };
}

test("only an administrator may read the lifecycle audit", async () => {
  const calls: Array<Record<string, unknown>> = [];
  await withServer(async (baseUrl) => {
    // Nobody at all is asked for a credential first.
    const anonymous = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle`);
    assert.equal(anonymous.status, 401);

    // A signed-in account that is not on the allowlist is refused.
    const asReader = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle`, {
      headers: { authorization: `Bearer ${signedToken(READER)}` },
    });
    assert.equal(asReader.status, 403);
    assert.equal(((await asReader.json()) as { error: { code: string } }).error.code, "FORBIDDEN");

    // An administrator may.
    const asOperator = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle`, {
      headers: { authorization: `Bearer ${signedToken(OPERATOR)}` },
    });
    assert.equal(asOperator.status, 200);
    const body = (await asOperator.json()) as { data: unknown[] };
    assert.equal(body.data.length, 1);
  }, {
    env: lifecycleEnv,
    store: {
      async listAccountLifecycleAudit(input: Record<string, unknown>) {
        calls.push(input);
        return [auditEntry()];
      },
    },
  });

  assert.equal(calls.length, 1, "a refused caller never reaches the store");
  assert.equal(calls[0]?.limit, 50, "the default page is bounded");
  assert.equal(calls[0]?.offset, 0);
  assert.equal(calls[0]?.subjectId, null);
});

test("the answer carries no address and is never cached", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle`, {
      headers: { authorization: `Bearer ${signedToken(OPERATOR)}` },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json() as { data: unknown[] };
    // The row names the account, not the mailbox: `auth_accounts` is where
    // "who is this person" is answered. The store is even handed a row that
    // carries an address, and the answer still does not have one.
    assert.equal(JSON.stringify(body).includes("@example.test"), false);
    assert.deepEqual(Object.keys((body.data[0] as Record<string, unknown>)).sort(), [
      "action", "actorId", "id", "occurredAt", "receipt", "subjectId",
    ]);
    assert.deepEqual(Object.keys((body.data[0] as { receipt: Record<string, unknown> }).receipt).sort(), [
      "attempts", "sentAt", "status",
    ]);
  }, {
    env: lifecycleEnv,
    store: {
      async listAccountLifecycleAudit() {
        return [{
          ...auditEntry({ subjectId: "subject-1" }),
          email: "owner@example.test",
        } as unknown as StoredAccountLifecycleAuditEntry];
      },
    },
  });
});

test("the page is bounded, and a malformed page is refused at the door", async () => {
  const calls: Array<Record<string, unknown>> = [];
  await withServer(async (baseUrl) => {
    const authorization = { authorization: `Bearer ${signedToken(OPERATOR)}` };
    for (const query of ["limit=0", "limit=101", "limit=-1", "limit=abc", "offset=-1", "offset=10001", "offset=1.5"]) {
      const refused = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle?${query}`, { headers: authorization });
      assert.equal(refused.status, 400, `${query} must be refused`);
    }
    // A filter is an account id, not a search term: an empty one and a padded
    // one are both typos, not filters.
    for (const query of ["subjectId=", "subjectId=%20", `subjectId=${"x".repeat(301)}`]) {
      const refused = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle?${query}`, { headers: authorization });
      assert.equal(refused.status, 400, `${query} must be refused`);
    }

    // The largest allowed page is allowed.
    const allowed = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle?limit=100&offset=10000`, { headers: authorization });
    assert.equal(allowed.status, 200);
  }, {
    env: lifecycleEnv,
    store: {
      async listAccountLifecycleAudit(input: Record<string, unknown>) {
        calls.push(input);
        return [];
      },
    },
  });

  assert.equal(calls.length, 1, "a refused page never reaches the store");
  assert.equal(calls[0]?.limit, 100);
  assert.equal(calls[0]?.offset, 10000);
});

test("the filter reaches the store as an account id", async () => {
  const calls: Array<Record<string, unknown>> = [];
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle?subjectId=subject-9`, {
      headers: { authorization: `Bearer ${signedToken(OPERATOR)}` },
    });
    assert.equal(response.status, 200);
  }, {
    env: lifecycleEnv,
    store: {
      async listAccountLifecycleAudit(input: Record<string, unknown>) {
        calls.push(input);
        return [auditEntry({ subjectId: "subject-9" })];
      },
    },
  });

  assert.equal(calls[0]?.subjectId, "subject-9");
});

test("an instance without administrators has no lifecycle surface to open", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/admin/account-lifecycle`, {
      headers: { authorization: `Bearer ${signedToken(OPERATOR)}` },
    });
    // The allowlist is empty, so nobody is an administrator — including the
    // id that was on it a moment ago on another instance.
    assert.equal(response.status, 403);
  }, {
    env: { ...authEnv },
    store: {
      async listAccountLifecycleAudit() {
        assert.fail("an empty allowlist must not reach the store");
        return [];
      },
    },
  });
});
