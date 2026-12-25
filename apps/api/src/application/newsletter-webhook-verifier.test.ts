import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import {
  parseSendGridPublicKey,
  signHmacWebhookPayload,
  signSendGridEcdsaPayload,
  signSvixPayload,
  verifyNewsletterWebhookRequest,
} from "./newsletter-webhook-verifier.ts";

function makeSendGridKeyPair(): { privateKeyPem: string; publicKeyPem: string; publicKeyRawBase64: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const publicKeyRawBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  return { privateKeyPem, publicKeyPem, publicKeyRawBase64 };
}

test("verifyNewsletterWebhookRequest fails closed with 503 when secret or public key is unconfigured", () => {
  for (const provider of ["resend", "sendgrid", "brevo", "smtp"] as const) {
    const result = verifyNewsletterWebhookRequest({
      provider,
      rawBody: '{"type":"email.delivered"}',
      headers: {},
      env: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 503);
    assert.equal(result.errorCode, "WEBHOOK_SECRET_NOT_CONFIGURED");
  }
});

test("SendGrid official ECDSA P-256 SHA-256 verification accepts PEM and raw base64 SPKI keys over exact raw bytes", () => {
  const { privateKeyPem, publicKeyPem, publicKeyRawBase64 } = makeSendGridKeyPair();
  const nowMs = Date.parse("2026-12-25T10:00:00.000Z");
  const ts = String(Math.floor(nowMs / 1000));
  // Include multi-byte UTF-8 characters and trailing newline to verify exact raw-byte signing
  const rawBodyBuf = Buffer.from(
    JSON.stringify([
      {
        email: "reader@example.com",
        timestamp: Number(ts),
        event: "delivered",
        sg_event_id: "sg_evt_001",
        sg_message_id: "sg_msg_001",
        category: ["无浪潮-通讯"],
      },
    ]) + "\r\n",
    "utf8",
  );

  const signature = signSendGridEcdsaPayload({
    privateKeyPem,
    timestamp: ts,
    rawBody: rawBodyBuf,
  });

  // 1. Valid with PEM public key
  const validPem = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody: rawBodyBuf,
    headers: {
      "X-Twilio-Email-Event-Webhook-Signature": signature,
      "X-Twilio-Email-Event-Webhook-Timestamp": ts,
    },
    secrets: { sendgridPublicKey: publicKeyPem },
    nowMs,
  });
  assert.equal(validPem.ok, true);
  assert.equal(validPem.statusCode, 200);

  // 2. Valid with raw base64 SubjectPublicKeyInfo (as exported in SendGrid Console)
  const parsedKey = parseSendGridPublicKey(publicKeyRawBase64);
  assert.equal(parsedKey.asymmetricKeyType, "ec");
  const validRawB64 = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody: rawBodyBuf,
    headers: {
      "x-twilio-email-event-webhook-signature": signature,
      "x-twilio-email-event-webhook-timestamp": ts,
    },
    env: { NEWSLETTER_WEBHOOK_PUBLIC_KEY_SENDGRID: publicKeyRawBase64 },
    nowMs,
  });
  assert.equal(validRawB64.ok, true);
  assert.equal(validRawB64.statusCode, 200);

  // 3. Re-serialized JSON (missing trailing CRLF) MUST fail verification
  const reserialized = Buffer.from(JSON.stringify(JSON.parse(rawBodyBuf.toString("utf8"))), "utf8");
  const reserializedRes = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody: reserialized,
    headers: {
      "x-twilio-email-event-webhook-signature": signature,
      "x-twilio-email-event-webhook-timestamp": ts,
    },
    secrets: { sendgridPublicKey: publicKeyPem },
    nowMs,
  });
  assert.equal(reserializedRes.ok, false);
  assert.equal(reserializedRes.statusCode, 401);
  assert.equal(reserializedRes.errorCode, "WEBHOOK_SIGNATURE_INVALID");

  // 4. Wrong keypair MUST fail verification
  const otherPair = makeSendGridKeyPair();
  const wrongKey = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody: rawBodyBuf,
    headers: {
      "x-twilio-email-event-webhook-signature": signature,
      "x-twilio-email-event-webhook-timestamp": ts,
    },
    secrets: { sendgridPublicKey: otherPair.publicKeyPem },
    nowMs,
  });
  assert.equal(wrongKey.ok, false);
  assert.equal(wrongKey.statusCode, 401);
  assert.equal(wrongKey.errorCode, "WEBHOOK_SIGNATURE_INVALID");

  // 5. Expired timestamp outside replay window MUST fail
  const expiredTs = String(Math.floor(nowMs / 1000) - 600);
  const expiredSig = signSendGridEcdsaPayload({
    privateKeyPem,
    timestamp: expiredTs,
    rawBody: rawBodyBuf,
  });
  const expired = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody: rawBodyBuf,
    headers: {
      "x-twilio-email-event-webhook-signature": expiredSig,
      "x-twilio-email-event-webhook-timestamp": expiredTs,
    },
    secrets: { sendgridPublicKey: publicKeyPem },
    nowMs,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.statusCode, 401);
  assert.equal(expired.errorCode, "WEBHOOK_TIMESTAMP_EXPIRED");

  // 6. Plain HMAC secret configured for SendGrid MUST fail closed with 503 WEBHOOK_PUBLIC_KEY_INVALID
  const badKey = verifyNewsletterWebhookRequest({
    provider: "sendgrid",
    rawBody: rawBodyBuf,
    headers: {
      "x-twilio-email-event-webhook-signature": signature,
      "x-twilio-email-event-webhook-timestamp": ts,
    },
    secrets: { sendgridSecret: "plain-hmac-secret-not-ecdsa-key" },
    nowMs,
  });
  assert.equal(badKey.ok, false);
  assert.equal(badKey.statusCode, 503);
  assert.equal(badKey.errorCode, "WEBHOOK_PUBLIC_KEY_INVALID");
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

test("verifyNewsletterWebhookRequest validates Brevo/SMTP gateway HMAC-SHA256 signatures with replay protection", () => {
  const secret = "test-gateway-hmac-secret-for-brevo";
  const nowMs = Date.parse("2026-12-25T10:00:00.000Z");
  const ts = String(Math.floor(nowMs / 1000));
  const rawBody = JSON.stringify({ event: "bounce", email: "reader@example.com" });
  const sig = signHmacWebhookPayload({ secret, timestamp: ts, rawBody });

  const valid = verifyNewsletterWebhookRequest({
    provider: "brevo",
    rawBody,
    headers: {
      "x-nowave-webhook-timestamp": ts,
      "x-nowave-webhook-signature": sig,
    },
    secrets: { brevoSecret: secret },
    nowMs,
  });
  assert.equal(valid.ok, true);

  const missing = verifyNewsletterWebhookRequest({
    provider: "brevo",
    rawBody,
    headers: {},
    secrets: { brevoSecret: secret },
    nowMs,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.statusCode, 401);
  assert.equal(missing.errorCode, "WEBHOOK_SIGNATURE_MISSING");
});
