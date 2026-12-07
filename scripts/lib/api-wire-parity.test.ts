/**
 * The API's transport comparison: the tests.
 *
 * The comparison is the part of the parity gate that can be wrong quietly. A
 * comparison that treats two unequal things as equal makes the gate say "the
 * runtimes agree" while they do not, and a gate that says that is worse than
 * no gate: it is a gate that has been checked.
 *
 * So these tests assert **specific differences** rather than the absence of
 * them: each one says what a difference looks like, so a comparison that
 * stopped noticing it fails here.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  compareWireObservations,
  compareWireRuns,
  normalizeBody,
  normalizeHead,
  type WireObservation,
} from "./api-wire-parity.ts";

/** One observation, with everything equal unless a test says otherwise. */
function observation(
  overrides: Partial<WireObservation> = {},
): WireObservation {
  return {
    label: "a probe",
    statusLine: "HTTP/1.1 200 OK",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: '{"status":"ok"}',
    closed: false,
    error: null,
    ...overrides,
  };
}

test("the head is read into a status line and a header set", () => {
  const { statusLine, headers } = normalizeHead(
    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Request-Id: abc\r\n\r\n",
  );
  assert.equal(statusLine, "HTTP/1.1 200 OK");
  assert.deepEqual(headers, {
    "content-type": "application/json",
    "x-request-id": "abc",
  });
});

test("the header names are compared case-insensitively", () => {
  const left = normalizeHead(
    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n",
  );
  const right = normalizeHead(
    "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\n\r\n",
  );
  assert.deepEqual(left.headers, right.headers);
});

test("the volatile headers are not compared", () => {
  const left = normalizeHead(
    "HTTP/1.1 200 OK\r\nDate: Mon, 01 Jan 2024 00:00:00 GMT\r\n\r\n",
  );
  const right = normalizeHead(
    "HTTP/1.1 200 OK\r\nDate: Tue, 02 Jan 2024 00:00:00 GMT\r\n\r\n",
  );
  assert.deepEqual(left.headers, right.headers);
});

test("a generated id in a header is not a difference", () => {
  const left = normalizeHead(
    "HTTP/1.1 200 OK\r\nx-request-id: 11111111-2222-3333-4444-555555555555\r\n\r\n",
  );
  const right = normalizeHead(
    "HTTP/1.1 200 OK\r\nx-request-id: 66666666-7777-8888-9999-aaaaaaaaaaaa\r\n\r\n",
  );
  assert.deepEqual(left.headers, right.headers);
});

test("a generated id in a body is not a difference", () => {
  assert.equal(
    normalizeBody('{"id":"11111111-2222-3333-4444-555555555555"}'),
    normalizeBody('{"id":"66666666-7777-8888-9999-aaaaaaaaaaaa"}'),
  );
});

test("two equal observations have no differences", () => {
  assert.deepEqual(compareWireObservations(observation(), observation()), []);
});

test("a different status line is a difference", () => {
  const differences = compareWireObservations(
    observation({ statusLine: "HTTP/1.1 400 Bad Request" }),
    observation({ statusLine: "HTTP/1.1 200 OK" }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "status");
});

test("a different header is a difference, and it names the header", () => {
  const differences = compareWireObservations(
    observation({ headers: { connection: "close" } }),
    observation({ headers: { connection: "keep-alive" } }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "header");
  assert.match(differences[0]?.left ?? "", /^connection: close$/);
  assert.match(differences[0]?.right ?? "", /^connection: keep-alive$/);
});

test("a header one side does not have is a difference", () => {
  const differences = compareWireObservations(
    observation({ headers: {} }),
    observation({ headers: { "content-type": "application/json" } }),
  );
  assert.equal(differences.length, 1);
  assert.match(differences[0]?.left ?? "", /<absent>/);
});

test("a different body is a difference", () => {
  const differences = compareWireObservations(
    observation({ body: '{"status":"degraded"}' }),
    observation({ body: '{"status":"ok"}' }),
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "body");
});

test("a connection that was closed on one side and not on the other is a difference", () => {
  const differences = compareWireObservations(
    observation({ closed: true }),
    observation({ closed: false }),
  );
  assert.equal(differences.length, 1);
  assert.match(differences[0]?.left ?? "", /closed/);
  assert.match(differences[0]?.right ?? "", /stayed open/);
});

test("a transport failure on one side only is a difference", () => {
  const differences = compareWireObservations(
    observation({ error: "ECONNRESET" }),
    observation(),
  );
  assert.equal(differences.length, 1);
  assert.match(differences[0]?.left ?? "", /ECONNRESET/);
});

test("the observations are paired by label, not by position", () => {
  const differences = compareWireRuns(
    [observation({ label: "first" }), observation({ label: "second" })],
    [observation({ label: "second" }), observation({ label: "first" })],
  );
  assert.deepEqual(differences, []);
});

test("a label that is missing from one side is a difference", () => {
  const differences = compareWireRuns(
    [observation({ label: "only here" })],
    [],
  );
  assert.equal(differences.length, 1);
  assert.match(differences[0]?.left ?? "", /<present>/);
  assert.match(differences[0]?.right ?? "", /<missing>/);
});
