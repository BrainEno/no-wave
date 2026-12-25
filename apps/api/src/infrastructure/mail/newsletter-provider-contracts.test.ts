/**
 * Provider contract tests for Newsletter RFC 8058 + HTML/plain-text delivery.
 *
 * Verifies all four real provider adapters (`smtp`, `resend`, `sendgrid`,
 * `brevo`) through both direct `MailProvider.send()` and
 * `createMailProviderNewsletterTransport()` using injected fetch / local TCP
 * SMTP test servers — NO live external network calls.
 */

import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { MailProviderError } from "../../application/mail-provider.ts";
import {
  buildRfc8058Headers,
  createMailProviderNewsletterTransport,
  createUnconfiguredNewsletterTransport,
} from "../../application/newsletter-mail-transport.ts";
import { createBrevoProvider } from "./brevo-provider.ts";
import { createResendProvider } from "./resend-provider.ts";
import { createSendGridProvider } from "./sendgrid-provider.ts";
import { createSmtpMailProvider } from "./smtp-provider.ts";

const UNSUB_URL = "https://nowave.example/api/v1/newsletter/unsubscribe?token=opaque-token-123";

const SAMPLE_MESSAGE = {
  to: "reader@example.com",
  subject: "No Wave Issue #12",
  text: "Plain-text essay preview.",
  html: "<p><strong>HTML</strong> essay preview.</p>",
  idempotencyKey: "nl-cmp-12-sub-99",
  listUnsubscribeUrl: UNSUB_URL,
  listUnsubscribePost: "List-Unsubscribe=One-Click" as const,
};

test("Resend adapter sends HTML, plain text, RFC 8058 headers, and HTTP Idempotency-Key", async () => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};

  const provider = createResendProvider({
    apiKey: "re_test_secret_1234567890",
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "re_msg_001" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  const transport = createMailProviderNewsletterTransport({
    provider,
    from: "dispatch@nowave.example",
    fromName: "No Wave",
  });
  const receipt = await transport.send(SAMPLE_MESSAGE);

  assert.equal(receipt.provider, "resend");
  assert.equal(receipt.messageId, "re_msg_001");
  assert.equal(receipt.status, "accepted");
  assert.equal(capturedUrl, "https://api.resend.com/emails");
  assert.equal(capturedHeaders["Idempotency-Key"], SAMPLE_MESSAGE.idempotencyKey);
  assert.equal(capturedBody.html, SAMPLE_MESSAGE.html);
  assert.equal(typeof capturedBody.text, "string");
  assert.ok((capturedBody.text as string).includes(SAMPLE_MESSAGE.text));
  assert.deepEqual(capturedBody.headers, {
    "List-Unsubscribe": `<${UNSUB_URL}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
});

test("SendGrid adapter sends text/plain + text/html content, RFC 8058 headers, and custom_args idempotency", async () => {
  let capturedBody: Record<string, unknown> = {};

  const provider = createSendGridProvider({
    apiKey: "SG.test_key_part_one.test_key_part_two",
    fetchImpl: async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(null, {
        status: 202,
        headers: { "x-message-id": "sg_msg_002" },
      });
    },
  });

  const transport = createMailProviderNewsletterTransport({
    provider,
    from: "dispatch@nowave.example",
    fromName: "No Wave",
  });
  const receipt = await transport.send(SAMPLE_MESSAGE);

  assert.equal(receipt.provider, "sendgrid");
  assert.ok(receipt.messageId.startsWith("sendgrid:"));
  const content = capturedBody.content as Array<{ type: string; value: string }>;
  assert.equal(content.length, 2);
  assert.equal(content[0]?.type, "text/plain");
  assert.ok(content[0]?.value.includes(SAMPLE_MESSAGE.text));
  assert.equal(content[1]?.type, "text/html");
  assert.equal(content[1]?.value, SAMPLE_MESSAGE.html);
  assert.deepEqual(capturedBody.headers, {
    "List-Unsubscribe": `<${UNSUB_URL}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
  assert.deepEqual(capturedBody.custom_args, {
    idempotency_key: SAMPLE_MESSAGE.idempotencyKey,
  });
});

test("Brevo adapter sends textContent + htmlContent, RFC 8058 headers, and X-NoWave-Idempotency-Key", async () => {
  let capturedBody: Record<string, unknown> = {};

  const provider = createBrevoProvider({
    apiKey: "xkeysib-test-brevo-secret",
    fetchImpl: async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ messageId: "<brevo_003@smtp-relay.mailin.fr>" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    },
  });

  const transport = createMailProviderNewsletterTransport({
    provider,
    from: "dispatch@nowave.example",
    fromName: "No Wave",
  });
  const receipt = await transport.send(SAMPLE_MESSAGE);

  assert.equal(receipt.provider, "brevo");
  assert.equal(receipt.messageId, "<brevo_003@smtp-relay.mailin.fr>");
  assert.equal(capturedBody.htmlContent, SAMPLE_MESSAGE.html);
  assert.equal(typeof capturedBody.textContent, "string");
  assert.ok((capturedBody.textContent as string).includes(SAMPLE_MESSAGE.text));
  assert.deepEqual(capturedBody.headers, {
    "List-Unsubscribe": `<${UNSUB_URL}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    "X-NoWave-Idempotency-Key": SAMPLE_MESSAGE.idempotencyKey,
  });
});

test("SMTP adapter transmits multipart/alternative (plain + HTML) and RFC 8058 headers over wire", async () => {
  let capturedWireData = "";
  const server = net.createServer((socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 localhost ESMTP test\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (inData) {
        const endMarker = "\r\n.\r\n";
        const idx = buffer.indexOf(endMarker);
        if (idx !== -1) {
          capturedWireData = buffer.slice(0, idx);
          inData = false;
          buffer = buffer.slice(idx + endMarker.length);
          socket.write("250 2.0.0 Ok: queued as smtp-test-004\r\n");
        }
        return;
      }
      while (buffer.includes("\r\n")) {
        const idx = buffer.indexOf("\r\n");
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
          socket.write("250-localhost\r\n250 SIZE 10485760\r\n");
        } else if (upper.startsWith("MAIL FROM:") || upper.startsWith("RCPT TO:")) {
          socket.write("250 2.1.0 Ok\r\n");
        } else if (upper === "DATA") {
          inData = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
          break;
        } else if (upper === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const provider = createSmtpMailProvider({
      config: {
        host: "127.0.0.1",
        port: address.port,
        security: "none",
        timeoutMs: 5_000,
      },
    });
    const transport = createMailProviderNewsletterTransport({
      provider,
      from: "dispatch@nowave.example",
      fromName: "No Wave",
    });
    const receipt = await transport.send(SAMPLE_MESSAGE);

    assert.equal(receipt.provider, "smtp");
    assert.equal(receipt.status, "accepted");
    assert.ok(capturedWireData.includes(`List-Unsubscribe: <${UNSUB_URL}>`));
    assert.ok(capturedWireData.includes("List-Unsubscribe-Post: List-Unsubscribe=One-Click"));
    assert.ok(capturedWireData.includes('Content-Type: multipart/alternative; boundary="'));
    assert.ok(capturedWireData.includes("Content-Type: text/plain; charset=utf-8"));
    assert.ok(capturedWireData.includes("Content-Type: text/html; charset=utf-8"));
    assert.ok(
      capturedWireData.includes(Buffer.from(SAMPLE_MESSAGE.html, "utf8").toString("base64")),
      "HTML part should be transmitted in multipart/alternative body",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Provider error classification separates retryable 429/5xx from non-retryable 401 and never leaks API key", async () => {
  const secretKey = "re_super_secret_do_not_leak_999";
  const provider429 = createResendProvider({
    apiKey: secretKey,
    fetchImpl: async () => new Response(`rate limited for ${secretKey}`, { status: 429 }),
  });

  await assert.rejects(
    () =>
      provider429.send({
        to: "reader@example.com",
        from: "dispatch@nowave.example",
        subject: "Test",
        text: "Hello",
      }),
    (err: unknown) => {
      assert.ok(err instanceof MailProviderError);
      assert.equal(err.code, "MAIL_PROVIDER_RATE_LIMITED");
      assert.equal(err.retryable, true);
      assert.equal(err.message.includes(secretKey), false);
      return true;
    },
  );

  const provider401 = createResendProvider({
    apiKey: secretKey,
    fetchImpl: async () => new Response(`unauthorized ${secretKey}`, { status: 401 }),
  });

  await assert.rejects(
    () =>
      provider401.send({
        to: "reader@example.com",
        from: "dispatch@nowave.example",
        subject: "Test",
        text: "Hello",
      }),
    (err: unknown) => {
      assert.ok(err instanceof MailProviderError);
      assert.equal(err.code, "MAIL_PROVIDER_UNAUTHORIZED");
      assert.equal(err.retryable, false);
      assert.equal(err.message.includes(secretKey), false);
      return true;
    },
  );
});

test("Header sanitization rejects CRLF header injection and unconfigured transport fails closed", async () => {
  const provider = createResendProvider({
    apiKey: "re_test_secret_1234567890",
    fetchImpl: async () => new Response(JSON.stringify({ id: "should_not_run" }), { status: 200 }),
  });

  await assert.rejects(
    () =>
      provider.send({
        to: "reader@example.com",
        from: "dispatch@nowave.example",
        subject: "Test",
        text: "Hello",
        headers: {
          "List-Unsubscribe": "<https://nowave.example/u>\r\nBcc: attacker@evil.example",
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof MailProviderError);
      assert.equal(err.code, "MAIL_PROVIDER_REJECTED");
      assert.equal(err.retryable, false);
      return true;
    },
  );

  assert.equal(buildRfc8058Headers(undefined), undefined);

  const unconfigured = createUnconfiguredNewsletterTransport("MAIL_PROVIDER_NOT_CONFIGURED");
  assert.equal(unconfigured.isProductionReady, false);
  await assert.rejects(
    () => unconfigured.send(SAMPLE_MESSAGE),
    (err: unknown) => err instanceof MailProviderError && err.code === "MAIL_PROVIDER_NOT_CONFIGURED",
  );
});
