/**
 * Full HTTP Server Tests for Newsletter Studio, RBAC, Double Opt-In,
 * RFC 8058 One-Click Unsubscribe, and Cryptographic Webhook Verification.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { FakeNewsletterMailTransport } from "./application/newsletter-mail-transport.ts";
import { NewsletterStudioService } from "./application/newsletter-studio-service.ts";
import { signSvixPayload } from "./application/newsletter-webhook-verifier.ts";
import { attachNewsletterStudio } from "./infrastructure/newsletter-studio-runtime.ts";
import { createSqliteNewsletterStore } from "./persistence/newsletter-store.ts";
import { createSqliteNewsletterStudioStore } from "./persistence/newsletter-studio-store.ts";
import { createSqliteStore } from "./persistence/sqlite-store.ts";
import { createSqliteClient, runSqliteMigrations } from "./persistence/sqlite.ts";
import { createApiServer } from "./server.ts";
import { authEnv, signedToken } from "./test-support/rest-server-harness.ts";

function extractToken(text: string): string {
  const match = text.match(/[?&]token=([A-Za-z0-9_-]+)/);
  assert.ok(match && match[1], `Missing token in text: ${text}`);
  return decodeURIComponent(match[1]);
}

async function withNewsletterApiServer(
  extraEnv: NodeJS.ProcessEnv,
  fn: (ctx: { baseUrl: string; fakeTransport: FakeNewsletterMailTransport }) => Promise<void>,
): Promise<void> {
  const db = createSqliteClient({ filename: ":memory:", enableWal: false });
  await runSqliteMigrations(db);
  const store = createSqliteStore(db);
  const fakeTransport = new FakeNewsletterMailTransport();
  const env: NodeJS.ProcessEnv = { ...authEnv, ...extraEnv };
  const newsletterStudio = new NewsletterStudioService({
    store: createSqliteNewsletterStore(db),
    studioStore: createSqliteNewsletterStudioStore(db),
    transport: fakeTransport,
    mailCapability: { enabled: true, provider: "resend", ready: true, reason: null },
    publicBaseUrl: "https://nowave.example",
    encryptionSecret: "http-server-test-secret",
    env,
  });
  attachNewsletterStudio(env, newsletterStudio);
  const server = createApiServer({ env, store });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn({ baseUrl, fakeTransport });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

test("Newsletter HTTP API enforces auth, publication RBAC, POST-only confirm/unsubscribe, RFC 8058 form-POST, and webhook HMAC", async () => {
  const resendSecret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;

  await withNewsletterApiServer(
    { NEWSLETTER_WEBHOOK_SECRET_RESEND: resendSecret },
    async ({ baseUrl, fakeTransport }) => {
      // 1. Unauthenticated studio read -> 401
      const unauth = await fetch(`${baseUrl}/api/v1/me/newsletter/studio`);
      assert.equal(unauth.status, 401);

      // 2. Owner A reads studio snapshot -> 200
      const tokenA = signedToken("author-alpha");
      const tokenB = signedToken("author-beta");

      const snapA = await fetch(`${baseUrl}/api/v1/me/newsletter/studio`, {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      assert.equal(snapA.status, 200);
      const snapAJson = (await snapA.json()) as {
        data: { publication: { id: string; ownerUserId: string }; drafts: unknown[] };
      };
      const pubIdA = snapAJson.data.publication.id;
      assert.equal(snapAJson.data.publication.ownerUserId, "author-alpha");
      assert.equal(snapAJson.data.drafts.length, 0);

      // 3. Owner B attempting to read or mutate Owner A's publication -> 403
      const forbiddenGet = await fetch(
        `${baseUrl}/api/v1/me/newsletter/studio?publicationId=${encodeURIComponent(pubIdA)}`,
        { headers: { authorization: `Bearer ${tokenB}` } },
      );
      assert.equal(forbiddenGet.status, 403);

      const forbiddenDraft = await fetch(`${baseUrl}/api/v1/me/newsletter/drafts`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenB}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          publicationId: pubIdA,
          issueNumber: 1,
          subject: "Unauthorized hijack attempt",
          markdownBody: "Should fail 403",
        }),
      });
      assert.equal(forbiddenDraft.status, 403);

      // 4. GET on confirm & unsubscribe -> 405 Method Not Allowed (GET never mutates)
      const getConfirm = await fetch(`${baseUrl}/api/v1/newsletter/confirm`);
      assert.equal(getConfirm.status, 405);
      const getUnsub = await fetch(`${baseUrl}/api/v1/newsletter/unsubscribe`);
      assert.equal(getUnsub.status, 405);

      // 5. Public Double Opt-In subscribe -> 202, NEVER returns raw token in JSON
      const subRes = await fetch(`${baseUrl}/api/v1/newsletter/subscribe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "http-reader@example.com",
          locale: "zh-CN",
          publicationId: pubIdA,
        }),
      });
      assert.equal(subRes.status, 202);
      const subBody = (await subRes.json()) as { data: Record<string, unknown> };
      assert.equal(subBody.data.status, "pending_opt_in");
      assert.equal(subBody.data.optInDispatchStatus, "accepted");
      assert.equal("optInToken" in subBody.data, false);
      assert.equal(fakeTransport.sent.length, 1);

      const optInToken = extractToken(fakeTransport.sent[0]!.message.text);

      // 6. POST confirm -> 200, activates subscriber; replay -> 410
      const confirmRes = await fetch(`${baseUrl}/api/v1/newsletter/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "http-reader@example.com", token: optInToken }),
      });
      assert.equal(confirmRes.status, 200);

      const replayConfirm = await fetch(`${baseUrl}/api/v1/newsletter/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "http-reader@example.com", token: optInToken }),
      });
      assert.equal(replayConfirm.status, 410);

      // 7. Owner A saves draft, enqueues campaign, and dispatches
      const saveDraft = await fetch(`${baseUrl}/api/v1/me/newsletter/drafts`, {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}`, "content-type": "application/json" },
        body: JSON.stringify({
          publicationId: pubIdA,
          issueNumber: 1,
          subject: "HTTP E2E Issue #1",
          markdownBody: "Real persisted newsletter body.",
        }),
      });
      assert.equal(saveDraft.status, 200);

      const enqueueCamp = await fetch(`${baseUrl}/api/v1/me/newsletter/campaigns`, {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}`, "content-type": "application/json" },
        body: JSON.stringify({
          publicationId: pubIdA,
          issueNumber: 1,
          subject: "HTTP E2E Issue #1",
          markdownBody: "Real persisted newsletter body.",
        }),
      });
      assert.equal(enqueueCamp.status, 202);

      const dispatchRes = await fetch(`${baseUrl}/api/v1/me/newsletter/dispatch`, {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}`, "content-type": "application/json" },
        body: JSON.stringify({ publicationId: pubIdA }),
      });
      assert.equal(dispatchRes.status, 200);
      assert.equal(fakeTransport.sent.length, 2);

      const campaignEmail = fakeTransport.sent[1]!;
      const unsubToken = extractToken(campaignEmail.message.listUnsubscribeUrl!);

      // 8. Webhook without signature -> 401; with valid Svix HMAC -> 200
      const whPayload = JSON.stringify({
        id: "evt_http_001",
        type: "email.delivered",
        email: "http-reader@example.com",
        email_id: campaignEmail.messageId,
      });
      const badWh = await fetch(`${baseUrl}/api/v1/newsletter/webhooks/resend`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: whPayload,
      });
      assert.equal(badWh.status, 401);

      const ts = String(Math.floor(Date.now() / 1000));
      const svixSig = signSvixPayload({
        secret: resendSecret,
        svixId: "msg_http_001",
        svixTimestamp: ts,
        rawBody: whPayload,
      });
      const goodWh = await fetch(`${baseUrl}/api/v1/newsletter/webhooks/resend`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "svix-id": "msg_http_001",
          "svix-timestamp": ts,
          "svix-signature": svixSig,
        },
        body: whPayload,
      });
      assert.equal(goodWh.status, 200);

      // 9. RFC 8058 cookie-less form-encoded One-Click Unsubscribe POST -> 200
      const unsubRes = await fetch(
        `${baseUrl}/api/v1/newsletter/unsubscribe?token=${encodeURIComponent(unsubToken)}`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "List-Unsubscribe=One-Click",
        },
      );
      assert.equal(unsubRes.status, 200);
      const unsubJson = (await unsubRes.json()) as { data: { email: string } };
      assert.equal(unsubJson.data.email, "http-reader@example.com");
    },
  );
});

test("Newsletter webhook endpoint fails closed with 503 when signing secret is unconfigured", async () => {
  await withNewsletterApiServer({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/api/v1/newsletter/webhooks/resend`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "evt_no_secret", type: "delivered", email: "a@example.com" }),
    });
    assert.equal(res.status, 503);
  });
});
