/**
 * Which provider a deployment uses, and whether it could send at all.
 *
 * The capability is a fact the interface shows a visitor, so it has to be
 * honest in every state — and it has to stay free of credentials. Both are
 * asserted here, together with the rule that the switch is the operator's
 * decision and nothing else switches mail on.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { MAIL_NOT_READY_REASONS } from "../../application/mail-provider.ts";
import {
  resolveMailCapability,
  resolveMailFrom,
  resolveMailFromName,
  resolveMailProvider,
  resolveMailProviderEndpoint,
  resolveMailProviderKind,
  resolveMailProviderTimeoutMs,
} from "../mail/mail-provider-resolver.ts";

const BASE = { MAIL_ENABLED: "true", MAIL_FROM: "no-reply@example.test" } as NodeJS.ProcessEnv;

test("mail is off unless the operator turns it on", () => {
  const off = resolveMailCapability({} as NodeJS.ProcessEnv);
  assert.equal(off.enabled, false);
  assert.equal(off.ready, false);
  assert.equal(off.reason, MAIL_NOT_READY_REASONS.DISABLED);
  // A configured key is not consent: the switch is still the operator's.
  const configured = resolveMailCapability({
    MAIL_SENDGRID_API_KEY: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
  } as NodeJS.ProcessEnv);
  assert.equal(configured.enabled, false);
  assert.equal(configured.ready, false);
});

test("with no provider named, the SMTP relay is the one that is used", () => {
  assert.equal(resolveMailProviderKind({} as NodeJS.ProcessEnv), "smtp");
  assert.equal(resolveMailProviderKind({ MAIL_PROVIDER: "  smtp  " } as NodeJS.ProcessEnv), "smtp");
});

test("a provider this repository does not know is refused, not guessed", () => {
  assert.equal(resolveMailProviderKind({ MAIL_PROVIDER: "mailgun" } as NodeJS.ProcessEnv), null);
  assert.equal(resolveMailProviderKind({ MAIL_PROVIDER: "sendgrid " } as NodeJS.ProcessEnv), "sendgrid");
  // A vendor's name is not case-sensitive: this is an operator's configuration
  // value, not a visitor's input, and there is no reason to make the spelling
  // of a name a trap.
  assert.equal(resolveMailProviderKind({ MAIL_PROVIDER: "SendGrid" } as NodeJS.ProcessEnv), "sendgrid");
  const capability = resolveMailCapability({ ...BASE, MAIL_PROVIDER: "mailgun" });
  assert.equal(capability.enabled, true);
  assert.equal(capability.provider, null);
  assert.equal(capability.ready, false);
  assert.equal(capability.reason, MAIL_NOT_READY_REASONS.PROVIDER_UNSET);
});

test("a chosen provider with no key is not ready, and says which reason", () => {
  const capability = resolveMailCapability({ ...BASE, MAIL_PROVIDER: "sendgrid" });
  assert.equal(capability.enabled, true);
  assert.equal(capability.provider, "sendgrid");
  assert.equal(capability.ready, false);
  assert.equal(capability.reason, MAIL_NOT_READY_REASONS.PROVIDER_INCOMPLETE);
});

test("a chosen provider with a key and a sender is ready", () => {
  const capability = resolveMailCapability({
    ...BASE,
    MAIL_PROVIDER: "sendgrid",
    MAIL_SENDGRID_API_KEY: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
  });
  assert.equal(capability.enabled, true);
  assert.equal(capability.provider, "sendgrid");
  assert.equal(capability.ready, true);
  assert.equal(capability.reason, null);
});

test("a key without a sender is still not ready: a letter needs both", () => {
  const capability = resolveMailCapability({
    MAIL_ENABLED: "true",
    MAIL_PROVIDER: "resend",
    MAIL_RESEND_API_KEY: "re_abcdefghijklmnopqrstuv",
  });
  assert.equal(capability.ready, false);
  assert.equal(capability.reason, MAIL_NOT_READY_REASONS.PROVIDER_INCOMPLETE);
});

test("the SMTP relay is ready when the host and the sender are there", () => {
  const capability = resolveMailCapability({ ...BASE, MAIL_SMTP_HOST: "smtp.example.test" });
  assert.equal(capability.provider, "smtp");
  assert.equal(capability.ready, true);
  assert.equal(capability.reason, null);
  // A relay without a sender is not a relay.
  const noSender = resolveMailCapability({ MAIL_ENABLED: "true", MAIL_SMTP_HOST: "smtp.example.test" });
  assert.equal(noSender.ready, false);
});

test("the capability never carries a key, a host or an address", () => {
  const capability = resolveMailCapability({
    MAIL_ENABLED: "true",
    MAIL_PROVIDER: "brevo",
    MAIL_BREVO_API_KEY: "xkeysib-secret-value",
    MAIL_FROM: "no-reply@example.test",
    MAIL_SMTP_HOST: "smtp.example.test",
    MAIL_SMTP_PASSWORD: "relay-secret",
  });
  const rendered = JSON.stringify(capability);
  assert.ok(!rendered.includes("secret"), `the capability must not carry a secret: ${rendered}`);
  assert.ok(!rendered.includes("example.test"), `the capability must not carry an address: ${rendered}`);
  assert.ok(!rendered.includes("smtp."), `the capability must not carry a host: ${rendered}`);
});

test("the resolver builds the provider the deployment named", () => {
  const sendgrid = resolveMailProvider({
    ...BASE,
    MAIL_PROVIDER: "sendgrid",
    MAIL_SENDGRID_API_KEY: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
  });
  assert.equal(sendgrid?.kind, "sendgrid");
  const resend = resolveMailProvider({
    ...BASE,
    MAIL_PROVIDER: "resend",
    MAIL_RESEND_API_KEY: "re_abcdefghijklmnopqrstuv",
  });
  assert.equal(resend?.kind, "resend");
  const brevo = resolveMailProvider({
    ...BASE,
    MAIL_PROVIDER: "brevo",
    MAIL_BREVO_API_KEY: "xkeysib-0123456789abcdef",
  });
  assert.equal(brevo?.kind, "brevo");
});

test("no provider is built when mail is off, when the name is unknown, or when the key is missing", () => {
  assert.equal(resolveMailProvider({} as NodeJS.ProcessEnv), null);
  assert.equal(resolveMailProvider({ ...BASE, MAIL_PROVIDER: "mailgun" }), null);
  assert.equal(resolveMailProvider({ ...BASE, MAIL_PROVIDER: "sendgrid" }), null);
  // The SMTP relay is not an HTTP provider; the relay path has its own builder.
  assert.equal(resolveMailProvider({ ...BASE, MAIL_SMTP_HOST: "smtp.example.test" }), null);
});

test("a key that is not shaped like a key builds no provider rather than a broken one", () => {
  const provider = resolveMailProvider({
    ...BASE,
    MAIL_PROVIDER: "sendgrid",
    MAIL_SENDGRID_API_KEY: "obviously-not-a-key",
  });
  assert.equal(provider, null);
  // The capability still answers, and it says the configuration is incomplete.
  const capability = resolveMailCapability({
    ...BASE,
    MAIL_PROVIDER: "sendgrid",
    MAIL_SENDGRID_API_KEY: "obviously-not-a-key",
  });
  assert.equal(capability.ready, false);
  assert.equal(capability.reason, MAIL_NOT_READY_REASONS.PROVIDER_INCOMPLETE);
});

test("the sender and its name are read from the environment, trimmed", () => {
  assert.equal(resolveMailFrom({ MAIL_FROM: "  a@b.test  " } as NodeJS.ProcessEnv), "a@b.test");
  assert.equal(resolveMailFrom({} as NodeJS.ProcessEnv), "");
  assert.equal(resolveMailFromName({ MAIL_FROM_NAME: " No Wave " } as NodeJS.ProcessEnv), "No Wave");
  assert.equal(resolveMailFromName({ MAIL_FROM_NAME: "   " } as NodeJS.ProcessEnv), undefined);
});

test("an endpoint override must be an absolute https URL, or it is refused", () => {
  assert.equal(resolveMailProviderEndpoint({} as NodeJS.ProcessEnv), null);
  // The EU region is a real reason to set this.
  assert.equal(
    resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "https://api.eu.sendgrid.com/v3/mail/send" } as NodeJS.ProcessEnv),
    "https://api.eu.sendgrid.com/v3/mail/send",
  );
  // Plain HTTP would put the API key on the wire in the clear.
  assert.equal(resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "http://mail.example.test/send" } as NodeJS.ProcessEnv), null);
  // A local relay is the one exception: the traffic never leaves the machine.
  assert.equal(
    resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "http://127.0.0.1:8080/send" } as NodeJS.ProcessEnv),
    "http://127.0.0.1:8080/send",
  );
  assert.equal(
    resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "http://localhost:8080/send" } as NodeJS.ProcessEnv),
    "http://localhost:8080/send",
  );
  // A relative or malformed address would send the letter somewhere nobody intended.
  assert.equal(resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "/send" } as NodeJS.ProcessEnv), null);
  assert.equal(resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "not a url" } as NodeJS.ProcessEnv), null);
  // Credentials in the URL are refused: the key belongs in a header.
  assert.equal(resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "https://user:pass@mail.example.test/send" } as NodeJS.ProcessEnv), null);
  // A query string would be a place for a secret to hide.
  assert.equal(resolveMailProviderEndpoint({ MAIL_PROVIDER_ENDPOINT: "https://mail.example.test/send?key=secret" } as NodeJS.ProcessEnv), null);
});

test("a timeout that is not a whole number of milliseconds is ignored, not passed on", () => {
  assert.equal(resolveMailProviderTimeoutMs({} as NodeJS.ProcessEnv), undefined);
  assert.equal(resolveMailProviderTimeoutMs({ MAIL_PROVIDER_TIMEOUT_MS: "abc" } as NodeJS.ProcessEnv), undefined);
  assert.equal(resolveMailProviderTimeoutMs({ MAIL_PROVIDER_TIMEOUT_MS: "0" } as NodeJS.ProcessEnv), undefined);
  assert.equal(resolveMailProviderTimeoutMs({ MAIL_PROVIDER_TIMEOUT_MS: "5000" } as NodeJS.ProcessEnv), 5000);
  // Capped: a typo must not become an unbounded wait.
  assert.equal(resolveMailProviderTimeoutMs({ MAIL_PROVIDER_TIMEOUT_MS: "999999" } as NodeJS.ProcessEnv), 60_000);
});
