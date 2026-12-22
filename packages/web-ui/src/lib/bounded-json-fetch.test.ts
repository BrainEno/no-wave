import assert from "node:assert/strict";
import test from "node:test";
import {
  BoundedJsonFetchError,
  createBoundedJsonFetcher,
  type BoundedJsonFetchErrorCode,
} from "./bounded-json-fetch.ts";

const signal = () => new AbortController().signal;
const hasCode = (code: BoundedJsonFetchErrorCode) => (error: unknown) =>
  error instanceof BoundedJsonFetchError && error.code === code;

test("createBoundedJsonFetcher validates timeoutMs and maxBytes upfront", () => {
  for (const timeoutMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 300_001]) {
    assert.throws(
      () => createBoundedJsonFetcher({ timeoutMs, maxBytes: 1024 }),
      RangeError,
    );
  }
  for (const maxBytes of [0, -10, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => createBoundedJsonFetcher({ maxBytes }),
      RangeError,
    );
  }
});

test("enforces same-origin no-store no-redirect defaults and unwraps { data } envelopes", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetcher = createBoundedJsonFetcher({
    maxBytes: 4096,
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return Response.json({ data: { ok: true, count: 3 } }, { status: 201 });
    },
  });

  const result = await fetcher.request({
    url: "/api/authoring/test",
    method: "POST",
    headers: { accept: "application/json", "x-custom": "1" },
    body: JSON.stringify({ hello: "world" }),
    signal: signal(),
  });

  assert.deepEqual(result, {
    kind: "ok",
    status: 201,
    data: { ok: true, count: 3 },
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.init.credentials, "same-origin");
  assert.equal(seen[0]!.init.cache, "no-store");
  assert.equal(seen[0]!.init.redirect, "error");
  assert.equal(seen[0]!.init.body, '{"hello":"world"}');
  assert.ok(seen[0]!.init.signal instanceof AbortSignal);
});

test("cancels unparsed non-2xx bodies and parses opted-in error statuses like 409", async () => {
  let cancelled403 = false;
  const fetcher = createBoundedJsonFetcher({
    maxBytes: 4096,
    fetchImpl: async (url) => {
      if (url.endsWith("/forbidden")) {
        return new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled403 = true;
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/conflict")) {
        return Response.json(
          { error: { code: "ACCOUNT_CHANGED", message: "switched" } },
          { status: 409 },
        );
      }
      return new Response('{"error":', {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    },
  });

  const forbidden = await fetcher.request({
    url: "/api/authoring/forbidden",
    method: "GET",
    headers: { accept: "application/json" },
    signal: signal(),
    parseErrorStatuses: [409],
  });
  assert.deepEqual(forbidden, {
    kind: "http-error",
    status: 403,
    errorCode: null,
    envelope: null,
  });
  assert.equal(cancelled403, true);

  const conflict = await fetcher.request({
    url: "/api/authoring/conflict",
    method: "POST",
    headers: { accept: "application/json" },
    signal: signal(),
    parseErrorStatuses: [409],
  });
  assert.equal(conflict.kind, "http-error");
  assert.equal(conflict.status, 409);
  assert.equal(conflict.errorCode, "ACCOUNT_CHANGED");

  await assert.rejects(
    fetcher.request({
      url: "/api/authoring/truncated-conflict",
      method: "POST",
      headers: { accept: "application/json" },
      signal: signal(),
      parseErrorStatuses: [409],
    }),
    hasCode("invalid-response"),
  );
});

test("rejects non-JSON content-type, invalid Content-Length, oversized streams, and invalid UTF-8", async () => {
  const limit = 64;
  const headerCases: Record<string, string>[] = [
    { "content-type": "text/plain" },
    { "content-type": "application/json", "content-length": "abc" },
    { "content-type": "application/json", "content-length": String(limit + 1) },
  ];
  for (const headers of headerCases) {
    let cancelled = false;
    const fetcher = createBoundedJsonFetcher({
      maxBytes: limit,
      fetchImpl: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers },
        ),
    });
    await assert.rejects(
      fetcher.request({
        url: "/api/test",
        method: "GET",
        headers: { accept: "application/json" },
        signal: signal(),
      }),
      hasCode("invalid-response"),
    );
    assert.equal(cancelled, true);
  }

  let streamCancelled = false;
  const oversizeFetcher = createBoundedJsonFetcher({
    maxBytes: limit,
    fetchImpl: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(limit + 1).fill(0x20));
          },
          cancel() {
            streamCancelled = true;
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json", "content-length": "4" },
        },
      ),
  });
  await assert.rejects(
    oversizeFetcher.request({
      url: "/api/test",
      method: "GET",
      headers: { accept: "application/json" },
      signal: signal(),
    }),
    hasCode("invalid-response"),
  );
  assert.equal(streamCancelled, true);

  const badUtf8 = createBoundedJsonFetcher({
    maxBytes: limit,
    fetchImpl: async () =>
      new Response(new Uint8Array([0xc3, 0x28]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });
  await assert.rejects(
    badUtf8.request({
      url: "/api/test",
      method: "GET",
      headers: { accept: "application/json" },
      signal: signal(),
    }),
    hasCode("invalid-response"),
  );
});

test("rejects malformed or conflicting success envelopes", async () => {
  for (const payload of [null, [], {}, { error: { code: "NO" } }, { data: 1, error: { code: "BOTH" } }]) {
    const fetcher = createBoundedJsonFetcher({
      maxBytes: 1024,
      fetchImpl: async () => Response.json(payload),
    });
    await assert.rejects(
      fetcher.request({
        url: "/api/test",
        method: "GET",
        headers: { accept: "application/json" },
        signal: signal(),
      }),
      hasCode("invalid-response"),
    );
  }
});

test("handles pre-aborted signals, mid-flight caller abort, and request/body timeouts", { timeout: 1500 }, async () => {
  let called = 0;
  const preAborted = new AbortController();
  preAborted.abort();
  const neverCalled = createBoundedJsonFetcher({
    maxBytes: 1024,
    fetchImpl: async () => {
      called += 1;
      return Response.json({ data: true });
    },
  });
  await assert.rejects(
    neverCalled.request({
      url: "/api/test",
      method: "GET",
      headers: { accept: "application/json" },
      signal: preAborted.signal,
    }),
    hasCode("cancelled"),
  );
  assert.equal(called, 0);

  const hung = createBoundedJsonFetcher({
    maxBytes: 1024,
    timeoutMs: 25,
    fetchImpl: async () => new Promise<Response>(() => {}),
  });
  await assert.rejects(
    hung.request({
      url: "/api/test",
      method: "GET",
      headers: { accept: "application/json" },
      signal: signal(),
    }),
    hasCode("timeout"),
  );

  let bodyCancelled = false;
  let bodyOpened!: () => void;
  const opened = new Promise<void>((resolve) => {
    bodyOpened = resolve;
  });
  const parent = new AbortController();
  const stalled = createBoundedJsonFetcher({
    maxBytes: 1024,
    timeoutMs: 1000,
    fetchImpl: async () => {
      bodyOpened();
      return new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            bodyCancelled = true;
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const pending = stalled.request({
    url: "/api/test",
    method: "GET",
    headers: { accept: "application/json" },
    signal: parent.signal,
  });
  await opened;
  parent.abort();
  await assert.rejects(pending, hasCode("cancelled"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(bodyCancelled, true);
});
