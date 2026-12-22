/**
 * The bridge between the provider contract and the application's mail port.
 *
 * What matters here is not that a letter arrives — the providers' own tests
 * cover that — but that the **port** keeps its promises: the link goes on a
 * line of its own, a failure names the kind of letter and not the person, and
 * a switched-off deployment never looks like it sent something.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { MailProviderError, type MailProvider, type OutboundMail } from "./mail-provider.ts";
import { createProviderMailer, describeProviderFailure } from "./mail-provider-mailer.ts";
import { isMailEnabled } from "./mail-switch.ts";

/** A provider that records what it was asked to send. */
function recordingProvider(receipt: { provider: "sendgrid"; messageId: string | null } = { provider: "sendgrid", messageId: "m1" }): {
  provider: MailProvider;
  sent: OutboundMail[];
} {
  const sent: OutboundMail[] = [];
  return {
    sent,
    provider: {
      kind: "sendgrid",
      async send(message: OutboundMail) {
        sent.push(message);
        return receipt;
      },
    },
  };
}

test("the switch is off unless the operator turns it on", () => {
  assert.equal(isMailEnabled({} as NodeJS.ProcessEnv), false);
  assert.equal(isMailEnabled({ MAIL_ENABLED: "true" } as NodeJS.ProcessEnv), true);
  assert.equal(isMailEnabled({ MAIL_ENABLED: "yes" } as NodeJS.ProcessEnv), true);
  // A typo must not switch mail on.
  assert.equal(isMailEnabled({ MAIL_ENABLED: "trueish" } as NodeJS.ProcessEnv), false);
});

test("the link goes on its own line, because the link is the mail", async () => {
  const { provider, sent } = recordingProvider();
  const mailer = createProviderMailer({ provider, sender: { from: "no-reply@example.test", fromName: "No Wave" } });
  await mailer.send({
    to: "reader@example.test",
    purpose: "password_reset",
    subject: "重置你的密码",
    text: "我们收到了重置密码的请求。",
    link: "https://example.test/reset-password?token=abc",
  });
  assert.equal(sent.length, 1);
  const lines = sent[0]!.text.split("\n");
  assert.equal(lines[lines.length - 1], "https://example.test/reset-password?token=abc");
  assert.ok(sent[0]!.text.includes("我们收到了重置密码的请求。"));
});

test("the provider receives the sender, the recipient, the subject and the body", async () => {
  const { provider, sent } = recordingProvider();
  const mailer = createProviderMailer({ provider, sender: { from: "no-reply@example.test", fromName: "No Wave" } });
  await mailer.send({
    to: "reader@example.test",
    purpose: "email_verification",
    subject: "确认你的邮箱",
    text: "请打开下面的链接。",
    link: "https://example.test/verify-email?token=abc",
  });
  assert.equal(sent[0]!.to, "reader@example.test");
  assert.equal(sent[0]!.from, "no-reply@example.test");
  assert.equal(sent[0]!.fromName, "No Wave");
  assert.equal(sent[0]!.subject, "确认你的邮箱");
});

test("a provider failure names the kind of letter and never the recipient", async () => {
  const provider: MailProvider = {
    kind: "sendgrid",
    async send() { throw new MailProviderError("MAIL_PROVIDER_UNAUTHORIZED", "The mail provider refused the configured credentials.", false); },
  };
  const mailer = createProviderMailer({ provider, sender: { from: "no-reply@example.test" } });
  await assert.rejects(
    () => mailer.send({
      to: "reader@example.test",
      purpose: "password_reset",
      subject: "重置你的密码",
      text: "正文",
      link: "https://example.test/reset-password?token=abc",
    }),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_UNAUTHORIZED");
      assert.equal(error.retryable, false);
      assert.ok(error.message.includes("password reset"));
      // The address is not in the failure, and neither is the link.
      assert.ok(!error.message.includes("reader@example.test"));
      assert.ok(!error.message.includes("token=abc"));
      return true;
    },
  );
});

test("a failure that is not ours becomes a generic one, because its message may carry the letter", () => {
  const described = describeProviderFailure(new Error("failed for reader@example.test with https://x.test/t"), {
    to: "reader@example.test",
    purpose: "email_verification",
    subject: "确认你的邮箱",
    text: "正文",
    link: "https://example.test/verify-email?token=abc",
  });
  assert.ok(described instanceof MailProviderError);
  assert.equal(described.code, "MAIL_PROVIDER_FAILED");
  assert.ok(!described.message.includes("reader@example.test"));
  assert.ok(!described.message.includes("x.test"));
});

test("a failure that is not ours is still worth another attempt", () => {
  const described = describeProviderFailure("a string, not an error", {
    to: "reader@example.test",
    purpose: "account_deactivated",
    subject: "你的账号已停用",
    text: "正文",
    link: "https://example.test/sign-in",
  });
  assert.ok(described instanceof MailProviderError);
  assert.equal(described.retryable, true);
});

test("a mailer without a provider or a sender is a programming mistake, caught at build time", () => {
  assert.throws(() => createProviderMailer({ provider: null as unknown as MailProvider, sender: { from: "a@b.test" } }), TypeError);
  assert.throws(() => createProviderMailer({ provider: recordingProvider().provider, sender: { from: "  " } }), TypeError);
});
