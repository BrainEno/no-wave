import assert from "node:assert/strict";
import test from "node:test";
import { openIdentityMailLink, sealIdentityMailLink } from "./identity-mail-link.ts";

const env = { AUTH_JWT_SECRET: "fixture-secret-for-identity-mail-32-bytes" };
const context = { purpose: "password_reset" as const, tokenHash: "a".repeat(64) };
const link = "https://no-wave.example/reset-password?token=canonical-token-value";

test("queued identity links are authenticated ciphertext and open only with their purpose and token digest", () => {
  const first = sealIdentityMailLink({ ...context, link, env });
  const second = sealIdentityMailLink({ ...context, link, env });
  assert.notEqual(first, second, "each outbox envelope uses an independent nonce");
  assert.ok(!first.includes("canonical-token-value"));
  assert.equal(openIdentityMailLink({ ...context, encryptedLink: first, env }), link);
  assert.throws(() => openIdentityMailLink({ ...context, encryptedLink: first, env: { AUTH_JWT_SECRET: "a-different-secret-with-32-bytes" } }), /could not be authenticated/);
  assert.throws(() => openIdentityMailLink({ ...context, purpose: "email_verification", encryptedLink: first, env }), /could not be authenticated/);
  assert.throws(() => openIdentityMailLink({ ...context, tokenHash: "b".repeat(64), encryptedLink: first, env }), /could not be authenticated/);
});

test("malformed and tampered outbox ciphertext fails closed", () => {
  const encryptedLink = sealIdentityMailLink({ ...context, link, env });
  const [version, iv, tag, body] = encryptedLink.split(".");
  assert.throws(() => openIdentityMailLink({ ...context, encryptedLink: "v2." + iv + "." + tag + "." + body, env }), /malformed/);
  assert.throws(() => openIdentityMailLink({ ...context, encryptedLink: `${version}.${iv}.${tag}.!!!!`, env }), /malformed/);
  const changed = (body?.[0] === "A" ? "B" : "A") + (body?.slice(1) ?? "");
  assert.throws(() => openIdentityMailLink({ ...context, encryptedLink: `${version}.${iv}.${tag}.${changed}`, env }), /could not be authenticated/);
  assert.throws(() => sealIdentityMailLink({ ...context, link: "x".repeat(4097), env }), /malformed/);
  assert.throws(() => sealIdentityMailLink({ ...context, link, env: {} }), /AUTH_JWT_SECRET/);
});
