import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApiServer } from "../server.ts";
import { createHttpObservability } from "./http-observability.ts";
import { readinessSettings } from "./service-settings.ts";
import { signAccessToken } from "../security/authentication.ts";
import { runOutboxDrain } from "../persistence/outbox-drain.ts";
import { createOutboxDelivery } from "../persistence/outbox-delivery.ts";
import {
  integrityOptions,
  integrityProviders,
  notificationIntegrityFixture,
} from "../persistence/test-support/notification-integrity-fixture.ts";

/**
 * The served API and the notification delivery are two different processes, and
 * this test is the contract between them — the one that decides whether a
 * deployment is healthy:
 *
 *   1. a served request **enqueues** the notification event and answers. The
 *      request path never talks to SMTP and never writes an inbox row.
 *   2. while that event waits for a drain, API readiness **fails**: the API is
 *      not "ready" while the notifications it promised are stuck. `/health`
 *      stays green, because the process is alive — it is the *service* that is
 *      not ready.
 *   3. a real drain delivers the event, and readiness **recovers**.
 *
 * Without this test the one-shot drain is easy to mistake for the long-lived
 * worker: a green `/ready` in a deployment with no worker at all would look
 * like the same thing. The two are not the same, and step 2 is where the
 * difference shows up.
 *
 * **The threshold used here is a test threshold, not a production one.** The
 * smallest value the settings accept is 1000 ms (`API_OUTBOX_MAX_PENDING_AGE_MS`
 * has a floor of 1000), so the test lowers it to that and ages the pending
 * event to make the readiness rule's input deterministic instead of depending
 * on how fast this machine happens to be. The *production* default is 120000 ms
 * — two minutes — and the test asserts that default explicitly, so a reader
 * cannot mistake a fast test for a production observation. A production
 * deployment on the default threshold has two minutes of slack, not one.
 */

const PRODUCTION_PENDING_AGE_MS = 120_000;
const TEST_PENDING_AGE_MS = 1_000;

for (const provider of integrityProviders) {
  test(`${provider}: a served message enqueues, an undrained outbox fails API readiness, and a real drain restores it`,
    { ...integrityOptions(provider), timeout: 30_000 }, async t => {
      // The production default is the number the deployment gate is written
      // against. Assert it here so the test cannot silently redefine it.
      assert.equal(readinessSettings({}).maxPendingAgeMs, PRODUCTION_PENDING_AGE_MS,
        "the production pending-event threshold must stay at 120000 ms");
      assert.equal(readinessSettings({ API_OUTBOX_MAX_PENDING_AGE_MS: String(TEST_PENDING_AGE_MS) }).maxPendingAgeMs,
        TEST_PENDING_AGE_MS, "the test threshold is the lowest value the settings accept");

      const directory = await mkdtemp(join(tmpdir(), "nw-drain-readiness-"));
      await chmod(directory, 0o700);
      t.after(() => rm(directory, { recursive: true, force: true }));
      const filename = join(directory, "database.sqlite");
      const f = await notificationIntegrityFixture(t, provider, { sqliteFile: filename });

      const env = {
        AUTH_JWT_SECRET: "isolated-drain-readiness-issuer-not-production-material",
        AUTH_JWT_ISSUER: "drain-readiness-drill",
        AUTH_JWT_AUDIENCE: "drain-readiness-drill",
        // The lowest threshold the settings accept, and no readiness cache, so
        // every probe re-reads the backlog instead of answering from a sample.
        API_OUTBOX_MAX_PENDING_AGE_MS: String(TEST_PENDING_AGE_MS),
        API_READINESS_CACHE_MS: "0",
      };
      const observability = createHttpObservability({ logger() {} });
      const api = createApiServer({ env, store: f.store, observability, logger() {} });
      api.listen(0, "0.0.0.0");
      await once(api, "listening");
      t.after(async () => {
        api.closeAllConnections();
        await new Promise<void>(resolve => api.close(() => resolve()));
      });
      const address = api.address();
      assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;

      const senderId = "drain-readiness-sender";
      const recipientId = "drain-readiness-recipient";
      const issuedAt = Math.floor(Date.now() / 1000);
      // A short-lived access token signed with the test issuer's own
      // configuration: the production ceiling is 15 minutes, and a test that
      // minted a day-long token would be testing a configuration no deployment
      // may use.
      const token = signAccessToken({
        subject: senderId,
        tokenId: "drain-readiness-access-token",
        sessionId: "drain-readiness-session",
        issuedAt,
        expiresAt: issuedAt + 300,
        env,
      });
      const authorized = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      };

      const conversation = await fetch(origin + "/api/v1/conversations", {
        method: "POST",
        headers: { ...authorized, "idempotency-key": "drain-readiness-conversation" },
        body: JSON.stringify({ participantIds: [recipientId] }),
      });
      assert.equal(conversation.status, 201);
      const created = await conversation.json() as { data: { id: string } };
      const conversationId = created.data.id;
      assert.ok(conversationId);

      // Opening a conversation enqueues nothing: the outbox holds only what a
      // reader is owed, and no reader is owed a conversation yet.
      const before = await f.store.outboxBacklog();
      assert.equal(before.pendingEvents, 0);
      assert.equal(before.deadLetterEvents, 0);

      const message = await fetch(`${origin}/api/v1/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { ...authorized, "idempotency-key": "drain-readiness-message" },
        body: JSON.stringify({ body: "A message that nobody has drained yet." }),
      });
      assert.equal(message.status, 201);
      const delivered = await message.json() as { data: { id: string } };
      const messageId = delivered.data.id;
      assert.ok(messageId);

      // The request path enqueued the event and nothing else: no inbox row was
      // written, because delivery belongs to the drain.
      const queued = await f.store.outboxBacklog();
      assert.equal(queued.pendingEvents, 1, "the served request enqueued exactly one event");
      assert.equal(queued.deadLetterEvents, 0);
      const [event] = await f.query("SELECT event_key FROM outbox_events WHERE delivered_at IS NULL");
      assert.ok(event, "the pending event is in the outbox");
      const eventKey = String(event.event_key);
      assert.equal(eventKey, `message:${messageId}`);
      const inboxBeforeDrain = await f.query("SELECT count(*) AS total FROM notifications");
      assert.equal(Number(inboxBeforeDrain[0]?.total), 0,
        "the served request path must not deliver the notification itself");

      // Age the pending event instead of sleeping: the readiness rule's input
      // is the event's age, so ageing it says "the drain has not run for five
      // seconds" without making the test depend on this machine's speed.
      const agePendingEvent = async (ageMs: number) => {
        await f.query("UPDATE outbox_events SET created_at = ? WHERE event_key = ?",
          [new Date(Date.now() - ageMs).toISOString(), eventKey]);
      };
      await agePendingEvent(0);

      const young = await fetch(origin + "/ready");
      assert.equal(young.status, 200, "a young pending event does not fail readiness");
      const youngBody = await young.json() as {
        status: string; notifications: { status: string; pendingEvents: number | null; oldestPendingAgeMs: number | null };
      };
      assert.equal(youngBody.status, "ready");
      assert.equal(youngBody.notifications.status, "ok");
      assert.equal(youngBody.notifications.pendingEvents, 1);

      await agePendingEvent(5_000);

      const stale = await fetch(origin + "/ready");
      assert.equal(stale.status, 503, "an undrained outbox older than the threshold fails readiness");
      assert.equal(stale.headers.get("retry-after"), "1");
      const staleBody = await stale.json() as {
        status: string; persistence: string; auth: string;
        notifications: { status: string; pendingEvents: number | null; oldestPendingAgeMs: number | null };
      };
      assert.equal(staleBody.status, "not_ready");
      assert.equal(staleBody.persistence, "ok", "the failure is the notification backlog, not the database");
      assert.equal(staleBody.auth, "ok");
      assert.equal(staleBody.notifications.status, "backlogged");
      assert.equal(staleBody.notifications.pendingEvents, 1);
      assert.ok((staleBody.notifications.oldestPendingAgeMs ?? 0) >= 5_000,
        "the reported age is the age of the pending event");

      // Liveness is a different question from readiness: the process is alive,
      // so `/health` stays green while the service is not ready.
      const health = await fetch(origin + "/health");
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { status: "ok", service: "api" });

      // The real drain — the same bounded one-shot drain the hosted path runs.
      const result = await runOutboxDrain({
        store: f.store,
        deliver: createOutboxDelivery({ store: f.store, env }),
        deadlineMs: 5_000,
      });
      assert.equal(result.errorName, null);
      assert.equal(result.claimed, 1);
      assert.equal(result.delivered, 1, "the drain delivered the queued event");
      assert.equal(result.failed, 0);
      assert.equal(result.deadLettered, 0);
      assert.equal(result.stopReason, "empty", "the drain stopped because the queue was empty");

      const inbox = await f.query("SELECT user_id FROM notifications ORDER BY user_id");
      assert.deepEqual(inbox.map(row => String(row.user_id)), [recipientId],
        "the recipient was notified and the sender was not");
      const settled = await f.store.outboxBacklog();
      assert.equal(settled.pendingEvents, 0, "the drained event is no longer pending");

      const recovered = await fetch(origin + "/ready");
      assert.equal(recovered.status, 200, "readiness recovers once the backlog is drained");
      const recoveredBody = await recovered.json() as {
        status: string; notifications: { status: string; pendingEvents: number | null };
      };
      assert.equal(recoveredBody.status, "ready");
      assert.equal(recoveredBody.notifications.status, "ok");
      assert.equal(recoveredBody.notifications.pendingEvents, 0);
    });
}
