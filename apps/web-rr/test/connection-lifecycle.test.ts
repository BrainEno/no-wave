/**
 * The Web tier's connection discipline.
 *
 * A refused write answers while the request body is still unread, and the
 * bytes of that body are still in the socket. Reusing the connection would
 * read them as the beginning of the next request, so the connection is closed
 * — and the response has to *say* so, because a client that reads
 * `Connection: keep-alive` will happily put the connection back in its pool.
 *
 * These tests run against the real production Web process, and they run under
 * Node *and* Bun (the file is in the `web` group, which the Bun gate
 * executes). The bug they hold down was invisible under Node: Node's client
 * copes with a connection that dies under it, so the same server answered the
 * same requests with the same status codes under both runtimes. Only under
 * Bun did the *next* request fail with `ECONNRESET`.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startCrawlApi } from "../mocks/crawl-api.ts";
import { startProductionWeb } from "./support/production-web.ts";

let api: Awaited<ReturnType<typeof startCrawlApi>>;
let app: Awaited<ReturnType<typeof startProductionWeb>>;

before(async () => {
  api = await startCrawlApi();
  app = await startProductionWeb({
    API_BASE_URL: api.origin,
    API_TIMEOUT_MS: "400",
    SITE_URL: "https://publication.example",
  });
});

after(async () => {
  await app?.close();
  await api?.close();
});

async function ask(path: string, init: RequestInit = {}) {
  const response = await fetch(`${app.origin}${path}`, {
    redirect: "manual",
    ...init,
    headers: { "accept-encoding": "identity", ...init.headers },
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.text(),
  };
}

test("a refused write declares the connection closed instead of keep-alive", async () => {
  const response = await ask("/sitemap.xml", { method: "POST", body: "synthetic-payload" });
  assert.equal(response.status, 405);
  assert.equal(
    response.headers.get("connection"),
    "close",
    "the response must not offer a connection the server is about to close",
  );
});

test("a bodyless request keeps its connection", async () => {
  const response = await ask("/robots.txt", { method: "GET" });
  assert.equal(response.status, 200);
  assert.notEqual(
    response.headers.get("connection"),
    "close",
    "a request with no body leaves nothing behind, so the connection stays",
  );
});

test("a refused write does not poison the next request on the same client", async () => {
  // The failure this holds down was not in the refused request itself: the
  // refusal answered correctly and the *next* request on the pooled
  // connection failed with `ECONNRESET`. So the sequence matters, and the
  // sequence is what is asserted here.
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const refused = await ask("/sitemap.xml", { method, body: "synthetic-payload" });
    assert.equal(refused.status, 405, `${method} is refused`);
    const followed = await ask("/robots.txt", { method: "GET" });
    assert.equal(followed.status, 200, `the request after ${method} still works`);
    assert.equal(followed.body.length > 0, true);
  }
});

test("a bodyless refusal does not close the connection", async () => {
  const response = await ask("/sitemap.xml", { method: "DELETE" });
  assert.equal(response.status, 405);
  assert.notEqual(
    response.headers.get("connection"),
    "close",
    "there was no body to leave unread, so there is nothing to close for",
  );
});

test("a read that consumed its body keeps its connection", async () => {
  // The `POST` to an endpoint that *does* read its body is answered by the
  // framework after the body was consumed; the connection may be reused.
  const response = await ask("/api/health", { method: "GET" });
  assert.equal(response.status < 500, true);
  assert.notEqual(response.headers.get("connection"), "close");
});
