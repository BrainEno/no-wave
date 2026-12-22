/**
 * The account-mail capability, as the UI reads it.
 *
 * The interface's promise is the thing under test: it may offer a recovery
 * form only when a letter would actually be sent. An answer it cannot
 * understand must never be read as "yes".
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIL_NOT_READY_REASONS,
  MAIL_PROVIDERS,
  canSendMail,
  disabledMailCapability,
  mailBlockReason,
  mailProviderLabel,
  readMailCapability,
} from "./mail-capability.ts";
import { MAIL_STATE_COPY, mailFormError, mailStateCopy } from "./mail-capability-copy.ts";

test("a capability is read only when it has the expected shape", () => {
  const capability = readMailCapability({ enabled: true, provider: "sendgrid", ready: true, reason: null });
  assert.deepEqual(capability, { enabled: true, provider: "sendgrid", ready: true, reason: null });
  // The envelope form the API uses is read too.
  assert.deepEqual(
    readMailCapability({ data: { enabled: false, provider: null, ready: false, reason: "MAIL_DISABLED" } }),
    { enabled: false, provider: null, ready: false, reason: "MAIL_DISABLED" },
  );
});

test("an answer that cannot be understood is no answer", () => {
  for (const payload of [
    null,
    undefined,
    "text",
    42,
    {},
    { enabled: true },
    { ready: true },
    { enabled: "yes", ready: true },
    { enabled: true, ready: "no" },
    [],
  ]) {
    assert.equal(readMailCapability(payload), null, `${JSON.stringify(payload)} must not be read as a capability`);
  }
});

test("a provider name that is not one this service knows is not carried through", () => {
  const capability = readMailCapability({ enabled: true, provider: "mailgun", ready: true, reason: null });
  assert.equal(capability?.provider, null);
  // And a reason that is not one of the three is dropped rather than shown.
  const odd = readMailCapability({ enabled: true, provider: "smtp", ready: false, reason: "SOMETHING_ELSE" });
  assert.equal(odd?.reason, null);
});

test("a letter is offered only when one would be sent", () => {
  assert.equal(canSendMail({ enabled: true, provider: "sendgrid", ready: true, reason: null }), true);
  // On but not ready is the state that used to produce a promise the
  // deployment could not keep.
  assert.equal(canSendMail({ enabled: true, provider: "sendgrid", ready: false, reason: "MAIL_PROVIDER_INCOMPLETE" }), false);
  assert.equal(canSendMail(disabledMailCapability()), false);
  // An unknown capability is not a reason to offer anything.
  assert.equal(canSendMail(null), false);
  assert.equal(canSendMail(undefined), false);
});

test("the reason a form is withheld is the one that explains it", () => {
  assert.equal(mailBlockReason({ enabled: true, provider: "sendgrid", ready: true, reason: null }), null);
  assert.equal(mailBlockReason(disabledMailCapability()), "MAIL_DISABLED");
  assert.equal(mailBlockReason({ enabled: true, provider: "sendgrid", ready: false, reason: "MAIL_PROVIDER_INCOMPLETE" }), "MAIL_PROVIDER_INCOMPLETE");
  // On but with no reason given is still "on but not configured".
  assert.equal(mailBlockReason({ enabled: true, provider: null, ready: false, reason: null }), "MAIL_PROVIDER_INCOMPLETE");
  // An unknown capability is treated as off.
  assert.equal(mailBlockReason(null), "MAIL_DISABLED");
});

test("every reason has its own wording, in both languages", () => {
  for (const reason of MAIL_NOT_READY_REASONS) {
    const copy = mailStateCopy(reason);
    assert.ok(copy.title.length > 0, `${reason} needs a title`);
    assert.ok(copy.titleEn.length > 0, `${reason} needs an English title`);
    assert.ok(copy.body.length > 0, `${reason} needs a body`);
    assert.ok(copy.bodyEn.length > 0, `${reason} needs an English body`);
    // The reassurance is deliberate: an address that is not verified loses
    // nothing, and a site that cannot mail today is not a broken account.
    assert.match(copy.body, /未验证邮箱也可以登录/, `${reason} must reassure in Chinese`);
    assert.match(copy.bodyEn, /unverified address can sign in/, `${reason} must reassure in English`);
  }
  // The three wordings are not the same sentence.
  const titles = new Set(Object.values(MAIL_STATE_COPY).map((copy) => copy.title));
  assert.equal(titles.size, MAIL_NOT_READY_REASONS.length);
});

test("an unknown reason falls back to the safest wording", () => {
  assert.equal(mailStateCopy(null).title, MAIL_STATE_COPY.MAIL_DISABLED.title);
  assert.equal(mailStateCopy("SOMETHING_ELSE" as never).title, MAIL_STATE_COPY.MAIL_DISABLED.title);
});

test("the provider's display name is the one people know it by", () => {
  assert.equal(mailProviderLabel({ enabled: true, provider: "sendgrid", ready: true, reason: null }), "SendGrid");
  assert.equal(mailProviderLabel({ enabled: true, provider: "resend", ready: true, reason: null }), "Resend");
  assert.equal(mailProviderLabel({ enabled: true, provider: "brevo", ready: true, reason: null }), "Brevo");
  assert.equal(mailProviderLabel({ enabled: true, provider: "smtp", ready: true, reason: null }), "SMTP");
  assert.equal(mailProviderLabel(disabledMailCapability()), null);
  assert.equal(mailProviderLabel(null), null);
});

test("the provider list is the one this service implements", () => {
  assert.deepEqual([...MAIL_PROVIDERS], ["smtp", "sendgrid", "resend", "brevo"]);
});

/**
 * The two refusals the API can make, and the two sentences that go with them.
 *
 * "This site will never mail" and "this site is not set up to mail yet" are
 * different facts about the deployment, and the advice differs: one is final,
 * the other may be fixed in a minute. A client that collapses them into one
 * sentence tells the visitor something the API did not say.
 */
test("the form error names the reason the API gave, in the visitor's language", () => {
  const disabledZh = mailFormError("MAIL_DISABLED", "zh-CN");
  const notReadyZh = mailFormError("MAIL_PROVIDER_NOT_READY", "zh-CN");
  assert.notEqual(disabledZh, notReadyZh, "two reasons must not share one sentence");
  assert.match(disabledZh, /没有启用邮件功能/);
  assert.match(notReadyZh, /还没有配置完成/);

  // The same two facts, in English.
  assert.match(mailFormError("MAIL_DISABLED", "en"), /has not enabled account mail/);
  assert.match(mailFormError("MAIL_PROVIDER_NOT_READY", "en"), /not configured yet/);

  // An unknown code is treated as the switched-off one: an answer the client
  // does not understand must not read as a different fact.
  assert.equal(mailFormError("SOMETHING_ELSE", "en"), mailFormError("MAIL_DISABLED", "en"));
  assert.equal(mailFormError(null, "en"), mailFormError("MAIL_DISABLED", "en"));
});
