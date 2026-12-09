/**
 * The Web tier's HTTP transport contract, seen from the wire.
 *
 * These tests talk to the real production Web process over a real socket,
 * because that is the only place the contract exists: a client that expects
 * an answer cannot see what the server did with a request the parser
 * rejected, and `fetch` hides the connection behind a pool that is exactly
 * what differs between the runtimes.
 *
 * Three promises are checked here:
 *
 *   1. **One answer.** A request the parser rejected is answered once. Two
 *      answers on one connection are a protocol violation, and a client that
 *      reads them as a stream cannot tell where one response ends and the
 *      next begins.
 *   2. **The Web tier's own protocol error.** A request the parser rejected
 *      before the application could see it is answered with the Web tier's
 *      `400` and its own error envelope — not with the runtime's own idea of
 *      what a bad request looks like.
 *   3. **An honest connection.** A request whose body nobody read is
 *      answered on a connection that is then closed, so the `Connection`
 *      header and what the server then does agree.
 *
 * The file is in the `web` group, so it runs under Node *and* Bun. The bug
 * it holds down was invisible under Node: Node's client copes with a
 * connection that dies under it, and the runtime's own bodyless `400` looks
 * like an answer. Only a raw socket, compared across the two runtimes, sees
 * that the two runtimes produced **different contracts**.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect } from "node:net";

import { WEB_PROTOCOL_ERROR_BODY } from "@no-wave/web-http/protocol";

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

/** The port the production Web process is listening on. */
function portOf(origin: string): number {
  const port = Number(new URL(origin).port);
  if (!Number.isInteger(port) || port <= 0) throw new Error("The Web process has no port.");
  return port;
}

test("the asterisk-form target is answered with the Web tier's own protocol error", async () => {
  // Under Node this request reaches the application and is answered by the
  // framework; under Bun the parser rejects it and the runtime answers with
  // a bodyless `400`. Both are "an answer", and a client cannot tell that
  // they are different contracts — but the two runtimes do not agree, and
  // the deployment picks one of them. The transport answers instead, so the
  // answer does not depend on which runtime is deployed.
  const answer = await wire(portOf(app.origin), "OPTIONS * HTTP/1.1\r\nHost: parity\r\n\r\n");
  assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
  assert.equal(answer.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(answer.headers["content-length"], String(Buffer.byteLength(WEB_PROTOCOL_ERROR_BODY)));
  assert.equal(answer.body, WEB_PROTOCOL_ERROR_BODY);
});

test("a malformed chunk gets exactly one answer, and it is the Web tier's own", async () => {
  const answer = await wire(
    portOf(app.origin),
    "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n",
  );
  assert.equal(answer.statusLines.length, 1, "two answers on one connection are a protocol violation");
  // The answer must be the Web tier's: a runtime's own bodyless `400` for a
  // request the parser rejected is a different contract under each runtime,
  // and so is the framework's own answer for a request that never arrived
  // whole.
  assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
  assert.equal(
    answer.headers["content-type"],
    "application/json; charset=utf-8",
    "the answer is the Web tier's error envelope, not the runtime's",
  );
  assert.equal(answer.body, WEB_PROTOCOL_ERROR_BODY);
  assert.equal(answer.headers["connection"]?.toLowerCase(), "close");
});

test("an unknown transfer encoding gets the Web tier's own protocol error", async () => {
  const answer = await wire(
    portOf(app.origin),
    "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: gzip\r\n\r\n",
  );
  assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
  assert.equal(answer.body, WEB_PROTOCOL_ERROR_BODY);
  assert.equal(answer.headers["connection"]?.toLowerCase(), "close");
});

test("a content length that is not a number is answered with the Web tier's own protocol error", async () => {
  const answer = await wire(
    portOf(app.origin),
    "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nContent-Length: abc\r\n\r\n",
  );
  assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
  assert.equal(answer.body, WEB_PROTOCOL_ERROR_BODY);
});

test("a request whose body nobody read is answered on a connection that is closed", async () => {
  const answer = await wire(
    portOf(app.origin),
    "GET /robots.txt HTTP/1.1\r\nHost: parity\r\nContent-Length: 4\r\n\r\nabcd",
  );
  assert.equal(answer.statusLines.length, 1);
  assert.match(answer.statusLines[0] ?? "", /^HTTP\/1\.1 \d+/);
  assert.equal(
    answer.headers["connection"]?.toLowerCase(),
    "close",
    "the answer must not promise a connection the server is about to close",
  );
  assert.equal(answer.closed, true, "the connection must actually be closed");
});

test("a request with no body keeps its connection", async () => {
  const answer = await wire(portOf(app.origin), "GET /robots.txt HTTP/1.1\r\nHost: parity\r\n\r\n");
  assert.equal(answer.statusLines.length, 1);
  assert.match(answer.statusLines[0] ?? "", /^HTTP\/1\.1 200/);
  assert.notEqual(answer.headers["connection"]?.toLowerCase(), "close");
});

test("a client that sends more bytes than it declared gets one answer", async () => {
  // The body is eight bytes and the request declares seven, so the parser
  // reads the eighth byte as the start of the next request and rejects it.
  // The request itself arrived whole, so the application's answer is the one
  // that belongs on the wire — and a second answer on a connection that
  // already has one is a protocol violation.
  const answer = await wire(
    portOf(app.origin),
    "GET /robots.txt HTTP/1.1\r\nHost: parity\r\nContent-Length: 7\r\n\r\nnot-json",
  );
  assert.equal(answer.statusLines.length, 1, "two answers on one connection are a protocol violation");
  assert.notEqual(
    answer.body,
    WEB_PROTOCOL_ERROR_BODY,
    "the request arrived whole, so the application's answer is the one",
  );
  assert.equal(
    answer.closed,
    true,
    "the parser broke the connection, so it cannot be reused",
  );
});

test("the asterisk-form answer carries a request id and no application headers", async () => {
  // The answer has to be the *same* answer under both runtimes: under Node
  // the request reaches the application, and under Bun the parser rejects it
  // and the transport answers straight to the socket. The application's
  // browser security headers exist only on the Node side, so the canonical
  // answer is written before they are set — otherwise the two answers would
  // carry different header sets and a client comparing them would find
  // them different.
  const answer = await wire(portOf(app.origin), "OPTIONS * HTTP/1.1\r\nHost: parity\r\n\r\n");
  assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
  assert.match(answer.headers["x-request-id"] ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(answer.headers["content-security-policy"], undefined);
  assert.equal(answer.headers["x-frame-options"], undefined);
  assert.equal(answer.headers["referrer-policy"], undefined);
  assert.equal(answer.headers["permissions-policy"], undefined);
});

test("the status line carries a reason phrase", async () => {
  // The status line is part of the answer, and the two runtimes do not
  // build it the same way: Bun fills in the standard phrase for the status
  // code, and Node writes the phrase the caller passed — which is empty
  // when the caller passed none. A status line without a phrase is a
  // different answer on the wire.
  const answer = await wire(
    portOf(app.origin),
    "GET /robots.txt HTTP/1.1\r\nHost: parity\r\nConnection: close\r\n\r\n",
  );
  assert.deepEqual(answer.statusLines, ["HTTP/1.1 200 OK"]);
});

test("the canonical answer does not carry the application's headers", async () => {
  // Under Bun the application's handler runs before the parser's complaint
  // arrives, so the application has already set its headers by then. The
  // canonical answer replaces the application's answer, so it must not carry
  // them with it.
  const answer = await wire(
    portOf(app.origin),
    "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n",
  );
  assert.deepEqual(answer.statusLines, ["HTTP/1.1 400 Bad Request"]);
  assert.equal(answer.headers["allow"], undefined);
  assert.equal(answer.body, WEB_PROTOCOL_ERROR_BODY);
});
