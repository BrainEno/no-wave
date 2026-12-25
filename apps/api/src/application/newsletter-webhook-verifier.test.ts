import assert from "node:assert/strict";
import test from "node:test";
import {
  signHmacWebhookPayload,
  signSvixPayload,
  verifyNewsletterWebhookRequest,
} from "./newsletter-webhook-verifier.ts";

test("verifyNewsletterWebhookRequest fails closed with 503 when secret is unconfigured", () => {
  const result = verifyNewsletterWebhookRequest({
    provider: "resend",
    rawBody: '{"type":"email.delivered"}',
    headers: {},
    env: {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, 503);
  assert.equal(result.errorCode, "WEBHOOK_SECRET_NOT_CONFIGURED");
});

test("verifyNewsletterWebhookRequest accepts valid Resend Svix signature and rejects tampered/expired payloads", () => {
  const secret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
  const nowMs = Date.parse("2026-12-25T10:00:00.000Z");
  const ts = String(Math.floor(nowMs / 1000));
  const rawBody = JSON.stringify({ id: "evt_1", type: "delivered", email: "a@example.com" });
  const sig = signSvixPayload({ secret, svixId: "msg_1", svixTimestamp: ts, rawBody });

  const valid = verifyNewsletterWebhookRequest({
    provider: "resend",
    rawBody,
    headers: {
      "svix-id": "msg_1",
      "svix-timestamp": ts,
      "svix-signature": `v1,invalidbase64 ${sig}`,
    },
    secrets: { resendSecret: secret },
    nowMs,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.statusCode, 200);

  const tampered = verifyNewsletterWebhookRequest({
    provider: "resend",
    rawBody: `${rawBody} `,
    headers: {
      "svix-id": "msg_1",
      "svix-timestamp": ts,
      "svix-signature": sig,
    },
    secrets: { resendSecret: secret },
    nowMs,
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.statusCode, 401);
  assert.equal(tampered.errorCode, "WEBHOOK_SIGNATURE_INVALID");

  const expired = verifyNewsletterWebhookRequest({
    provider: "resend",
    rawBody,
    headers: {
      "svix-id": "msg_1",
      "svix-timestamp": String(Math.floor(nowMs / 1000) - 600),
      "svix-signature": sig,
    },
    secrets: { resendSecret: secret },
    nowMs,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.statusCode, 401);
  assert.equal(expired.errorCode, "WEBHOOK_TIMESTAMP_EXPIRED");
});

test("verifyNewsletterWebhookRequest validates SendGrid/Brevo HMAC signatures with replay protection", () => {
  const secret = "test-hmac-secret-key-for-sendgrid";
  const nowMs = Date.parse("2026-12-25T10:00:00.000Z");
  const ts = String(Math.floor(nowMs / 1000));
  const rawBody = JSON.stringify({ event: "bounce", email: "reader@example.com" });
  const sig = signHmacWebhookPayload({ secret, timestamp: ts, rawBody });

  const valid = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody,
    headers: {
      "x-nowave-webhook-timestamp": ts,
      "x-nowave-webhook-signature": sig,
    },
    secrets: { sendgridSecret: secret },
    nowMs,
  });
  assert.equal(valid.ok, true);

  const missing = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody,
    headers: {},
    secrets: { sendgridSecret: secret },
    nowMs,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.statusCode, 401);
  assert.equal(missing.errorCode, "WEBHOOK_SIGNATURE_MISSING");
});
