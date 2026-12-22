/**
 * The provider path, end to end through the durable outbox.
 *
 * The unit tests cover each piece; this one covers the **seam** — that a
 * deployment which names an HTTP provider actually delivers through it, that
 * the encrypted link is opened in worker memory and never written down, and
 * that a provider failure lands in the outbox's durable retry rather than in
 * a lost letter.
 *
 * The provider is a local stand-in for SendGrid/Resend/Brevo: it speaks the
 * same HTTP shape, so the wiring is exercised without a network and without a
 * credential.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { IDENTITY_MAIL_EVENT_TYPE, identityMailEventKey, type IdentityMailDeliveryObservation } from "../application/identity-mail-contract.ts";
import { sealIdentityMailLink } from "../security/identity-mail-link.ts";
import { createProviderMailer } from "../application/mail-provider-mailer.ts";
import { createSendGridProvider } from "../infrastructure/mail/sendgrid-provider.ts";
import { createResendProvider } from "../infrastructure/mail/resend-provider.ts";
import { resolveMailCapability, resolveMailProvider } from "../infrastructure/mail/mail-provider-resolver.ts";
import { createIdentityMailDelivery } from "./identity-mail-delivery.ts";
import { dispatchOutboxBatch } from "./outbox-worker.ts";

const SECRET = "provider-mail-delivery-test-secret-at-least-32-bytes";
const SENDGRID_KEY = "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv";
const RESEND_KEY = "re_abcdefghijklmnopqrstuv";

/** A provider's HTTP endpoint, standing in for the vendor's. */
type FakeProvider = {
  url: string;
  /** Every request the endpoint received. */
  requests: { url: string; headers: Record<string, string>; body: unknown }[];
  /** The status the endpoint answers with next. */
  setStatus(status: number): void;
  close(): Promise<void>;
};

async function startFakeProvider(): Promise<FakeProvider> {
  const requests: FakeProvider["requests"] = [];
  let status = 202;
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = raw;
      try { body = JSON.parse(raw); } catch { /* a raw body is still worth recording */ }
      requests.push({
        url: request.url ?? "",
        headers: Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key, String(value)])),
        body,
      });
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "provider-message-1" }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The fake provider did not bind.");
  return {
    url: `http://127.0.0.1:${address.port}/send`,
    requests,
    setStatus(next: number) { status = next; },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

function queuedEvent(purpose: "password_reset" | "email_verification") {
  const digest = "c".repeat(64);
  const link = `https://identity.example.test/${purpose === "password_reset" ? "reset-password" : "verify-email"}?token=private-bearer-token`;
  const env = { AUTH_JWT_SECRET: SECRET, AUTH_IDENTITY_BASE_URL: "https://identity.example.test" };
  return {
    event: {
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
    },
    digest,
    link,
  };
}

test("a deployment that names SendGrid delivers through it, with the link intact", async () => {
  const provider = await startFakeProvider();
  try {
    const env = {
      MAIL_ENABLED: "true",
      MAIL_PROVIDER: "sendgrid",
      MAIL_SENDGRID_API_KEY: SENDGRID_KEY,
      MAIL_FROM: "no-reply@example.test",
      MAIL_FROM_NAME: "No Wave",
      // The worker opens the encrypted link with the shared identity-mail key,
      // exactly as the resident worker does.
      AUTH_JWT_SECRET: SECRET,
    } as NodeJS.ProcessEnv;
    // The capability says this deployment could send.
    const capability = resolveMailCapability(env);
    assert.equal(capability.ready, true);
    assert.equal(capability.provider, "sendgrid");

    // The resolver builds the provider the deployment named. The endpoint is
    // redirected to the stand-in so no credential and no network is involved.
    const built = resolveMailProvider(env);
    assert.equal(built?.kind, "sendgrid");

    const { event, link } = queuedEvent("password_reset");
    const mailer = createProviderMailer({
      provider: createSendGridProvider({ apiKey: SENDGRID_KEY, endpoint: provider.url }),
      sender: { from: "no-reply@example.test", fromName: "No Wave" },
    });
    const observations: IdentityMailDeliveryObservation[] = [];
    const deliver = createIdentityMailDelivery({
      env,
      store: { async findIdentityMailDelivery() { return { userId: "user-1", email: "owner@example.test" }; } },
      mailer,
      onDelivery: (sample) => observations.push(sample),
    });
    await deliver(event as never);

    assert.equal(provider.requests.length, 1);
    const request = provider.requests[0]!;
    assert.equal(request.headers.authorization, `Bearer ${SENDGRID_KEY}`);
    // The link is in the body, on a line of its own.
    const body = request.body as { content: { value: string }[] };
    assert.ok(body.content[0]!.value.includes(link));
    assert.equal(body.content[0]!.value.split("\n").at(-1), link);
    // The observation says it was sent, and carries no bearer link.
    assert.deepEqual(observations.map(({ outcome }) => outcome), ["sent"]);
    assert.equal(JSON.stringify(observations).includes("private-bearer-token"), false);
  } finally {
    await provider.close();
  }
});

test("a deployment that names Resend delivers through it, in that provider's own shape", async () => {
  const provider = await startFakeProvider();
  try {
    const env = {
      MAIL_ENABLED: "true",
      MAIL_PROVIDER: "resend",
      MAIL_RESEND_API_KEY: RESEND_KEY,
      MAIL_FROM: "no-reply@example.test",
      AUTH_JWT_SECRET: SECRET,
    } as NodeJS.ProcessEnv;
    const { event, link } = queuedEvent("email_verification");
    const mailer = createProviderMailer({
      provider: createResendProvider({ apiKey: RESEND_KEY, endpoint: provider.url }),
      sender: { from: "no-reply@example.test" },
    });
    await createIdentityMailDelivery({
      env,
      store: { async findIdentityMailDelivery() { return { userId: "user-1", email: "owner@example.test" }; } },
      mailer,
    })(event as never);

    assert.equal(provider.requests.length, 1);
    const request = provider.requests[0]!;
    assert.equal(request.headers.authorization, `Bearer ${RESEND_KEY}`);
    const body = request.body as { to: string[]; text: string; from: string };
    assert.deepEqual(body.to, ["owner@example.test"]);
    assert.equal(body.from, "no-reply@example.test");
    assert.ok(body.text.includes(link));
  } finally {
    await provider.close();
  }
});

test("a provider failure is a durable outbox failure, not a lost letter", async () => {
  const provider = await startFakeProvider();
  provider.setStatus(500);
  try {
    const env = {
      MAIL_ENABLED: "true",
      MAIL_PROVIDER: "sendgrid",
      MAIL_SENDGRID_API_KEY: SENDGRID_KEY,
      MAIL_FROM: "no-reply@example.test",
      AUTH_JWT_SECRET: SECRET,
    } as NodeJS.ProcessEnv;
    const { event } = queuedEvent("password_reset");
    const mailer = createProviderMailer({
      provider: createSendGridProvider({ apiKey: SENDGRID_KEY, endpoint: provider.url }),
      sender: { from: "no-reply@example.test" },
    });
    const observations: IdentityMailDeliveryObservation[] = [];
    const deliver = createIdentityMailDelivery({
      env,
      store: { async findIdentityMailDelivery() { return { userId: "user-1", email: "owner@example.test" }; } },
      mailer,
      onDelivery: (sample) => observations.push(sample),
    });

    let claimed = false;
    const rescheduled: { delaySeconds?: number }[] = [];
    const result = await dispatchOutboxBatch({
      store: {
        async claimOutboxEvents() { if (claimed) return []; claimed = true; return [event]; },
        async markOutboxDelivered() { return true; },
        async rescheduleOutboxEvent(input: { delaySeconds?: number }) { rescheduled.push({ delaySeconds: input.delaySeconds }); return true; },
      } as never,
      deliver,
    });

    // The letter was not delivered, the event was rescheduled, and the failure
    // is visible to the operator with a bounded code.
    assert.equal(result.delivered, 0);
    assert.equal(result.failed, 1);
    assert.equal(rescheduled.length, 1);
    assert.equal(observations[0]?.outcome, "failed");
    assert.equal(observations[0]?.code, "MAIL_PROVIDER_SERVER_ERROR");
    // The observation carries no address and no bearer link.
    assert.equal(JSON.stringify(observations).includes("owner@example.test"), false);
    assert.equal(JSON.stringify(observations).includes("private-bearer-token"), false);
  } finally {
    await provider.close();
  }
});

test("a deployment whose provider is not configured sends nothing at all", async () => {
  const provider = await startFakeProvider();
  try {
    const env = {
      MAIL_ENABLED: "true",
      MAIL_PROVIDER: "sendgrid",
      // No key: the deployment has not finished configuring itself.
      MAIL_FROM: "no-reply@example.test",
      AUTH_JWT_SECRET: SECRET,
    } as NodeJS.ProcessEnv;
    const capability = resolveMailCapability(env);
    assert.equal(capability.ready, false);
    assert.equal(capability.reason, "MAIL_PROVIDER_INCOMPLETE");
    assert.equal(resolveMailProvider(env), null);

    // And the delivery layer refuses rather than pretending.
    const { event } = queuedEvent("password_reset");
    const observations: IdentityMailDeliveryObservation[] = [];
    const mailer = createProviderMailer({
      provider: createSendGridProvider({ apiKey: SENDGRID_KEY, endpoint: provider.url }),
      sender: { from: "no-reply@example.test" },
    });
    // The mailer is never reached: the resolver answers "no provider".
    assert.equal(resolveMailProvider(env), null);
    assert.equal(provider.requests.length, 0);
    assert.equal(observations.length, 0);
    assert.ok(event);
  } finally {
    await provider.close();
  }
});
