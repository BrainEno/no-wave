import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { identityMailEventKey, IDENTITY_MAIL_EVENT_TYPE, type IdentityMailDeliveryObservation } from "../application/identity-mail-contract.ts";
import { sealIdentityMailLink } from "../security/identity-mail-link.ts";
import { createIdentityMailDelivery } from "./identity-mail-delivery.ts";
import { createOutboxDelivery } from "./outbox-delivery.ts";
import { dispatchOutboxBatch } from "./outbox-worker.ts";
import { runOutboxDrain } from "./outbox-drain.ts";

const env = {
  AUTH_JWT_SECRET: "identity-mail-delivery-test-secret-at-least-32-bytes",
  MAIL_ENABLED: "true",
  AUTH_IDENTITY_BASE_URL: "https://identity.example.test",
};
const tokenHash = "a".repeat(64);
const link = "https://identity.example.test/reset-password?token=private-bearer-token";

function event(purpose: "password_reset" | "email_verification" = "password_reset") {
  const digest = purpose === "password_reset" ? tokenHash : "b".repeat(64);
  return {
    id: randomUUID(),
    event_key: identityMailEventKey(purpose, digest),
    event_type: IDENTITY_MAIL_EVENT_TYPE,
    aggregate_id: "user-1",
    payload: {
      purpose,
      tokenHash: digest,
      encryptedLink: sealIdentityMailLink({ link, purpose, tokenHash: digest, env }),
    },
    attempts: 1,
    available_at: new Date(Date.now() + 60_000).toISOString(),
    lease_token: randomUUID(),
  };
}

test("identity mail opens only in the worker, checks the live recipient, and delivers the unchanged link", async () => {
  const queued = event();
  const sent: unknown[] = [];
  const observations: IdentityMailDeliveryObservation[] = [];
  const deliver = createIdentityMailDelivery({
    env,
    store: { async findIdentityMailDelivery(input) {
      assert.deepEqual(input, { tokenHash, purpose: "password_reset" });
      return { userId: "user-1", email: "owner@example.test" };
    } },
    mailer: { async send(message) { sent.push(message); } },
    onDelivery: sample => observations.push(sample),
  });
  await deliver(queued);
  assert.deepEqual(sent, [{
    to: "owner@example.test",
    purpose: "password_reset",
    subject: "重置你的密码",
    text: "我们收到了重置密码的请求。如果这不是你本人操作，忽略这封邮件即可，你的密码不会改变。",
    link,
  }]);
  assert.deepEqual(observations.map(sample => ({ purpose: sample.purpose, outcome: sample.outcome })), [
    { purpose: "password_reset", outcome: "sent" },
  ]);
  assert.equal(JSON.stringify(queued).includes("private-bearer-token"), false);
  assert.equal(JSON.stringify(observations).includes("private-bearer-token"), false);
});

test("inactive or newly verified token events are acknowledged as skipped without mailing", async () => {
  let sent = 0;
  let lookups = 0;
  const observations: IdentityMailDeliveryObservation[] = [];
  const deliver = createIdentityMailDelivery({
    env,
    store: { async findIdentityMailDelivery() { lookups++; return null; } },
    mailer: { async send() { sent++; } },
    onDelivery: sample => observations.push(sample),
  });
  await deliver(event());
  assert.equal(lookups, 1);
  assert.equal(sent, 0);
  assert.deepEqual(observations.map(({ outcome, code }) => [outcome, code]), [["skipped", "IDENTITY_TOKEN_INACTIVE"]]);
});

test("SMTP failures are rethrown for outbox retry and observed without error text or bearer links", async () => {
  const queued = event();
  const observations: IdentityMailDeliveryObservation[] = [];
  const deliver = createIdentityMailDelivery({
    env,
    store: { async findIdentityMailDelivery() { return { userId: "user-1", email: "owner@example.test" }; } },
    mailer: { async send() { throw Object.assign(new Error("private-bearer-token diagnostic"), { code: "ECONNREFUSED" }); } },
    onDelivery: sample => observations.push(sample),
  });
  await assert.rejects(deliver(queued), /private-bearer-token diagnostic/);
  assert.equal(observations.length, 1);
  assert.equal(observations[0]?.outcome, "failed");
  assert.equal(observations[0]?.code, "ECONNREFUSED");
  assert.equal(Object.hasOwn(observations[0]!, "message"), false);
  assert.equal(JSON.stringify(observations).includes("private-bearer-token"), false);
});

test("resident worker and one-shot drain both route durable identity mail through the shared delivery adapter", async () => {
  for (const entryPoint of ["resident-worker", "one-shot-drain"] as const) {
    const queued = event();
    let claimed = false;
    const sent: unknown[] = [];
    const observations: IdentityMailDeliveryObservation[] = [];
    const store = {
      async claimOutboxEvents() {
        if (claimed) return [];
        claimed = true;
        return [queued];
      },
      async markOutboxDelivered(input: { eventId: string; leaseToken: string }) {
        assert.deepEqual(input, { eventId: queued.id, leaseToken: queued.lease_token });
        return true;
      },
      async rescheduleOutboxEvent() { return true; },
      async deliverMessageNotifications() { assert.fail("identity mail must not enter message notification delivery"); },
      async findIdentityMailDelivery() { return { userId: "user-1", email: "owner@example.test" }; },
      // ADR 0071: the outbox store carries the receipt state as well, so a
      // redelivery of a deactivation receipt does not send a second letter.
      // These tests are about identity mail, so no receipt ever exists.
      async findAccountLifecycleReceipt() { return null; },
      async markAccountLifecycleReceipt() { return true; },
      async findIdentityAccountByUserId() { return null; },
    };
    const deliver = createOutboxDelivery({
      env,
      store,
      mailer: { async send(message) { sent.push(message); } },
      onIdentityMailDelivery: observation => observations.push(observation),
    });
    const result = entryPoint === "resident-worker"
      ? await dispatchOutboxBatch({ store, deliver, limit: 1 })
      : await runOutboxDrain({ store, deliver, batchLimit: 1 });

    assert.equal(result.claimed, 1);
    assert.equal(result.delivered, 1);
    assert.equal(result.failed, 0);
    assert.deepEqual(sent.map(message => (message as { to: string }).to), ["owner@example.test"]);
    assert.deepEqual(observations.map(sample => sample.outcome), ["sent"]);
  }
});

test("disabled mail is skipped before recipient lookup and never sent", async () => {
  let lookedUp = false;
  let sent = false;
  const observations: IdentityMailDeliveryObservation[] = [];
  const deliver = createIdentityMailDelivery({
    env: { ...env, MAIL_ENABLED: "false" },
    store: { async findIdentityMailDelivery() { lookedUp = true; return null; } },
    mailer: { async send() { sent = true; } },
    onDelivery: sample => observations.push(sample),
  });
  await deliver(event());
  assert.equal(lookedUp, false);
  assert.equal(sent, false);
  assert.deepEqual(observations.map(({ outcome, code }) => [outcome, code]), [["skipped", "MAIL_DISABLED"]]);
});

test("enabled mail without a complete SMTP relay fails and retries instead of acknowledging the outbox event", async () => {
  const queued = event();
  const observations: IdentityMailDeliveryObservation[] = [];
  const failures: Array<{ retryScheduled: boolean; deadLettered: boolean; errorName: string }> = [];
  let markedDelivered = false;
  let rescheduled = false;
  let claimed = false;
  const store = {
    async claimOutboxEvents() {
      if (claimed) return [];
      claimed = true;
      return [queued];
    },
    async markOutboxDelivered() { markedDelivered = true; return true; },
    async rescheduleOutboxEvent() { rescheduled = true; return true; },
    async deliverMessageNotifications() { assert.fail("identity mail must not enter message notification delivery"); },
    async findIdentityMailDelivery() { return { userId: "user-1", email: "owner@example.test" }; },
    // ADR 0071: the receipt state travels with the outbox store.
    async findAccountLifecycleReceipt() { return null; },
    async markAccountLifecycleReceipt() { return true; },
    async findIdentityAccountByUserId() { return null; },
  };
  const relayEnv = { ...env, MAIL_ENABLED: "true" };
  const deliver = createOutboxDelivery({ store, env: relayEnv, onIdentityMailDelivery: sample => observations.push(sample) });
  const result = await dispatchOutboxBatch({
    store,
    deliver,
    limit: 1,
    onDeliveryFailure: failure => failures.push(failure),
  });

  assert.deepEqual(result, { claimed: 1, delivered: 0, failed: 1, deadLettered: 0 });
  assert.equal(markedDelivered, false);
  assert.equal(rescheduled, true);
  assert.deepEqual(observations.map(({ outcome, code }) => [outcome, code]), [["failed", "MAIL_RELAY_NOT_CONFIGURED"]]);
  assert.deepEqual(failures.map(({ retryScheduled, deadLettered }) => [retryScheduled, deadLettered]), [[true, false]]);
  assert.equal(JSON.stringify(observations).includes("owner@example.test"), false);
  assert.equal(JSON.stringify(observations).includes("private-bearer-token"), false);
});
