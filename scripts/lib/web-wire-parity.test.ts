/**
 * The Web tier's transport comparison: the unit tests.
 *
 * These tests do not start processes and do not send requests. They check
 * the comparison itself, because a comparison that is quietly wrong is worse
 * than no comparison at all: it would report "the runtimes agree" while they
 * do not.
 *
 * Each test asserts a **specific difference** rather than the absence of
 * one, so that a comparison which stopped looking at a field entirely would
 * fail here rather than pass silently.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  compareWebWireObservations,
  compareWebWireRuns,
  normalizeWebWireBody,
  splitWebWire,
  type WebWireObservation,
} from "./web-wire-parity.ts";

/** An observation with everything the comparison looks at. */
function observation(
  overrides: Partial<WebWireObservation> = {},
): WebWireObservation {
  return {
    label: "a probe",
    statusLine: "HTTP/1.1 400 Bad Request",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: '{"error":{"code":"BAD_REQUEST"}}',
    closed: true,
    error: null,
    ...overrides,
  };
}

test("the head is split from the body", () => {
  const parsed = splitWebWire(
    'HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n{"a":1}',
  );
  assert.equal(parsed.statusLine, "HTTP/1.1 400 Bad Request");
  assert.equal(parsed.headers["content-type"], "application/json");
  assert.equal(parsed.body, '{"a":1}');
});

test("the volatile headers are not part of the contract", () => {
  const parsed = splitWebWire(
    "HTTP/1.1 200 OK\r\nDate: Mon, 08 Dec 2026 00:00:00 GMT\r\nKeep-Alive: timeout=5\r\nVary: Accept-Encoding\r\nContent-Type: text/plain\r\n\r\n",
  );
  assert.equal(parsed.headers["date"], undefined);
  assert.equal(parsed.headers["keep-alive"], undefined);
  assert.equal(parsed.headers["vary"], undefined);
  assert.equal(parsed.headers["content-type"], "text/plain");
});

test("a generated identifier is not a difference", () => {
  const id = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
  const parsed = splitWebWire(
    `HTTP/1.1 400 Bad Request\r\nX-Request-Id: ${id}\r\n\r\n{"id":"${id}"}`,
  );
  assert.equal(parsed.headers["x-request-id"], "<id>");
  assert.equal(normalizeWebWireBody(parsed.body), '{"id":"<id>"}');
});

test("a different status line is a difference", () => {
  const differences = compareWebWireObservations(
    observation({ statusLine: "HTTP/1.1 400 Bad Request" }),
    observation({ statusLine: "HTTP/1.1 401 Unauthorized" }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "status");
  assert.equal(differences[0]?.left, "HTTP/1.1 400 Bad Request");
  assert.equal(differences[0]?.right, "HTTP/1.1 401 Unauthorized");
});

test("a different header is a difference, and it is named", () => {
  const differences = compareWebWireObservations(
    observation({ headers: { connection: "close" } }),
    observation({ headers: { connection: "keep-alive" } }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "header");
  assert.equal(differences[0]?.left, "connection: close");
  assert.equal(differences[0]?.right, "connection: keep-alive");
});

test("a header that one side does not have is a difference", () => {
  const differences = compareWebWireObservations(
    observation({ headers: {} }),
    observation({ headers: { connection: "close" } }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.left, "connection: <absent>");
  assert.equal(differences[0]?.right, "connection: close");
});

test("a different body is a difference", () => {
  const differences = compareWebWireObservations(
    observation({ body: '{"error":{"code":"BAD_REQUEST"}}' }),
    observation({ body: "Method not allowed.\n" }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "body");
});

test("a body that differs only in its identifier is not a difference", () => {
  const differences = compareWebWireObservations(
    observation({ body: '{"id":"3f2504e0-4f89-41d3-9a0c-0305e82c3301"}' }),
    observation({ body: '{"id":"9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"}' }),
  );
  assert.deepEqual(differences, []);
});

test("a connection that was closed on one side only is a difference", () => {
  const differences = compareWebWireObservations(
    observation({ closed: true }),
    observation({ closed: false }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.left, "the connection was closed");
  assert.equal(differences[0]?.right, "the connection stayed open");
});

test("a transport error on one side only is a difference", () => {
  const differences = compareWebWireObservations(
    observation({ error: null }),
    observation({ error: "ECONNRESET" }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.left, "<no error>");
  assert.equal(differences[0]?.right, "ECONNRESET");
});

test("two equal observations produce no differences", () => {
  assert.deepEqual(
    compareWebWireObservations(observation(), observation()),
    [],
  );
});

test("the runs are paired by label, not by position", () => {
  const differences = compareWebWireRuns(
    [
      observation({ label: "a", statusLine: "HTTP/1.1 200 OK" }),
      observation({ label: "b", statusLine: "HTTP/1.1 400 Bad Request" }),
    ],
    [
      observation({ label: "b", statusLine: "HTTP/1.1 400 Bad Request" }),
      observation({ label: "a", statusLine: "HTTP/1.1 200 OK" }),
    ],
  );
  assert.deepEqual(
    differences,
    [],
    "the order the answers arrived in is not a behaviour",
  );
});

test("a probe that one side did not run is a difference", () => {
  const differences = compareWebWireRuns(
    [observation({ label: "a" }), observation({ label: "b" })],
    [observation({ label: "a" })],
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.label, "b");
  assert.equal(differences[0]?.left, "<present>");
  assert.equal(differences[0]?.right, "<missing>");
});
