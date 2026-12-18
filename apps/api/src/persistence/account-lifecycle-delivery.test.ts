/**
 * The deactivation receipt, from the worker's side (ADR 0071 §2, §4).
 *
 * The receipt is the one piece of account mail that carries **no
 * credential**. That is the whole reason it has its own event type, its own
 * payload and its own branch in the dispatcher, and it is the reason these
 * assertions exist:
 *
 * - the payload is closed: four fields, and a payload with a fifth is refused
 *   rather than delivered;
 * - the event key and the aggregate have to agree with the payload, because a
 *   receipt that says one thing and travels as another is a wrong letter;
 * - the letter itself names no address and carries no bearer link — the link
 *   is the public sign-in page;
 * - the recipient is read **at delivery time**, not from the event;
 * - a redelivery of a receipt that was already delivered does not send a
 *   second letter, and it cannot downgrade a delivered receipt to failed.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createAccountLifecycleDelivery } from "./account-lifecycle-delivery.ts";
import {
  ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE,
  accountLifecycleEventKey,
  type AccountLifecycleReceiptObservation,
  type AccountLifecycleReceiptRecord,
} from "../application/account-lifecycle.ts";
import type { StoredOutboxEvent } from "../application/persistence-ports.ts";

const env = { MAIL_ENABLED: "true", AUTH_IDENTITY_BASE_URL: "https://example.test" };
const ADDRESS = "owner@example.test";

function receiptEvent(overrides: Partial<StoredOutboxEvent> = {}): StoredOutboxEvent {
  const auditId = randomUUID();
  const subjectId = randomUUID();
  const occurredAt = new Date().toISOString();
  return {
    id: randomUUID(),
    event_key: accountLifecycleEventKey(auditId),
    event_type: ACCOUNT_LIFECYCLE_MAIL_EVENT_TYPE,
    aggregate_id: subjectId,
    payload: { purpose: "account_deactivated", auditId, subjectId, occurredAt },
    attempts: 0,
    available_at: occurredAt,
    lease_token: randomUUID(),
    ...overrides,
  };
}

/** A store that answers like the real one, and remembers what it was told. */
function fakeStore(overrides: {
  account?: { userId: string; email: string } | null;
  receipt?: AccountLifecycleReceiptRecord | null;
} = {}) {
  const marked: Array<{ auditId: string; status: string; sentAt: string | null }> = [];
  const store = {
    marked,
    async findIdentityAccountByUserId({ userId }: { userId: string }) {
      const account = overrides.account === undefined ? { userId, email: ADDRESS } : overrides.account;
      return account && account.userId === userId ? account : null;
    },
    async findAccountLifecycleReceipt() {
      return overrides.receipt ?? null;
    },
    async markAccountLifecycleReceipt(input: { auditId: string; status: string; sentAt?: string | null }) {
      marked.push({ auditId: input.auditId, status: input.status, sentAt: input.sentAt ?? null });
      return true;
    },
  };
  return store;
}

test("the receipt names no address and carries no bearer link", async () => {
  const event = receiptEvent();
  const sent: Array<{ to: string; subject: string; text: string; link?: string; purpose: string }> = [];
  const deliver = createAccountLifecycleDelivery({
    env,
    store: fakeStore(),
    mailer: { async send(message) { sent.push(message as never); } },
  });
  await deliver(event);

  assert.equal(sent.length, 1);
  const message = sent[0];
  assert.equal(message?.to, ADDRESS);
  assert.equal(message?.purpose, "account_deactivated");
  // The body never names the address, and the link is the public sign-in
  // page: a receipt has no credential, so it has nothing to decrypt.
  assert.equal(message?.text.includes(ADDRESS), false);
  assert.equal(message?.link, "https://example.test/sign-in");
  assert.equal(JSON.stringify(message).includes("token"), false);
  assert.equal(JSON.stringify(message).includes("encryptedLink"), false);
});

test("the recipient is read at delivery time, not from the event", async () => {
  const event = receiptEvent();
  const sent: string[] = [];
  const deliver = createAccountLifecycleDelivery({
    env,
    // The address changed after the account was switched off; the mailbox that
    // owns the account *now* is the one that gets the letter.
    store: fakeStore({ account: { userId: event.aggregate_id, email: "moved@example.test" } }),
    mailer: { async send(message) { sent.push(message.to); } },
  });
  await deliver(event);
  assert.deepEqual(sent, ["moved@example.test"]);
  assert.equal(JSON.stringify(event.payload).includes("moved@example.test"), false);
});

test("a payload with a fifth field is refused, not delivered", async () => {
  const event = receiptEvent();
  const payload = event.payload as Record<string, unknown>;
  const sent: unknown[] = [];
  const deliver = createAccountLifecycleDelivery({
    env,
    store: fakeStore(),
    mailer: { async send(message) { sent.push(message); } },
  });

  await assert.rejects(
    deliver({ ...event, payload: { ...payload, email: "sneaked@example.test" } }),
    TypeError,
  );
  await assert.rejects(
    deliver({ ...event, payload: { ...payload, purpose: "account_reactivated" } }),
    TypeError,
  );
  await assert.rejects(
    deliver({ ...event, payload: { ...payload, extra: true } }),
    TypeError,
  );
  assert.equal(sent.length, 0, "a malformed receipt is never delivered");
});

test("an event whose key or aggregate disagrees with its payload is refused", async () => {
  const event = receiptEvent();
  const sent: unknown[] = [];
  const deliver = createAccountLifecycleDelivery({
    env,
    store: fakeStore(),
    mailer: { async send(message) { sent.push(message); } },
  });

  await assert.rejects(deliver({ ...event, event_key: "account-lifecycle:account_deactivated:" + randomUUID() }), TypeError);
  await assert.rejects(deliver({ ...event, aggregate_id: randomUUID() }), TypeError);
  await assert.rejects(deliver({ ...event, event_type: "identity.mail.requested" }), TypeError);
  assert.equal(sent.length, 0);
});

test("a receipt that was already delivered is not delivered again", async () => {
  const event = receiptEvent();
  const auditId = (event.payload as { auditId: string }).auditId;
  const sent: unknown[] = [];
  const observations: AccountLifecycleReceiptObservation[] = [];
  const store = fakeStore({
    receipt: { auditId, status: "sent", sentAt: new Date().toISOString(), attempts: 1 },
  });
  const deliver = createAccountLifecycleDelivery({
    env,
    store,
    mailer: { async send(message) { sent.push(message); } },
    onDelivery: (observation) => observations.push(observation),
  });

  // The outbox hands an event over at least once, so this is the second time
  // this receipt reaches the worker. The inbox already has the letter.
  await deliver(event);
  assert.equal(sent.length, 0, "a redelivery must not put a second letter in the mailbox");
  assert.deepEqual(observations.map(({ outcome, code }) => [outcome, code]), [["skipped", "ALREADY_SENT"]]);
  assert.equal(store.marked.length, 0, "a receipt that was already sent is not written to again");
});

test("a delivered receipt is marked sent, and a failure is marked failed and thrown", async () => {
  const event = receiptEvent();
  const auditId = (event.payload as { auditId: string }).auditId;
  const store = fakeStore();
  const observations: AccountLifecycleReceiptObservation[] = [];
  const deliver = createAccountLifecycleDelivery({
    env,
    store,
    mailer: { async send() { /* delivered */ } },
    onDelivery: (observation) => observations.push(observation),
  });
  await deliver(event);
  assert.deepEqual(store.marked.map((mark) => mark.status), ["sent"]);
  assert.equal(store.marked[0]?.auditId, auditId);
  assert.ok(store.marked[0]?.sentAt, "a delivered receipt records when it was delivered");
  assert.deepEqual(observations.map(({ outcome }) => outcome), ["sent"]);

  const failing = receiptEvent();
  const failingStore = fakeStore();
  const failingObservations: AccountLifecycleReceiptObservation[] = [];
  const failingDeliver = createAccountLifecycleDelivery({
    env,
    store: failingStore,
    mailer: { async send() { throw new Error("relay refused"); } },
    onDelivery: (observation) => failingObservations.push(observation),
  });
  await assert.rejects(failingDeliver(failing), /relay refused/);
  assert.deepEqual(failingStore.marked.map((mark) => mark.status), ["failed"]);
  assert.deepEqual(failingObservations.map(({ outcome }) => outcome), ["failed"]);
});

test("mail that is switched off, and an account that is gone, skip the receipt", async () => {
  const event = receiptEvent();
  const auditId = (event.payload as { auditId: string }).auditId;
  const disabledStore = fakeStore();
  const disabledObservations: AccountLifecycleReceiptObservation[] = [];
  const disabled = createAccountLifecycleDelivery({
    env: { ...env, MAIL_ENABLED: "false" },
    store: disabledStore,
    mailer: { async send() { assert.fail("a switched-off instance must not send"); } },
    onDelivery: (observation) => disabledObservations.push(observation),
  });
  await disabled(event);
  assert.deepEqual(disabledObservations.map(({ outcome, code }) => [outcome, code]), [["skipped", "MAIL_DISABLED"]]);
  assert.deepEqual(disabledStore.marked.map((mark) => mark.status), ["skipped"]);

  const missingStore = fakeStore({ account: null });
  const missingObservations: AccountLifecycleReceiptObservation[] = [];
  const missing = createAccountLifecycleDelivery({
    env,
    store: missingStore,
    mailer: { async send() { assert.fail("a receipt for an account that is gone must not send"); } },
    onDelivery: (observation) => missingObservations.push(observation),
  });
  await missing(event);
  assert.deepEqual(missingObservations.map(({ outcome, code }) => [outcome, code]), [["skipped", "ACCOUNT_MISSING"]]);
  assert.deepEqual(missingStore.marked.map((mark) => mark.status), ["skipped"]);
  assert.equal(missingStore.marked[0]?.auditId, auditId);
});

test("a store without the receipt read is refused at the door", () => {
  assert.throws(
    () => createAccountLifecycleDelivery({
      env,
      store: {
        async findIdentityAccountByUserId() { return null; },
        async markAccountLifecycleReceipt() { return true; },
      } as never,
      mailer: { async send() { /* unreachable */ } },
    }),
    TypeError,
  );
});
