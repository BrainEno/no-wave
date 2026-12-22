/**
 * `GET /api/v1/mail` — what the deployment can do about account mail.
 *
 * The endpoint exists so the Web tier can tell a visitor the truth before a
 * letter is promised. These assertions are about that truth: the states are
 * distinct, the answer carries no credential, and it is public.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { withServer } from "./test-support/rest-server-harness.ts";

const SENDGRID_KEY = "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv";

/** The capability endpoint's answer, as the browser would see it. */
async function capability(baseUrl: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}/api/v1/mail`);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

test("with mail off, the capability says off and names no provider", async () => {
  await withServer(async (baseUrl) => {
    const answer = await capability(baseUrl);
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body, { data: { enabled: false, provider: null, ready: false, reason: "MAIL_DISABLED" } });
  }, { env: { MAIL_ENABLED: "" } as NodeJS.ProcessEnv });
});

test("with mail on but no provider configured, the capability says the provider is unset", async () => {
  await withServer(async (baseUrl) => {
    const answer = await capability(baseUrl);
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body, {
      data: { enabled: true, provider: "smtp", ready: false, reason: "MAIL_PROVIDER_INCOMPLETE" },
    });
  }, { env: { MAIL_ENABLED: "true" } as NodeJS.ProcessEnv });
});

test("a configured SMTP relay is ready", async () => {
  await withServer(async (baseUrl) => {
    const answer = await capability(baseUrl);
    assert.deepEqual(answer.body, {
      data: { enabled: true, provider: "smtp", ready: true, reason: null },
    });
  }, {
    env: {
      MAIL_ENABLED: "true",
      MAIL_SMTP_HOST: "smtp.example.test",
      MAIL_FROM: "no-reply@example.test",
    } as NodeJS.ProcessEnv,
  });
});

test("a configured HTTP provider is ready, and its name is the only thing revealed", async () => {
  await withServer(async (baseUrl) => {
    const answer = await capability(baseUrl);
    assert.deepEqual(answer.body, {
      data: { enabled: true, provider: "sendgrid", ready: true, reason: null },
    });
    // The provider's **name** is not a credential; the key never appears.
    const rendered = JSON.stringify(answer.body);
    assert.ok(!rendered.includes(SENDGRID_KEY));
    assert.ok(!rendered.includes("SG."));
    assert.ok(!rendered.includes("no-reply@example.test"));
  }, {
    env: {
      MAIL_ENABLED: "true",
      MAIL_PROVIDER: "sendgrid",
      MAIL_SENDGRID_API_KEY: SENDGRID_KEY,
      MAIL_FROM: "no-reply@example.test",
      MAIL_FROM_NAME: "No Wave",
    } as NodeJS.ProcessEnv,
  });
});

test("a provider this service does not know is reported as unset, not guessed", async () => {
  await withServer(async (baseUrl) => {
    const answer = await capability(baseUrl);
    assert.deepEqual(answer.body, {
      data: { enabled: true, provider: null, ready: false, reason: "MAIL_PROVIDER_UNSET" },
    });
  }, {
    env: {
      MAIL_ENABLED: "true",
      MAIL_PROVIDER: "mailgun",
      MAIL_FROM: "no-reply@example.test",
    } as NodeJS.ProcessEnv,
  });
});

test("the capability needs no session and no Origin", async () => {
  await withServer(async (baseUrl) => {
    // No `Authorization` header and no `Origin`: a visitor who has never
    // signed in still has to be able to learn that no letter will arrive.
    const response = await fetch(`${baseUrl}/api/v1/mail`, { method: "GET" });
    assert.equal(response.status, 200);
    const body = await response.json() as { data: { ready: boolean } };
    assert.equal(typeof body.data.ready, "boolean");
  }, { env: { MAIL_ENABLED: "true" } as NodeJS.ProcessEnv });
});
