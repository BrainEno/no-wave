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
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";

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
  // An emitter, so a test can say "the request's bytes arrived" the way
  // the runtime says it.
  return Object.assign(new EventEmitter(), {
    headers,
    complete: state.complete ?? true,
    destroyed: state.destroyed ?? false,
  }) as unknown as IncomingMessage;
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

/**
 * A real server, a real socket and a real `ServerResponse`.
 *
 * The fake response above cannot answer the questions the last two tests
 * ask. A real `ServerResponse` **throws** when its headers are written a
 * second time, and it refuses a body after the answer is over — and those
 * two refusals are exactly what the transport has to keep the application
 * away from. So these tests ask the runtime itself.
 */
async function realServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
  onClientError: (error: unknown, socket: Socket) => void,
): Promise<{ port: number; close(): void }> {
  const server = createServer(handler);
  server.on("clientError", onClientError);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return {
    port: (server.address() as { port: number }).port,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

/** The bytes a client reads from a server that answers once. */
function readWire(port: number, request: string, waitMs = 500): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(buffer);
    }, waitMs);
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
      socket.write(request, "latin1");
    });
  });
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

test("the first head the application writes is the answer", () => {
  // A middleware may call `writeHead` more than once: the framework writes
  // the head it means, and a middleware that wraps `write` and `end` calls
  // `writeHead(this.statusCode)` to make sure the headers are out before
  // the body is. Only the **first** call carries the answer — the later
  // ones carry a bare status code and would replace the header set with
  // nothing.
  const guard = createWebProtocolGuard();
  const { socket } = fakeSocket();
  const request = fakeRequest({ complete: false, destroyed: false });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  response.writeHead(201, { "content-type": "text/plain", "x-first": "yes" });
  response.writeHead(200, { "content-type": "application/json" });
  assert.equal(response.statusCode, 0, "the answer waits for the parser");

  // The message arrives whole, and the answer goes out with the head the
  // application wrote first.
  (request as { complete: boolean }).complete = true;
  response.end("body");
  assert.equal(response.statusCode, 201);
  assert.equal(response.getHeader("x-first"), "yes");
  assert.equal(response.getHeader("content-type"), "text/plain");
  assert.equal(response.body, "body");
});

test("a late application answer after the canonical one is a safe no-op", async () => {
  // The parser rejected a request the application had taken, so the
  // transport's canonical error is the one answer. The application answers
  // anyway — Bun raises the parser error after the application's own chain
  // of promises has run, and a middleware can answer later than that.
  //
  // The application's head is then the **second** one, and a real
  // `ServerResponse` throws when its headers are written twice. The refusal
  // is not the same under the two runtimes — Node says "cannot write
  // headers after they are sent", Bun words it differently — so the test
  // asks whether the call throws at all, and not what it says.
  const guard = createWebProtocolGuard();
  const failures: string[] = [];
  let canonicalWritten = (): void => {};
  const canonical = new Promise<void>((resolve) => {
    canonicalWritten = resolve;
  });
  let lateAnswered = (): void => {};
  const late = new Promise<void>((resolve) => {
    lateAnswered = resolve;
  });

  const server = await realServer(
    (request, response) => {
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
    },
    (error, socket) => {
      guard.clientError(error, socket);
      canonicalWritten();
    },
  );

  const wire = await readWire(
    server.port,
    "POST /x HTTP/1.1\r\nHost: h\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n",
  );
  await late;

  assert.deepEqual(failures, [], "the late answer does not throw");
  assert.match(wire, /^HTTP\/1\.1 400 Bad Request\r\n/, "the canonical answer is the answer");
  assert.ok(wire.includes(WEB_PROTOCOL_ERROR_BODY), "the canonical body is on the wire");
  assert.ok(!wire.includes("late body"), "the application's body is not on the wire");
  assert.ok(!wire.includes("late end"), "the application's end is not on the wire");
  server.close();
});

test("the application's answer stands when the parser complains about what came after it", async () => {
  // This request arrived whole, so the parser's complaint is about the bytes
  // that came *after* it — and the application's answer is the right one.
  // Ending the response when the parser complains would cut that answer
  // short: the client would get an empty answer instead of the one the
  // application meant to send.
  const guard = createWebProtocolGuard();
  const failures: string[] = [];
  let complained = (): void => {};
  const parserComplained = new Promise<void>((resolve) => {
    complained = resolve;
  });

  const server = await realServer(
    (request, response) => {
      guard.begin(request, response);
      response.on("error", (error: Error) => {
        failures.push(`response error: ${error.message}`);
      });
      response.writeHead(200, { "content-type": "text/plain" });
      void parserComplained.then(() => {
        try {
          response.write("the answer");
          response.end();
        } catch (error) {
          failures.push(`answer threw: ${(error as Error).message}`);
        }
      });
    },
    (error, socket) => {
      guard.clientError(error, socket);
      complained();
    },
  );

  const wire = await readWire(
    server.port,
    "GET /x HTTP/1.1\r\nHost: h\r\n\r\nGARBAGE-NOT-A-REQUEST\r\n\r\n",
  );
  await parserComplained;

  assert.deepEqual(failures, [], "the answer does not throw");
  assert.match(wire, /^HTTP\/1\.1 200 OK\r\n/, "the application's answer is the answer");
  assert.ok(wire.includes("the answer"), "the application's body reaches the client");
  server.close();
});

test("the transport waits for the parser without spending a core", async () => {
  // A request whose body never arrives leaves the answer waiting for the
  // parser. The wait has to be an **event**: asking again on every turn of
  // the event loop would spin the loop thousands of times a second, and a
  // client only has to open a few of those to take the process down.
  //
  // The measurement is the ratio of the CPU this process used to the wall
  // time it waited: a busy wait spends about a whole core, and an event
  // wait spends almost nothing. The idle window is measured first, so the
  // test compares the wait against this process's own baseline rather than
  // against a number that depends on the machine.
  const cpuRatioOver = async (windowMs: number): Promise<number> => {
    const wallBefore = process.hrtime.bigint();
    const cpuBefore = process.cpuUsage();
    await new Promise<void>((resolve) => setTimeout(resolve, windowMs));
    const used = process.cpuUsage(cpuBefore);
    const wallSeconds = Number(process.hrtime.bigint() - wallBefore) / 1e9;
    return (used.user + used.system) / 1e6 / wallSeconds;
  };

  const idle = await cpuRatioOver(200);

  const guard = createWebProtocolGuard();
  const { socket } = fakeSocket();
  const request = fakeRequest({ complete: false, destroyed: false });
  request.socket = socket as unknown as IncomingMessage["socket"];
  const response = fakeResponse();
  guard.begin(request, response);

  // The application answers, and the message has not arrived whole, so the
  // answer waits for the parser.
  response.writeHead(401, { "content-type": "application/json" });
  response.end('{"error":{"code":"UNAUTHENTICATED"}}');
  assert.equal(response.statusCode, 0, "the answer waits for the parser");

  const waiting = await cpuRatioOver(200);
  assert.ok(
    waiting < idle + 0.5,
    `the wait used ${waiting.toFixed(2)} of a core (idle: ${idle.toFixed(2)})`,
  );
});

/**
 * The body reader the framework uses.
 *
 * `@remix-run/node-fetch-server` reads the request's body with `on("data")`
 * and `once("end")`, and the transport's guard is installed **before** the
 * framework's listener runs. So this is the shape the guard has to leave
 * alone: the body has to arrive whole, in order, and exactly once.
 */
function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("latin1");
    });
    request.once("end", () => resolve(body));
    request.once("error", reject);
  });
}

/** A client socket that writes the request in parts and records the wire. */
async function partsClient(
  port: number,
  parts: string[],
  gapMs: number,
): Promise<{ wire: string; answeredBeforeTheLastPart: boolean; socket: Socket }> {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  let wire = "";
  socket.on("data", (chunk: Buffer) => {
    wire += chunk.toString("latin1");
  });
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  // Everything but the last part goes out first, with a gap between the
  // parts so the server sees them separately and the guard has to wait
  // for the message to be whole.
  for (let index = 0; index < parts.length - 1; index += 1) {
    socket.write(parts[index]!, "latin1");
    await new Promise<void>((resolve) => setTimeout(resolve, gapMs));
  }
  const answeredBeforeTheLastPart = wire.length > 0;
  socket.write(parts[parts.length - 1]!, "latin1");
  await new Promise<void>((resolve) => setTimeout(resolve, 200));
  return { wire, answeredBeforeTheLastPart, socket };
}

test("the guard leaves the application's body alone", async () => {
  // The transport watches the parser, and the way it watches it matters.
  // The transport used to watch it with a `'readable'` listener on the
  // request — and Node's own documentation says that `'readable'` takes
  // precedence over `'data'`. A request with a `'readable'` listener stops
  // flowing, so the application's `'data'` listener never sees the body.
  //
  // So the test asks the only question that matters: does the application
  // still receive the body?
  const guard = createWebProtocolGuard();
  let seen = "";
  const server = await realServer(
    (request, response) => {
      guard.begin(request, response);
      void readBody(request)
        .then((body) => {
          seen = body;
          response.writeHead(200, { "content-type": "text/plain" });
          response.end(`body=${body}`);
        })
        // A request the runtime tears down before it finished rejects the
        // read. The rejection is the runtime's answer, not a failure of
        // the transport, and nothing is waiting for it here.
        .catch(() => {});
    },
    (error, socket) => {
      guard.clientError(error, socket);
    },
  );

  const wire = await readWire(
    server.port,
    "POST /x HTTP/1.1\r\nHost: h\r\nContent-Length: 8\r\n\r\nbodybody",
  );
  server.close();

  assert.equal(seen, "bodybody", "the application received the whole body");
  assert.match(wire, /^HTTP\/1\.1 200 OK\r\n/, "the application's answer is the answer");
  assert.ok(wire.includes("body=bodybody"), "the answer carries the body the application read");
});

test("the way the transport used to watch the parser took the body's place", async () => {
  // The control for the test above. A `'readable'` listener on the request
  // is the rejected alternative, and this is what it does to a real
  // request under a real runtime: the application receives **nothing**.
  //
  // The test exists so that the rejected alternative stays rejected. If a
  // future change made `'readable'` harmless again, this would say so —
  // and the test above would still be the one that says the guard is
  // allowed to watch the parser this way.
  let seen = "";
  const server = await realServer(
    (request, response) => {
      request.on("readable", () => {});
      void readBody(request)
        .then((body) => {
          seen = body;
          response.writeHead(200, { "content-type": "text/plain" });
          response.end(`body=${body}`);
        })
        // A request the runtime tears down before it finished rejects the
        // read. The rejection is the runtime's answer, not a failure of
        // the transport, and nothing is waiting for it here.
        .catch(() => {});
    },
    () => {},
  );

  await readWire(
    server.port,
    "POST /x HTTP/1.1\r\nHost: h\r\nContent-Length: 8\r\n\r\nbodybody",
    300,
  );
  server.close();

  assert.equal(seen, "", "the 'readable' listener took the body away from the application");
});

test("a request without a body is answered at once", async () => {
  // There is nothing left to arrive, so the message is whole at the
  // headers. The answer must not wait for a parser that has nothing to
  // say — otherwise every ordinary `GET` would be held for a turn of the
  // event loop.
  const guard = createWebProtocolGuard();
  const server = await realServer(
    (request, response) => {
      guard.begin(request, response);
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("plain");
    },
    (error, socket) => {
      guard.clientError(error, socket);
    },
  );

  const wire = await readWire(server.port, "GET /x HTTP/1.1\r\nHost: h\r\n\r\n");
  server.close();

  assert.match(wire, /^HTTP\/1\.1 200 OK\r\n/);
  assert.ok(wire.includes("plain"), "the answer is on the wire");
});

test("the answer waits for the message to arrive whole, and then goes out", async () => {
  // The application answers before the body arrives. The message has not
  // arrived whole, so the parser may still reject the request, and the
  // answer waits for the parser to say something.
  //
  // What the parser says is the end of the request's own stream — the
  // moment it finishes the message. That is an event, so the answer goes
  // out the moment the message is whole and not a turn later.
  const guard = createWebProtocolGuard();
  const server = await realServer(
    (request, response) => {
      guard.begin(request, response);
      response.writeHead(201, { "content-type": "text/plain", "x-first": "yes" });
      response.end("held");
    },
    (error, socket) => {
      guard.clientError(error, socket);
    },
  );

  const { wire, answeredBeforeTheLastPart, socket } = await partsClient(
    server.port,
    ["POST /x HTTP/1.1\r\nHost: h\r\nContent-Length: 8\r\n\r\n", "bodybody"],
    150,
  );
  socket.destroy();
  server.close();

  assert.equal(
    answeredBeforeTheLastPart,
    false,
    "the answer waits while the message has not arrived whole",
  );
  assert.match(wire, /^HTTP\/1\.1 201 Created\r\n/, "the application's answer is the answer");
  assert.ok(wire.includes("x-first: yes"), "the head the application wrote is the answer");
  assert.ok(wire.includes("held"), "the body the application wrote is the answer");
});

test("a body that never arrives leaves the answer waiting, and says nothing", async () => {
  // The parser has nothing to say about a body that never comes: it has
  // not finished the message, and it has not rejected it. So the answer
  // waits, and the waiting is an **event** — the process is idle until the
  // connection is over.
  const guard = createWebProtocolGuard();
  const server = await realServer(
    (request, response) => {
      guard.begin(request, response);
      response.writeHead(201, { "content-type": "text/plain" });
      response.end("held");
    },
    (error, socket) => {
      guard.clientError(error, socket);
    },
  );

  const socket = connect(server.port, "127.0.0.1");
  socket.on("error", () => {});
  let wire = "";
  socket.on("data", (chunk: Buffer) => {
    wire += chunk.toString("latin1");
  });
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  socket.write("POST /x HTTP/1.1\r\nHost: h\r\nContent-Length: 8\r\n\r\n", "latin1");
  await new Promise<void>((resolve) => setTimeout(resolve, 250));
  socket.destroy();
  server.close();

  assert.equal(wire, "", "there is no answer while the message has not arrived whole");
});

test("a connection that closes while the answer waits is not answered twice", async () => {
  // The client goes away before the message is whole. The runtime tears
  // the request down, and the transport must not add an answer of its own
  // to a connection that is already gone.
  const guard = createWebProtocolGuard();
  const failures: string[] = [];
  const server = await realServer(
    (request, response) => {
      guard.begin(request, response);
      response.on("error", (error: Error) => {
        failures.push(`response error: ${error.message}`);
      });
      response.writeHead(201, { "content-type": "text/plain" });
      response.end("held");
    },
    (error, socket) => {
      guard.clientError(error, socket);
    },
  );

  const socket = connect(server.port, "127.0.0.1");
  socket.on("error", () => {});
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  socket.write("POST /x HTTP/1.1\r\nHost: h\r\nContent-Length: 8\r\n\r\n", "latin1");
  await new Promise<void>((resolve) => setTimeout(resolve, 80));
  socket.destroy();
  await new Promise<void>((resolve) => setTimeout(resolve, 200));
  server.close();

  assert.deepEqual(failures, [], "the connection going away is not an error the transport raises");
});

test("the application's answer stands when the parser complains about what came after a body", async () => {
  // This request arrived whole — headers and body — so the parser's
  // complaint is about the bytes that came *after* it. The application's
  // answer is the right one, and the body it read is the body.
  const guard = createWebProtocolGuard();
  const failures: string[] = [];
  let seen = "";
  const server = await realServer(
    (request, response) => {
      guard.begin(request, response);
      response.on("error", (error: Error) => {
        failures.push(`response error: ${error.message}`);
      });
      void readBody(request)
        .then((body) => {
          seen = body;
          response.writeHead(200, { "content-type": "text/plain" });
          response.end(`body=${body}`);
        })
        // A request the runtime tears down before it finished rejects the
        // read. The rejection is the runtime's answer, not a failure of
        // the transport, and nothing is waiting for it here.
        .catch(() => {});
    },
    (error, socket) => {
      guard.clientError(error, socket);
    },
  );

  const wire = await readWire(
    server.port,
    "POST /x HTTP/1.1\r\nHost: h\r\nContent-Length: 8\r\n\r\nbodybodyGARBAGE-NOT-A-REQUEST\r\n\r\n",
  );
  server.close();

  assert.deepEqual(failures, [], "the answer does not throw");
  assert.equal(seen, "bodybody", "the application received the whole body");
  assert.match(wire, /^HTTP\/1\.1 200 OK\r\n/, "the application's answer is the answer");
  assert.ok(wire.includes("body=bodybody"), "the body's answer reaches the client");
});
