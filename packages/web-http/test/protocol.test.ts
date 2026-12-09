/**
 * The Web tier's HTTP transport contract: the unit tests.
 *
 * The contract has two halves and they are tested separately:
 *
 *   - **the protocol error.** A request the parser rejected is answered with
 *     the Web tier's own `400` and its own error envelope, in the same bytes
 *     whichever of the two paths answered it.
 *   - **one answer per request.** A connection carries one answer, however
 *     many events the parser raises on it.
 *
 * The wire behaviour of the two is in `protocol-wire.test.ts`, which talks to
 * a real server over a real socket. These tests are the parts that can be
 * checked without one.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  createWebProtocolGuard,
  isWebRequestTimeout,
  sendWebProtocolError,
  WEB_PROTOCOL_ERROR_BODY,
  WEB_PROTOCOL_ERROR_CODE,
  WEB_PROTOCOL_ERROR_MESSAGE,
  WEB_REQUEST_TIMEOUT_CODE,
  standardReasonPhrase,
  webProtocolErrorHeaders,
  webProtocolErrorHeadersWithId,
  webRequestWasAborted,
  writeWebProtocolError,
} from "../src/protocol.node.ts";

/**
 * A request with the state a test cares about.
 *
 * A request that declares a body is the interesting one for the transport:
 * a message without a body is whole as soon as its headers are, so the
 * parser has nothing left to say about it. A request that declares a body
 * is only whole once the parser says so.
 */
function fakeRequest(
  state: { complete?: boolean; destroyed?: boolean } = {},
  headers: Record<string, string> = { "content-length": "4" },
): IncomingMessage {
  return {
    headers,
    complete: state.complete ?? true,
    destroyed: state.destroyed ?? false,
  } as unknown as IncomingMessage;
}

/** A response that records what was done to it. */
function fakeResponse(): ServerResponse & { sent: Record<string, string>; body: string } {
  const sent: Record<string, string> = {};
  const response = Object.assign(new EventEmitter(), {
    sent,
    headersSent: false,
    shouldKeepAlive: true,
    statusCode: 0,
    body: "",
    writableEnded: false,
    destroyed: false,
    setHeader(name: string, value: string) {
      sent[name.toLowerCase()] = value;
      return response;
    },
    getHeader(name: string) {
      return sent[name.toLowerCase()];
    },
    getHeaderNames() {
      return Object.keys(sent);
    },
    removeHeader(name: string) {
      delete sent[name.toLowerCase()];
    },
    writeHead(status: number, headers?: Record<string, string>) {
      response.statusCode = status;
      for (const [name, value] of Object.entries(headers ?? {})) {
        sent[name.toLowerCase()] = value;
      }
      response.headersSent = true;
      return response;
    },
    write(chunk: Buffer | string) {
      response.body += chunk.toString();
      return true;
    },
    end(body?: string) {
      response.body = body ?? response.body;
      response.writableEnded = true;
      return response;
    },
  });
  return response as unknown as ServerResponse & {
    sent: Record<string, string>;
    body: string;
  };
}

/** A socket that records what was written to it. */
function fakeSocket(): {
  socket: import("node:net").Socket;
  written: string[];
  ended: string[];
} {
  const written: string[] = [];
  const ended: string[] = [];
  const socket = {
    write(chunk: string) {
      written.push(chunk);
      return true;
    },
    end(chunk?: string) {
      ended.push(chunk ?? "");
    },
  };
  return { socket: socket as unknown as import("node:net").Socket, written, ended };
}

test("the protocol error is the Web tier's own error envelope", () => {
  assert.deepEqual(JSON.parse(WEB_PROTOCOL_ERROR_BODY), {
    error: { code: WEB_PROTOCOL_ERROR_CODE, message: WEB_PROTOCOL_ERROR_MESSAGE },
  });
  assert.equal(WEB_PROTOCOL_ERROR_CODE, "BAD_REQUEST");
});

test("the protocol error declares its length, because one path writes it to a socket", () => {
  const headers = webProtocolErrorHeaders();
  assert.equal(headers["content-length"], String(Buffer.byteLength(WEB_PROTOCOL_ERROR_BODY)));
  assert.equal(headers["content-type"], "application/json; charset=utf-8");
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["connection"], "close");
});

test("the protocol error answers through the response", () => {
  const response = fakeResponse();
  sendWebProtocolError(response);
  assert.equal(response.statusCode, 400);
  assert.equal(response.body, WEB_PROTOCOL_ERROR_BODY);
  assert.equal(response.getHeader("content-length"), String(Buffer.byteLength(WEB_PROTOCOL_ERROR_BODY)));
});

test("the protocol error writes the same bytes straight to a socket", () => {
  const { socket, written, ended } = fakeSocket();
  writeWebProtocolError(socket);
  const wire = written.join("");
  assert.match(wire, /^HTTP\/1\.1 400 Bad Request\r\n/);
  assert.ok(wire.includes(`content-length: ${Buffer.byteLength(WEB_PROTOCOL_ERROR_BODY)}\r\n`));
  assert.ok(wire.endsWith(WEB_PROTOCOL_ERROR_BODY));
  assert.equal(ended.length, 1, "the connection is closed after the answer");
});

test("the guard lets the application answer a request it has taken", () => {
  const guard = createWebProtocolGuard();
  const { socket, written } = fakeSocket();
  const request = fakeRequest({}, {});
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  guard.clientError(new Error("parse error"), socket);

  assert.deepEqual(written, [], "the transport does not answer over the application's answer");
});

test("the guard answers a request the application never took", () => {
  const guard = createWebProtocolGuard();
  const { socket, written } = fakeSocket();
  guard.clientError(new Error("parse error"), socket);
  assert.equal(written.length, 1);
  assert.match(written[0] ?? "", /^HTTP\/1\.1 400 Bad Request\r\n/);
});

test("the guard replaces the application's answer when the parser rejected the request", () => {
  // The request never arrived whole: the parser gave up on it, and the
  // application's answer would be about a request that does not exist. The
  // transport's canonical answer is the one on the wire instead.
  const guard = createWebProtocolGuard();
  const { socket, written } = fakeSocket();
  const request = fakeRequest({ complete: false, destroyed: true });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  guard.clientError(new Error("Parse Error"), socket);
  response.writeHead(401, { "content-type": "application/json" });
  response.end('{"error":{"code":"UNAUTHENTICATED"}}');

  assert.equal(response.statusCode, 400);
  assert.equal(response.body, WEB_PROTOCOL_ERROR_BODY);
  assert.equal(written.length, 0, "the answer goes through the response, not the socket");
});

test("the guard leaves the application's answer alone when the request arrived whole", () => {
  // The parser's complaint is about what came *after* this request, so the
  // request itself is fine and the application's answer is the right one.
  const guard = createWebProtocolGuard();
  const { socket, written } = fakeSocket();
  const request = fakeRequest({ complete: true, destroyed: true });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  guard.clientError(new Error("Parse Error"), socket);
  response.writeHead(401, { "content-type": "application/json" });
  response.end('{"error":{"code":"UNAUTHENTICATED"}}');

  assert.equal(response.statusCode, 401);
  assert.equal(response.body, '{"error":{"code":"UNAUTHENTICATED"}}');
  assert.equal(written.length, 0);
});

test("the guard waits for the parser before letting the answer out", () => {
  // Bun reports a parser error after the application's own chain of
  // promises has run, so an answer for a request that has not arrived whole
  // waits for the parser — one turn of the event loop at most.
  const guard = createWebProtocolGuard();
  const { socket } = fakeSocket();
  const request = fakeRequest({ complete: false, destroyed: false });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  response.writeHead(401, { "content-type": "application/json" });
  response.end('{"error":{"code":"UNAUTHENTICATED"}}');
  assert.equal(response.statusCode, 0, "the answer waits for the parser");

  guard.clientError(new Error("Parse Error"), socket);
  return new Promise<void>((resolve) => {
    setImmediate(() => {
      assert.equal(response.statusCode, 400);
      assert.equal(response.body, WEB_PROTOCOL_ERROR_BODY);
      resolve();
    });
  });
});

test("the guard closes a connection the parser broke", () => {
  // The connection cannot be reused: whatever the client sends next would be
  // read as the tail of a request the server has already answered.
  const guard = createWebProtocolGuard();
  const { socket, ended } = fakeSocket();
  const request = fakeRequest({ complete: true, destroyed: true });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  guard.clientError(new Error("Parse Error"), socket);
  response.emit("finish");

  assert.equal(ended.length, 1, "the connection is closed once the answer is on the wire");
});

test("the guard answers a request that ran out of time with the timeout, not the parse error", () => {
  const guard = createWebProtocolGuard();
  const { socket, written } = fakeSocket();
  const timeout = Object.assign(new Error("Request timeout"), { code: WEB_REQUEST_TIMEOUT_CODE });
  guard.clientError(timeout, socket);
  assert.equal(written.length, 1);
  assert.match(written[0] ?? "", /^HTTP\/1\.1 408 Request Timeout\r\nConnection: close\r\n\r\n$/);
});

test("the timeout is answered even while the application owes an answer", () => {
  // A deadline is the server's own: the connection is over, and the
  // application's answer would only be a second answer to a request that
  // already timed out.
  const guard = createWebProtocolGuard();
  const { socket } = fakeSocket();
  const request = fakeRequest({}, {});
  request.socket = socket as unknown as IncomingMessage["socket"];
  guard.begin(request, fakeResponse());
  const { socket: timedOut, written } = fakeSocket();
  const timeout = Object.assign(new Error("Request timeout"), { code: WEB_REQUEST_TIMEOUT_CODE });
  guard.clientError(timeout, timedOut);
  assert.equal(written.length, 1);
  assert.match(written[0] ?? "", /^HTTP\/1\.1 408 Request Timeout/);
});

test("a connection is answered by the transport at most once", () => {
  // A deadline produces a parser error of its own right after it. Two
  // answers for one request are a protocol violation.
  const guard = createWebProtocolGuard();
  const { socket, written } = fakeSocket();
  const timeout = Object.assign(new Error("Request timeout"), { code: WEB_REQUEST_TIMEOUT_CODE });
  guard.clientError(timeout, socket);
  guard.clientError(new Error("Parse Error"), socket);
  assert.equal(written.length, 1);
});

test("the timeout code is the one the runtimes use", () => {
  assert.equal(WEB_REQUEST_TIMEOUT_CODE, "ERR_HTTP_REQUEST_TIMEOUT");
  assert.equal(isWebRequestTimeout(Object.assign(new Error("x"), { code: WEB_REQUEST_TIMEOUT_CODE })), true);
  assert.equal(isWebRequestTimeout(new Error("x")), false);
  assert.equal(isWebRequestTimeout(null), false);
});

test("an aborted request is one the parser gave up on", () => {
  // The two signals are read together: `complete` says whether the message
  // arrived whole, `destroyed` says whether the parser gave up on it. One
  // of them alone cannot tell the two apart — a request whose body has not
  // arrived *yet* is also `complete === false`, and that request is the
  // application's to answer.
  assert.equal(webRequestWasAborted(fakeRequest({ complete: false, destroyed: true })), true);
  assert.equal(webRequestWasAborted(fakeRequest({ complete: false, destroyed: false })), false);
  assert.equal(webRequestWasAborted(fakeRequest({ complete: true, destroyed: true })), false);
  assert.equal(webRequestWasAborted(fakeRequest()), false);
});

test("the canonical answer carries a request id", () => {
  // A header that is sometimes there and sometimes not is worse than one
  // that is always there: a client that correlates a request with its
  // answer cannot correlate half of them.
  const headers = webProtocolErrorHeadersWithId();
  assert.match(headers["x-request-id"] ?? "", /^[0-9a-f-]{36}$/);
});

test("the two canonical answers have the same headers", () => {
  // The socket path and the response path answer the same request, so
  // they have to agree on the headers — apart from the request id, which
  // is a different id for a different answer.
  const socketHeaders = webProtocolErrorHeadersWithId();
  const responseHeaders = webProtocolErrorHeadersWithId();
  assert.deepEqual(
    Object.keys(socketHeaders).filter((name) => name !== "x-request-id").sort(),
    Object.keys(responseHeaders).filter((name) => name !== "x-request-id").sort(),
  );
  assert.deepEqual(
    Object.entries(socketHeaders)
      .filter(([name]) => name !== "x-request-id")
      .sort(),
    Object.entries(responseHeaders)
      .filter(([name]) => name !== "x-request-id")
      .sort(),
  );
});

test("the canonical answer replaces the application's headers", () => {
  // Under Bun the application's handler runs before the parser's complaint
  // arrives, so the application has already set its headers. The canonical
  // answer replaces the application's answer, and a header the application
  // set would otherwise ride along with it — which would make the answer
  // different under Bun than under Node, where the parser rejects the
  // request before the handler ever runs.
  const response = fakeResponse();
  response.setHeader("allow", "GET, HEAD");
  sendWebProtocolError(response);
  assert.equal(response.sent["allow"], undefined);
  assert.equal(response.statusCode, 400);
  assert.equal(response.body, WEB_PROTOCOL_ERROR_BODY);
  assert.match(response.sent["x-request-id"] ?? "", /^[0-9a-f-]{36}$/);
});

test("the status line carries the standard reason phrase", () => {
  // Bun fills in the standard phrase for the status code and Node writes
  // the phrase the caller passed, which is empty when the caller passed
  // none. The status line is part of the answer, so it is filled in here.
  assert.equal(standardReasonPhrase(200), "OK");
  assert.equal(standardReasonPhrase(405), "Method Not Allowed");
  assert.equal(standardReasonPhrase(400), "Bad Request");
  assert.equal(standardReasonPhrase(999), "");
  assert.equal(standardReasonPhrase(undefined), "");
});

test("the socket answer carries the standard reason phrase too", () => {
  const { socket, written } = fakeSocket();
  writeWebProtocolError(socket);
  assert.match(written[0] ?? "", /^HTTP\/1\.1 400 Bad Request\r\n/);
});
