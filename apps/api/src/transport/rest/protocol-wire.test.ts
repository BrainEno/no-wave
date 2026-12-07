/**
 * The API's HTTP transport contract, seen from the wire.
 *
 * These tests talk to a real server over a real socket, because that is the
 * only place the contract exists: a client that expects an answer cannot see
 * what the server did with a request the parser rejected, and `fetch` hides
 * the connection behind a pool that is exactly what differs between the
 * runtimes.
 *
 * Three promises are checked here:
 *
 *   1. **One answer.** A request the parser rejected is answered once. Two
 *      answers on one connection are a protocol violation, and a client that
 *      reads them as a stream cannot tell where one response ends and the
 *      next begins.
 *   2. **The API's own protocol error.** A request the parser rejected before
 *      the application could see it is answered with the API's `400` and the
 *      API's error envelope — not with the runtime's own idea of what a bad
 *      request looks like.
 *   3. **An honest connection.** A request whose body nobody read is answered
 *      on a connection that is then closed, so the `Connection` header and
 *      what the server then does agree.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { connect } from "node:net";

import { authEnv, signedToken, withServer } from "../../test-support/rest-server-harness.ts";
import { PROTOCOL_ERROR_BODY } from "./protocol.ts";

/** What a client saw on the wire. */
type WireAnswer = {
  /** Every status line that arrived, in order. */
  statusLines: string[];
  /** The headers of the first answer. */
  headers: Record<string, string>;
  /** The body of the first answer. */
  body: string;
  /** Whether the server closed the connection. */
  closed: boolean;
  /** The transport error, when the request never got an answer. */
  error: string | null;
};

/**
 * Send a request on a raw socket and report what came back.
 *
 * The probe finishes as soon as the server closes the connection, and gives a
 * short grace period to a close that arrives after the answer — a server that
 * answers and closes afterwards is only visible after the close.
 */
function wire(port: number, raw: string): Promise<WireAnswer> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let buffer = "";
    let closed = false;
    let error: string | null = null;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(answerFrom(buffer, closed, error));
    };

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
    });
    socket.on("error", (failure: Error) => {
      error = failure.message;
    });
    socket.on("close", () => {
      closed = true;
      finish();
    });

    socket.once("connect", () => socket.write(raw, "latin1"));
    socket.once("error", reject);

    // The answer is complete when the head has arrived; the close may still
    // be on its way, so the probe waits a short while for it.
    const headDeadline = Date.now() + 3_000;
    let closeDeadline = Number.POSITIVE_INFINITY;
    let headSeen = false;
    const check = () => {
      if (settled) return;
      const now = Date.now();
      if (!headSeen) {
        if (buffer.includes("\r\n\r\n")) {
          headSeen = true;
          closeDeadline = now + 300;
        } else if (now >= headDeadline) {
          finish();
          return;
        }
      } else if (now >= closeDeadline) {
        finish();
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

/** Read the answers out of what the socket received. */
function answerFrom(buffer: string, closed: boolean, error: string | null): WireAnswer {
  const statusLines = buffer.match(/HTTP\/1\.1 \d+[^\r\n]*/g) ?? [];
  const firstHeadEnd = buffer.indexOf("\r\n\r\n");
  const head = firstHeadEnd >= 0 ? buffer.slice(0, firstHeadEnd) : "";
  const headers: Record<string, string> = {};
  for (const line of head.split("\r\n").slice(1)) {
    const boundary = line.indexOf(":");
    if (boundary < 0) continue;
    headers[line.slice(0, boundary).trim().toLowerCase()] = line.slice(boundary + 1).trim();
  }
  return {
    statusLines,
    headers,
    body: firstHeadEnd >= 0 ? buffer.slice(firstHeadEnd + 4) : "",
    closed,
    error,
  };
}

/** The port the harness's server is listening on. */
function portOf(baseUrl: string): number {
  const port = Number(new URL(baseUrl).port);
  if (!Number.isInteger(port) || port <= 0) throw new Error("The harness has no port.");
  return port;
}

test("the asterisk-form target is answered with the API's own protocol error", async () => {
  await withServer(async (baseUrl) => {
    const answer = await wire(portOf(baseUrl), "OPTIONS * HTTP/1.1\r\nHost: parity\r\n\r\n");
    assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
    assert.equal(answer.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(answer.headers["content-length"], String(Buffer.byteLength(PROTOCOL_ERROR_BODY)));
    assert.equal(answer.body, PROTOCOL_ERROR_BODY);
  });
});

test("a content length that is not a number is answered with the API's own protocol error", async () => {
  await withServer(async (baseUrl) => {
    const answer = await wire(
      portOf(baseUrl),
      "POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nContent-Length: abc\r\n\r\n",
    );
    assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
    assert.equal(answer.body, PROTOCOL_ERROR_BODY);
  });
});

test("a malformed chunk gets exactly one answer, and it is the API's own", async () => {
  await withServer(async (baseUrl) => {
    const answer = await wire(
      portOf(baseUrl),
      "POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n",
    );
    assert.equal(answer.statusLines.length, 1, "two answers on one connection are a protocol violation");
    // The answer must be the API's: a runtime's own bodyless `400` for a
    // request the parser rejected is a different contract under each runtime,
    // and so is the application's own `401` for a request that never
    // arrived whole.
    assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
    assert.equal(
      answer.headers["content-type"],
      "application/json; charset=utf-8",
      "the answer is the API's error envelope, not the runtime's",
    );
    assert.equal(answer.body, PROTOCOL_ERROR_BODY);
    assert.equal(answer.headers["connection"]?.toLowerCase(), "close");
  });
});

test("an unknown transfer encoding gets the API's own protocol error", async () => {
  await withServer(async (baseUrl) => {
    const answer = await wire(
      portOf(baseUrl),
      "POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: gzip\r\n\r\n",
    );
    assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
    assert.equal(answer.body, PROTOCOL_ERROR_BODY);
    assert.equal(answer.headers["connection"]?.toLowerCase(), "close");
  });
});

test("a request whose body nobody read is answered on a connection that is closed", async () => {
  await withServer(async (baseUrl) => {
    const answer = await wire(
      portOf(baseUrl),
      "GET /health HTTP/1.1\r\nHost: parity\r\nContent-Length: 4\r\n\r\nabcd",
    );
    assert.deepEqual(answer.statusLines, ["HTTP/1.1 200 OK"]);
    assert.equal(
      answer.headers["connection"]?.toLowerCase(),
      "close",
      "the answer must not promise a connection the server is about to close",
    );
    assert.equal(answer.closed, true, "the connection must actually be closed");
  });
});

test("a request with no body keeps its connection", async () => {
  await withServer(async (baseUrl) => {
    const answer = await wire(portOf(baseUrl), "GET /health HTTP/1.1\r\nHost: parity\r\n\r\n");
    assert.deepEqual(answer.statusLines, ["HTTP/1.1 200 OK"]);
    assert.notEqual(answer.headers["connection"]?.toLowerCase(), "close");
  });
});

test("a request whose body the API read keeps its connection", async () => {
  // The body arrived whole, so the socket holds nothing the next request
  // could start in the middle of. The bytes are not JSON, so the answer is
  // a `400` — and the connection may still be reused.
  await withServer(async (baseUrl) => {
    const body = "not-json";
    const answer = await wire(
      portOf(baseUrl),
      "PUT /api/v1/featured HTTP/1.1\r\nHost: parity\r\n" +
        `Authorization: Bearer ${signedToken("protocol-user")}\r\n` +
        `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
    assert.equal(answer.statusLines.length, 1);
    assert.match(answer.statusLines[0] ?? "", /^HTTP\/1\.1 400/);
    assert.notEqual(
      answer.headers["connection"]?.toLowerCase(),
      "close",
      "a body that was read leaves the connection clean",
    );
  }, {
    env: authEnv,
    store: { async isSessionRevoked() { return false; } },
  });
});

test("a client that sends more bytes than it declared gets one answer", async () => {
  // The body is eight bytes and the request declares seven, so the parser
  // reads the eighth byte as the start of the next request and rejects it.
  // The request itself arrived whole, so the application's answer is the one
  // that belongs on the wire — and a second answer on a connection that
  // already has one is a protocol violation.
  await withServer(async (baseUrl) => {
    const answer = await wire(
      portOf(baseUrl),
      "PUT /api/v1/featured HTTP/1.1\r\nHost: parity\r\n" +
        `Authorization: Bearer ${signedToken("protocol-user")}\r\n` +
        "Content-Type: application/json\r\nContent-Length: 7\r\n\r\nnot-json",
    );
    assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
    assert.notEqual(
      answer.body,
      PROTOCOL_ERROR_BODY,
      "the request arrived whole, so the application's answer is the one",
    );
    assert.equal(
      answer.closed,
      true,
      "the parser broke the connection, so it cannot be reused",
    );
  }, {
    env: authEnv,
    store: { async isSessionRevoked() { return false; } },
  });
});
