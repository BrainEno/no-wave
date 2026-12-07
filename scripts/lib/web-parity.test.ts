/**
 * The Web tier's runtime comparison: the comparison logic's tests.
 *
 * These tests assert **specific differences**, not the absence of them. A
 * test that only ever says "the two runtimes agree" passes just as happily
 * when the comparison is broken as when it is right — it cannot tell "there
 * really is no difference" from "the comparison treats everything as equal".
 * So each test here names a difference and asserts that it is found.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { LifecycleObservation } from "../../packages/web-http/src/connection-lifecycle.node.ts";
import { observation } from "./runtime-parity.ts";
import {
  compareWebAnswers,
  compareWebLifecycles,
  transportFailureLabel,
} from "./web-parity.ts";

/** A lifecycle observation with the given shape. */
function lifecycle(options: {
  status?: number | null;
  connection?: string | null;
  closed?: boolean;
  reused?: boolean;
  secondStatus?: number | null;
}): LifecycleObservation {
  const connection = options.connection ?? null;
  return {
    first: {
      status: options.status ?? 405,
      connection,
      head: connection
        ? `HTTP/1.1 405\r\nConnection: ${connection}\r\n\r\n`
        : "HTTP/1.1 405\r\n\r\n",
      closed: options.closed ?? false,
      error: null,
    },
    second: {
      status: options.secondStatus ?? (options.reused === false ? null : 200),
      connection: null,
      head: "",
      closed: true,
      error: null,
    },
    reusedConnection: options.reused ?? true,
  };
}

test("a server that promises a reusable connection and closes it is a difference", () => {
  const broken = new Map([
    [
      "refusal",
      lifecycle({ connection: "keep-alive", closed: true, reused: false }),
    ],
  ]);
  const honest = new Map([
    [
      "refusal",
      lifecycle({ connection: "close", closed: true, reused: false }),
    ],
  ]);
  const differences = compareWebLifecycles(broken, honest);
  assert.equal(differences.length >= 1, true);
  assert.match(differences[0]!.label, /^lifecycle:/);
  assert.match(differences[0]!.left, /promised a reusable connection/);
});

test("the same lifecycle on both sides is not a difference", () => {
  const both = new Map([
    [
      "refusal",
      lifecycle({ connection: "close", closed: true, reused: false }),
    ],
  ]);
  assert.deepEqual(compareWebLifecycles(both, both), []);
});

test("a different status code on the same path is a difference", () => {
  const node = new Map([["refusal", lifecycle({ status: 405 })]]);
  const bun = new Map([["refusal", lifecycle({ status: 403 })]]);
  const differences = compareWebLifecycles(node, bun);
  assert.equal(
    differences.some((item) => item.kind === "status"),
    true,
  );
});

test("a different connection declaration on the same path is a difference", () => {
  const node = new Map([["refusal", lifecycle({ connection: "close" })]]);
  const bun = new Map([["refusal", lifecycle({ connection: "keep-alive" })]]);
  const differences = compareWebLifecycles(node, bun);
  assert.equal(
    differences.some((item) => item.kind === "header"),
    true,
  );
});

test("a connection that survived under one runtime and not the other is a difference", () => {
  const node = new Map([["refusal", lifecycle({ reused: true })]]);
  const bun = new Map([["refusal", lifecycle({ reused: false })]]);
  const differences = compareWebLifecycles(node, bun);
  assert.equal(
    differences.some((item) =>
      item.left.includes("the connection was reusable"),
    ),
    true,
  );
});

test("a probe that only one runtime ran is a difference", () => {
  const node = new Map([
    [
      "refusal",
      lifecycle({ connection: "keep-alive", closed: false, reused: true }),
    ],
  ]);
  const bun = new Map<string, LifecycleObservation>();
  const differences = compareWebLifecycles(node, bun);
  assert.equal(differences.length >= 1, true);
  assert.match(differences[0]!.left, /present/);
  assert.match(differences[0]!.right, /missing/);
});

test("the same answers on both sides are not a difference", () => {
  const node = [
    observation({
      label: "GET /robots.txt",
      status: 200,
      body: "same",
      durationMs: 1,
    }),
  ];
  const bun = [
    observation({
      label: "GET /robots.txt",
      status: 200,
      body: "same",
      durationMs: 2,
    }),
  ];
  assert.deepEqual(compareWebAnswers(node, bun), []);
});

test("a different status code is a difference", () => {
  const node = [
    observation({
      label: "POST /sitemap.xml",
      status: 405,
      body: "x",
      durationMs: 1,
    }),
  ];
  const bun = [
    observation({
      label: "POST /sitemap.xml",
      status: 403,
      body: "x",
      durationMs: 1,
    }),
  ];
  const differences = compareWebAnswers(node, bun);
  assert.equal(
    differences.some((item) => item.kind === "status"),
    true,
  );
});

test("a different body is a difference", () => {
  const node = [
    observation({
      label: "GET /robots.txt",
      status: 200,
      body: "one",
      durationMs: 1,
    }),
  ];
  const bun = [
    observation({
      label: "GET /robots.txt",
      status: 200,
      body: "two",
      durationMs: 1,
    }),
  ];
  const differences = compareWebAnswers(node, bun);
  assert.equal(
    differences.some((item) => item.kind === "body"),
    true,
  );
});

test("a transport failure is a difference, not a missing observation", () => {
  const node = [
    observation({
      label: "DELETE /sitemap.xml",
      status: 0,
      body: transportFailureLabel(new Error("read ECONNRESET")),
      durationMs: 1,
    }),
  ];
  const bun = [
    observation({
      label: "DELETE /sitemap.xml",
      status: 0,
      body: transportFailureLabel(new Error("socket hang up")),
      durationMs: 1,
    }),
  ];
  const differences = compareWebAnswers(node, bun);
  assert.equal(
    differences.some((item) => item.kind === "body"),
    true,
    "a reset under one runtime and a hang-up under the other is a difference",
  );
});

test("a request that only one runtime answered is a difference", () => {
  const node = [
    observation({
      label: "GET /healthz",
      status: 200,
      body: "{}",
      durationMs: 1,
    }),
  ];
  const bun: ReturnType<typeof observation>[] = [];
  const differences = compareWebAnswers(node, bun);
  assert.equal(differences.length, 1);
  assert.match(differences[0]!.left, /present/);
});

test("a transport failure is reported with its reason", () => {
  assert.equal(
    transportFailureLabel(new Error("read ECONNRESET")),
    "transport failure: read ECONNRESET",
  );
  assert.equal(
    transportFailureLabel("socket hang up"),
    "transport failure: socket hang up",
  );
});
