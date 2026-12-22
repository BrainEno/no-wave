import assert from "node:assert/strict";
import test from "node:test";

import {
  handleMailCapabilityRequest,
  readMailCapability,
  unavailableMailCapability,
} from "../src/mail.ts";
import { API_BASE, assertNoStore, json, request, stubFetch } from "./helpers.ts";

/**
 * The mail-capability proxy contract.
 *
 * The proxy's job is to turn the API's answer into something the interface can
 * rely on, and to be honest when it cannot: an unreachable API or an answer
 * of the wrong shape must become a definite "not ready", never a hopeful
 * "probably fine".
 */

function capabilityRequest(method = "GET"): Request {
  return request("/api/mail", { method, headers: { host: "no-wave.test" } });
}

test("the capability is read from the API and relayed unchanged", async () => {
  const stub = stubFetch({
    "api/v1/mail": () => json({ data: { enabled: true, provider: "sendgrid", ready: true, reason: null } }),
  });
  const response = await handleMailCapabilityRequest(capabilityRequest(), {
    apiBaseUrl: API_BASE,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(response.status, 200);
  assertNoStore(response);
  assert.deepEqual(await response.json(), {
    data: { enabled: true, provider: "sendgrid", ready: true, reason: null },
  });
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0]?.url, `${API_BASE}/api/v1/mail`);
  assert.equal(stub.calls[0]?.init?.method, "GET");
});

test("no session is needed: the answer is a fact about the deployment", async () => {
  const stub = stubFetch({
    "api/v1/mail": () => json({ data: { enabled: true, provider: "smtp", ready: true, reason: null } }),
  });
  await handleMailCapabilityRequest(capabilityRequest(), { apiBaseUrl: API_BASE, fetchImpl: stub.fetchImpl });
  const headers = stub.calls[0]?.init?.headers as Record<string, string>;
  // No cookie is attached and no `Authorization` header is invented.
  assert.equal(headers.authorization, undefined);
  assert.equal(headers.cookie, undefined);
});

test("only a GET reaches the API", async () => {
  const stub = stubFetch({ "api/v1/": () => json({ data: {} }, 200) });
  const response = await handleMailCapabilityRequest(capabilityRequest("POST"), {
    apiBaseUrl: API_BASE,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(response.status, 405);
  assert.equal(stub.calls.length, 0, "a refused method never reaches the API");
});

test("an API that cannot be reached becomes a definite 'not ready', not a hopeful 'probably fine'", async () => {
  const stub = stubFetch({ "api/v1/": () => { throw new Error("ECONNREFUSED"); } });
  const response = await handleMailCapabilityRequest(capabilityRequest(), {
    apiBaseUrl: API_BASE,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: unavailableMailCapability() });
});

test("an API that answers with an unusable body becomes 'not ready' too", async () => {
  const stub = stubFetch({ "api/v1/mail": () => json({ data: { enabled: "yes" } }) });
  const response = await handleMailCapabilityRequest(capabilityRequest(), {
    apiBaseUrl: API_BASE,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: unavailableMailCapability() });
});

test("a server-side failure upstream becomes 'not ready' rather than a 5xx the visitor sees", async () => {
  const stub = stubFetch({ "api/v1/mail": () => json({ error: { code: "SERVICE_UNAVAILABLE", message: "no" } }, 503) });
  const response = await handleMailCapabilityRequest(capabilityRequest(), {
    apiBaseUrl: API_BASE,
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: unavailableMailCapability() });
});

test("no API configured means no deployment to ask, and therefore no mail", async () => {
  const response = await handleMailCapabilityRequest(capabilityRequest(), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: unavailableMailCapability() });
});

test("a capability is read only when it has the expected shape", () => {
  assert.deepEqual(
    readMailCapability({ enabled: true, provider: "resend", ready: true, reason: null }),
    { enabled: true, provider: "resend", ready: true, reason: null },
  );
  assert.equal(readMailCapability({ enabled: true }), null);
  assert.equal(readMailCapability(null), null);
  // A provider name that is not one this service knows is not carried through.
  assert.equal(readMailCapability({ enabled: true, provider: "mailgun", ready: true, reason: null })?.provider, null);
});
