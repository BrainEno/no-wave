/**
 * The provider contract, and the three HTTP providers that implement it.
 *
 * What is asserted here is the part that must not differ between providers:
 * what a failure means, what a letter looks like on the wire, and what never
 * appears in an error. A provider that accepted a malformed key, or that put a
 * recipient address into a log line, would pass a happy-path test and fail
 * this one.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIL_PROVIDER_KINDS,
  MailProviderError,
  isMailProviderKind,
  type OutboundMail,
} from "../../application/mail-provider.ts";
import {
  assertMailAccepted,
  isPlausibleMailAddress,
  parseJson,
  readProviderErrorDetail,
  readProviderMessageId,
} from "../mail/mail-http.ts";
import { buildSendGridBody, createSendGridProvider, isSendGridApiKey } from "../mail/sendgrid-provider.ts";
import { buildResendBody, buildResendFrom, createResendProvider, isResendApiKey } from "../mail/resend-provider.ts";
import { BREVO_ENDPOINT, buildBrevoBody, createBrevoProvider, isBrevoKeyStyle } from "../mail/brevo-provider.ts";

const LETTER: OutboundMail = {
  to: "reader@example.test",
  from: "no-reply@example.test",
  fromName: "No Wave",
  subject: "重置你的密码",
  text: "打开下面的链接重置密码。\nhttps://example.test/reset-password?token=abc",
};

/** A `fetch` stand-in that answers with one canned response. */
function stubFetch(status: number, body: unknown, headers: Record<string, string> = {}): typeof fetch {
  return (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })) as typeof fetch;
}

/** A `fetch` stand-in that records the request it was given. */
function recordingFetch(status: number, body: unknown): { fetchImpl: typeof fetch; seen: { url: string; init: RequestInit }[] } {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

test("the provider list is the one this repository implements", () => {
  assert.deepEqual([...MAIL_PROVIDER_KINDS], ["smtp", "sendgrid", "resend", "brevo"]);
  for (const kind of MAIL_PROVIDER_KINDS) assert.equal(isMailProviderKind(kind), true, `${kind} must be a provider`);
  // A name outside the list is refused rather than guessed: a typo in the
  // configuration must not become a delivery that never happens.
  for (const value of ["SendGrid", "sendgrid ", "mailgun", "", null, 42, undefined]) {
    assert.equal(isMailProviderKind(value), false, `${JSON.stringify(value)} must not be a provider`);
  }
});

test("a key that is not shaped like a key is a configuration mistake, caught locally", () => {
  assert.equal(isSendGridApiKey("SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv"), true);
  assert.equal(isSendGridApiKey("SG.short.short"), false);
  assert.equal(isSendGridApiKey("not-a-key"), false);
  assert.equal(isResendApiKey("re_abcdefghijklmnopqrstuv"), true);
  assert.equal(isResendApiKey("re_short"), false);
  assert.equal(isResendApiKey("SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv"), false);
  assert.equal(isBrevoKeyStyle("api-key"), true);
  assert.equal(isBrevoKeyStyle("bearer"), true);
  assert.equal(isBrevoKeyStyle("basic"), false);
});

test("SendGrid builds the request its API documents", () => {
  const body = buildSendGridBody(LETTER);
  // The personalisation and the recipient are the same address: SendGrid
  // refuses a request whose two lists disagree.
  assert.deepEqual(body.personalizations, [{ to: [{ email: LETTER.to, name: LETTER.fromName }] }]);
  assert.deepEqual(body.from, { email: LETTER.from, name: LETTER.fromName });
  assert.equal(body.subject, LETTER.subject);
  assert.deepEqual(body.content, [{ type: "text/plain", value: LETTER.text }]);
});

test("Resend puts the recipient in the body and the sender in one string", () => {
  assert.equal(buildResendFrom(LETTER), "No Wave <no-reply@example.test>");
  // A name with a bracket would break the format, so it is stripped.
  assert.equal(buildResendFrom({ ...LETTER, fromName: "a<b>c" }), "a b c <no-reply@example.test>");
  // No name at all means the bare address, not an empty pair of brackets.
  assert.equal(buildResendFrom({ ...LETTER, fromName: undefined }), LETTER.from);
  const body = buildResendBody(LETTER);
  assert.deepEqual(body.to, [LETTER.to]);
  assert.equal(body.text, LETTER.text);
});

test("Brevo uses its own field names and takes the sender's name separately", () => {
  const body = buildBrevoBody(LETTER);
  assert.deepEqual(body.sender, { name: "No Wave", email: LETTER.from });
  assert.deepEqual(body.to, [{ email: LETTER.to }]);
  assert.deepEqual(body.text, { content: LETTER.text });
  // No name configured means no `name` field, not an empty one.
  const unnamed = buildBrevoBody({ ...LETTER, fromName: undefined });
  assert.equal((unnamed.sender as Record<string, unknown>).name, undefined);
});

test("a provider sends its key as a credential and never in the letter", async () => {
  const { fetchImpl, seen } = recordingFetch(202, { id: "msg-1" });
  const provider = createSendGridProvider({
    apiKey: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
    fetchImpl,
  });
  const receipt = await provider.send(LETTER);
  assert.equal(receipt.provider, "sendgrid");
  assert.equal(receipt.messageId, "msg-1");
  assert.equal(seen.length, 1);
  const headers = seen[0]!.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv");
  // The key is in the header and nowhere else: not in the URL, not in the body.
  assert.ok(!String(seen[0]!.init.body).includes("SG."));
  assert.ok(!seen[0]!.url.includes("SG."));
});

test("Brevo presents its key the way the deployment configured it", async () => {
  const { fetchImpl, seen } = recordingFetch(201, { messageId: "brevo-1" });
  const provider = createBrevoProvider({
    apiKey: "xkeysib-0123456789abcdef",
    keyStyle: "api-key",
    endpoint: BREVO_ENDPOINT,
    fetchImpl,
  });
  const receipt = await provider.send(LETTER);
  assert.equal(receipt.provider, "brevo");
  assert.equal(receipt.messageId, "brevo-1");
  const headers = seen[0]!.init.headers as Record<string, string>;
  assert.equal(headers["api-key"], "xkeysib-0123456789abcdef");
  assert.equal(headers.authorization, undefined);
});

test("a provider that is refused says so, and the refusal is not worth retrying", async () => {
  const provider = createResendProvider({ apiKey: "re_abcdefghijklmnopqrstuv", fetchImpl: stubFetch(401, { message: "bad key" }) });
  await assert.rejects(
    () => provider.send(LETTER),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_UNAUTHORIZED");
      // Retrying a rejected key only delays the operator finding out.
      assert.equal(error.retryable, false);
      return true;
    },
  );
});

test("a rate limit is worth another attempt", async () => {
  const provider = createSendGridProvider({
    apiKey: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
    fetchImpl: stubFetch(429, { error: "too many" }),
  });
  await assert.rejects(
    () => provider.send(LETTER),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_RATE_LIMITED");
      assert.equal(error.retryable, true);
      return true;
    },
  );
});

test("a provider that is down is worth another attempt, and a refused request is not", async () => {
  const server = createSendGridProvider({
    apiKey: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
    fetchImpl: stubFetch(503, { error: "unavailable" }),
  });
  await assert.rejects(
    () => server.send(LETTER),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_SERVER_ERROR");
      assert.equal(error.retryable, true);
      return true;
    },
  );
  const rejected = createSendGridProvider({
    apiKey: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
    fetchImpl: stubFetch(400, { error: "bad request" }),
  });
  await assert.rejects(
    () => rejected.send(LETTER),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_REJECTED");
      assert.equal(error.retryable, false);
      return true;
    },
  );
});

test("a provider that cannot be reached is a failure, never a silent success", async () => {
  const provider = createSendGridProvider({
    apiKey: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
    fetchImpl: (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch,
  });
  await assert.rejects(
    () => provider.send(LETTER),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_UNREACHABLE");
      assert.equal(error.retryable, true);
      // The cause is not in the message: it could carry the URL with the key.
      assert.ok(!error.message.includes("ECONNREFUSED"));
      return true;
    },
  );
});

test("a provider that times out is a failure, and says so", async () => {
  const provider = createResendProvider({
    apiKey: "re_abcdefghijklmnopqrstuv",
    fetchImpl: (async () => {
      const error = new Error("timed out");
      error.name = "TimeoutError";
      throw error;
    }) as typeof fetch,
  });
  await assert.rejects(
    () => provider.send(LETTER),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_TIMEOUT");
      assert.equal(error.retryable, true);
      return true;
    },
  );
});

test("a malformed recipient is refused before it reaches the provider", async () => {
  const { fetchImpl, seen } = recordingFetch(202, {});
  const provider = createSendGridProvider({
    apiKey: "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv",
    fetchImpl,
  });
  await assert.rejects(
    () => provider.send({ ...LETTER, to: "not-an-address" }),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_REJECTED");
      assert.equal(error.retryable, false);
      return true;
    },
  );
  assert.equal(seen.length, 0, "a rejected address never reaches the network");
});

test("an address check catches the mistakes a provider would reject", () => {
  for (const good of ["a@b.co", "first.last@example.test", "x+tag@example.test"]) {
    assert.equal(isPlausibleMailAddress(good), true, `${good} must be accepted`);
  }
  for (const bad of ["", "  ", "a@b", "a@@b.co", "@b.co", "a@.co", "a@b..co", "a b@c.co", "a<b>@c.co", "a@b.co\n"]) {
    assert.equal(isPlausibleMailAddress(bad), false, `${JSON.stringify(bad)} must be refused`);
  }
});

test("a provider's error body is kept only when it cannot carry an address", () => {
  assert.equal(readProviderErrorDetail("Invalid from address"), "Invalid from address");
  // A detail that mentions an address or a link is dropped: a mailbox in a log
  // is the kind of detail that turns a log store into a mailing list.
  assert.equal(readProviderErrorDetail("The address reader@example.test is unknown"), null);
  assert.equal(readProviderErrorDetail("See https://example.test/docs"), null);
  assert.equal(readProviderErrorDetail(""), null);
  assert.equal(readProviderErrorDetail("x".repeat(500)), null);
});

test("a provider's message id is read from the shapes it uses, and never invented", () => {
  assert.equal(readProviderMessageId({ id: "a" }), "a");
  assert.equal(readProviderMessageId({ message_id: "b" }), "b");
  assert.equal(readProviderMessageId({ messageId: "c" }), "c");
  assert.equal(readProviderMessageId({ message: { id: "d" } }), "d");
  assert.equal(readProviderMessageId({}), null);
  assert.equal(readProviderMessageId(null), null);
  assert.equal(readProviderMessageId({ id: "x".repeat(500) }), null);
});

test("a body that is not a JSON object is not read as one", () => {
  assert.deepEqual(parseJson("{\"a\":1}"), { a: 1 });
  assert.equal(parseJson("[1,2]"), null);
  assert.equal(parseJson("\"text\""), null);
  assert.equal(parseJson("not json"), null);
  assert.equal(parseJson(""), null);
});

test("an unexpected status is a failure with a name, not a silent success", () => {
  assert.throws(() => assertMailAccepted({ kind: "sendgrid", status: 302, json: null, text: "" }), MailProviderError);
  assert.throws(
    () => assertMailAccepted({ kind: "sendgrid", status: 302, json: null, text: "" }),
    (error: unknown) => {
      assert.ok(error instanceof MailProviderError);
      assert.equal(error.code, "MAIL_PROVIDER_UNEXPECTED_STATUS");
      assert.equal(error.retryable, false);
      return true;
    },
  );
  // A 2xx is the only acceptance.
  assert.doesNotThrow(() => assertMailAccepted({ kind: "sendgrid", status: 202, json: null, text: "" }));
});
