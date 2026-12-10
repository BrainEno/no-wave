/**
 * The API's HTTP transport contract: the unit tests.
 *
 * The contract has two halves and they are tested separately:
 *
 *   - **the connection declaration.** A request that carries a body nobody
 *     read is answered on a connection that is then closed. Without this the
 *     server promises a reusable connection and then leaves unread bytes in
 *     the socket, and the next request on that connection starts in the
 *     middle of them.
 *   - **the protocol error.** A request the parser rejected is answered with
 *     the API's own `400` and its own error envelope, in the same bytes
 *     whichever of the two paths answered it.
 *
 * The wire behaviour of the two is in `protocol-wire.test.ts`, which talks to
 * a real server over a real socket. These tests are the parts that can be
 * checked without one.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";

import {
  bodyWasRead,
  closeAfterUnreadBody,
  createProtocolGuard,
  isRequestTimeout,
  markBodyRead,
  PROTOCOL_ERROR_BODY,
  PROTOCOL_ERROR_CODE,
  PROTOCOL_ERROR_MESSAGE,
  protocolErrorHeaders,
  REQUEST_TIMEOUT_CODE,
  requestHasBody,
  sendProtocolError,
  writeProtocolError,
} from "./protocol.ts";

/** A request with the headers a test cares about. */
function fakeRequest(
  headers: Record<string, string>,
  state: { complete?: boolean; destroyed?: boolean } = {},
): IncomingMessage {
  return {
    headers,
    pause() {},
    complete: state.complete ?? true,
    destroyed: state.destroyed ?? false,
  } as unknown as IncomingMessage;
}

/** A response that records what was done to it. */
function fakeResponse(): ServerResponse & { sent: Record<string, string> } {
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
      response.body = body ?? "";
      response.writableEnded = true;
      return response;
    },
  });
  return response as unknown as ServerResponse & { sent: Record<string, string> };
}

/** A socket that records what was written to it. */
function fakeSocket(): { socket: import("node:net").Socket; written: string[]; ended: string[] } {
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

test("a request that declares no body has no body", () => {
  assert.equal(requestHasBody(fakeRequest({})), false);
  // `content-length: 0` is a declaration that there is no body. Gateways add
  // it to bodyless requests, and treating it as a body made every such
  // request close the connection.
  assert.equal(requestHasBody(fakeRequest({ "content-length": "0" })), false);
});

test("a request that declares a body has one", () => {
  assert.equal(requestHasBody(fakeRequest({ "content-length": "4" })), true);
  assert.equal(requestHasBody(fakeRequest({ "transfer-encoding": "chunked" })), true);
});

test("an unread body closes the connection, so the declaration and the behaviour agree", () => {
  const request = fakeRequest({ "content-length": "4" });
  const response = fakeResponse();
  closeAfterUnreadBody(request, response);
  assert.equal(response.getHeader("connection"), "close");
  assert.equal(response.shouldKeepAlive, false);
});

test("a body the API read leaves the connection alone", () => {
  const request = fakeRequest({ "content-length": "4" });
  markBodyRead(request);
  assert.equal(bodyWasRead(request), true);
  const response = fakeResponse();
  closeAfterUnreadBody(request, response);
  assert.equal(response.getHeader("connection"), undefined);
  assert.equal(response.shouldKeepAlive, true);
});

test("a request with no body leaves the connection alone", () => {
  const response = fakeResponse();
  closeAfterUnreadBody(fakeRequest({}), response);
  assert.equal(response.getHeader("connection"), undefined);
  assert.equal(response.shouldKeepAlive, true);
});

test("a request whose answer is already on the wire is left alone", () => {
  const request = fakeRequest({ "content-length": "4" });
  const response = fakeResponse();
  response.headersSent = true;
  closeAfterUnreadBody(request, response);
  assert.equal(response.getHeader("connection"), undefined);
});

test("the protocol error is the API's own error envelope", () => {
  assert.deepEqual(JSON.parse(PROTOCOL_ERROR_BODY), {
    error: { code: PROTOCOL_ERROR_CODE, message: PROTOCOL_ERROR_MESSAGE },
  });
  assert.equal(PROTOCOL_ERROR_CODE, "BAD_REQUEST");
});

test("the protocol error declares its length, because one path writes it to a socket", () => {
  const headers = protocolErrorHeaders();
  assert.equal(headers["content-length"], String(Buffer.byteLength(PROTOCOL_ERROR_BODY)));
  assert.equal(headers["content-type"], "application/json; charset=utf-8");
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["connection"], "close");
});

test("the protocol error answers through the response", () => {
  const response = fakeResponse();
  sendProtocolError(response);
  assert.equal(response.statusCode, 400);
  assert.equal(response.body, PROTOCOL_ERROR_BODY);
  assert.equal(response.getHeader("content-length"), String(Buffer.byteLength(PROTOCOL_ERROR_BODY)));
});

test("the protocol error writes the same bytes straight to a socket", () => {
  const { socket, written, ended } = fakeSocket();
  writeProtocolError(socket);
  const wire = written.join("");
  assert.match(wire, /^HTTP\/1\.1 400 Bad Request\r\n/);
  assert.ok(wire.includes(`content-length: ${Buffer.byteLength(PROTOCOL_ERROR_BODY)}\r\n`));
  assert.ok(wire.endsWith(PROTOCOL_ERROR_BODY));
  assert.equal(ended.length, 1, "the connection is closed after the answer");
});

test("the guard lets the application answer a request it has taken", () => {
  const guard = createProtocolGuard();
  const { socket, written } = fakeSocket();
  const request = fakeRequest({});
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  guard.clientError(new Error("parse error"), socket);

  assert.deepEqual(written, [], "the transport does not answer over the application's answer");
});

test("the guard answers a request the application never took", () => {
  const guard = createProtocolGuard();
  const { socket, written } = fakeSocket();
  guard.clientError(new Error("parse error"), socket);
  assert.equal(written.length, 1);
  assert.match(written[0] ?? "", /^HTTP\/1\.1 400 Bad Request\r\n/);
});

test("the guard stops answering once the application's answer is finished", () => {
  const guard = createProtocolGuard();
  const { socket } = fakeSocket();
  const request = fakeRequest({});
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);
  // The response finished: the application owes nothing now.
  response.emit("finish");
  const { socket: idle, written } = fakeSocket();
  guard.clientError(new Error("parse error"), idle);
  assert.equal(written.length, 1, "a parser error on an idle connection is answered");
});

test("the guard replaces the application's answer when the parser rejected the request", () => {
  // The request never arrived whole: the parser gave up on it, and the
  // application's answer would be about a request that does not exist. The
  // transport's canonical answer is the one on the wire instead.
  const guard = createProtocolGuard();
  const { socket, written } = fakeSocket();
  const request = fakeRequest({}, { complete: false, destroyed: true });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  guard.clientError(new Error("Parse Error"), socket);
  response.writeHead(401, { "content-type": "application/json" });
  response.end('{"error":{"code":"UNAUTHENTICATED"}}');

  assert.equal(response.statusCode, 400);
  assert.equal(response.body, PROTOCOL_ERROR_BODY);
  assert.equal(written.length, 0, "the answer goes through the response, not the socket");
});

test("the guard leaves the application's answer alone when the request arrived whole", () => {
  // The parser's complaint is about what came *after* this request, so the
  // request itself is fine and the application's answer is the right one.
  const guard = createProtocolGuard();
  const { socket, written } = fakeSocket();
  const request = fakeRequest({}, { complete: true, destroyed: true });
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
  const guard = createProtocolGuard();
  const { socket } = fakeSocket();
  const request = fakeRequest({}, { complete: false, destroyed: false });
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
      assert.equal(response.body, PROTOCOL_ERROR_BODY);
      resolve();
    });
  });
});

test("the guard closes a connection the parser broke", () => {
  // The connection cannot be reused: whatever the client sends next would be
  // read as the tail of a request the server has already answered.
  const guard = createProtocolGuard();
  const { socket, ended } = fakeSocket();
  const request = fakeRequest({}, { complete: true, destroyed: true });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  guard.clientError(new Error("Parse Error"), socket);
  response.emit("finish");

  assert.equal(ended.length, 1, "the connection is closed once the answer is on the wire");
});

test("the guard answers a request that ran out of time with the timeout, not the parse error", () => {
  const guard = createProtocolGuard();
  const { socket, written } = fakeSocket();
  const timeout = Object.assign(new Error("Request timeout"), { code: REQUEST_TIMEOUT_CODE });
  guard.clientError(timeout, socket);
  assert.equal(written.length, 1);
  assert.match(written[0] ?? "", /^HTTP\/1\.1 408 Request Timeout\r\nConnection: close\r\n\r\n$/);
});

test("the timeout is answered even while the application owes an answer", () => {
  // A deadline is the server's own: the connection is over, and the
  // application's answer would only be a second answer to a request that
  // already timed out.
  const guard = createProtocolGuard();
  const { socket } = fakeSocket();
  const request = fakeRequest({});
  request.socket = socket as unknown as IncomingMessage["socket"];
  guard.begin(request, fakeResponse());
  const { socket: timedOut, written } = fakeSocket();
  const timeout = Object.assign(new Error("Request timeout"), { code: REQUEST_TIMEOUT_CODE });
  guard.clientError(timeout, timedOut);
  assert.equal(written.length, 1);
  assert.match(written[0] ?? "", /^HTTP\/1\.1 408 Request Timeout/);
});

test("a connection is answered by the transport at most once", () => {
  // A deadline produces a parser error of its own right after it. Two
  // answers for one request are a protocol violation.
  const guard = createProtocolGuard();
  const { socket, written } = fakeSocket();
  const timeout = Object.assign(new Error("Request timeout"), { code: REQUEST_TIMEOUT_CODE });
  guard.clientError(timeout, socket);
  guard.clientError(new Error("Parse Error"), socket);
  assert.equal(written.length, 1);
});

test("the timeout code is the one the runtimes use", () => {
  assert.equal(REQUEST_TIMEOUT_CODE, "ERR_HTTP_REQUEST_TIMEOUT");
  assert.equal(isRequestTimeout(Object.assign(new Error("x"), { code: REQUEST_TIMEOUT_CODE })), true);
  assert.equal(isRequestTimeout(new Error("x")), false);
  assert.equal(isRequestTimeout(null), false);
});

test("a late application answer after the canonical one is a safe no-op", async () => {
  // The parser rejected a request the application had taken, so the
  // transport's canonical error is the one answer. The application answers
  // anyway — Bun raises the parser error after the application's own chain
  // of promises has run.
  //
  // The application's head is then the **second** one, and a real
  // `ServerResponse` throws when its headers are written twice. The
  // refusal is not worded the same under the two runtimes, so the test
  // asks whether the call throws at all, and not what it says.
  const guard = createProtocolGuard();
  const failures: string[] = [];
  let canonicalWritten = (): void => {};
  const canonical = new Promise<void>((resolve) => {
    canonicalWritten = resolve;
  });
  let lateAnswered = (): void => {};
  const late = new Promise<void>((resolve) => {
    lateAnswered = resolve;
  });

  const server = createServer((request, response) => {
    guard.begin(request, response);
    response.on("error", (error: Error) => {
      failures.push(`response error: ${error.message}`);
    });
    void canonical.then(() => {
      try {
        response.writeHead(401, { "content-type": "application/json" });
      } catch (error) {
        failures.push(`writeHead threw: ${(error as Error).message}`);
      }
      try {
        response.write("late body");
      } catch (error) {
        failures.push(`write threw: ${(error as Error).message}`);
      }
      try {
        response.end("late end");
      } catch (error) {
        failures.push(`end threw: ${(error as Error).message}`);
      }
      lateAnswered();
    });
  });
  server.on("clientError", (error, socket) => {
    guard.clientError(error, socket as unknown as Socket);
    canonicalWritten();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;

  const wire = await new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(buffer);
    }, 500);
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(buffer);
    });
    socket.on("connect", () => {
      socket.write("POST /x HTTP/1.1\r\nHost: h\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n", "latin1");
    });
  });
  await late;

  assert.deepEqual(failures, [], "the late answer does not throw");
  assert.match(wire, /^HTTP\/1\.1 400 Bad Request\r\n/, "the canonical answer is the answer");
  const [head = "", body = ""] = wire.split("\r\n\r\n");
  assert.equal(body, PROTOCOL_ERROR_BODY, "the canonical body is the whole body");
  const declared = /content-length: (\d+)/i.exec(head)?.[1];
  assert.equal(declared, String(Buffer.byteLength(body)), "the answer declares its own length");
  server.close();
  server.closeAllConnections();
});
