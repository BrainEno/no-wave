/**
 * The API's HTTP transport contract: what the transport promises about the
 * connection, and what it answers when a request never reaches the
 * application.
 *
 * **Two things live here, and they are the same thing seen from two sides.**
 *
 * The first is the *connection declaration*. A server that answers a request
 * whose body nobody read, and then says `Connection: keep-alive`, is making a
 * promise it cannot keep: the body is still in the socket, and the next
 * request on that connection starts in the middle of it. ADR 0062 established
 * this discipline for the Web tier, where the lie was fatal under Bun's
 * client and invisible under Node's. The API already applies it on the paths
 * that read or refuse a body — and *not* on the paths that never look at one:
 * the health probes, the 404, the 405, a read that is refused for want of a
 * credential. Those answers kept the connection alive with a body nobody
 * read.
 *
 * The second is the *protocol error*. A request can fail in the HTTP parser
 * before the application ever sees it: a malformed chunk, an unknown transfer
 * encoding, a content length that is not a number, the asterisk-form target.
 * Until now the API installed no `clientError` handler, so the runtime owned
 * that answer — and the two runtimes own it differently. Node writes a
 * bodyless `400 Bad Request` and destroys the socket; Bun writes nothing and
 * lets the application's answer through. The same malformed request therefore
 * got `400` with no body under Node and `401` with a JSON envelope under Bun,
 * and the two runtimes did not even agree on *which* answer won: Node's
 * parser error arrives before the application's answer, Bun's arrives after.
 *
 * The contract this module establishes:
 *
 *   1. A request whose body the API did not read is answered on a connection
 *      that is then closed. The declaration and the behaviour agree.
 *   2. A request the parser rejects is answered with **one** answer, and the
 *      answer is the API's own: `400` with the API's error envelope.
 *   3. Which of the two answers is on the wire does not depend on the
 *      runtime. The question the parser error answers is "what did the
 *      parser reject?", and both runtimes answer it the same way:
 *        - a request that never arrived whole is the transport's to answer,
 *          and the canonical answer replaces the application's;
 *        - a request that did arrive whole is the application's to answer,
 *          and the application's answer stands.
 *      When the application never saw the request at all, the transport
 *      writes the canonical answer itself.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { randomUUID } from "node:crypto";

/** The code the transport uses for a request it could not parse. */
export const PROTOCOL_ERROR_CODE = "BAD_REQUEST";

/** The message that goes with it. It says what happened, not what to do. */
export const PROTOCOL_ERROR_MESSAGE = "The request could not be parsed.";

/**
 * The body of the canonical protocol error.
 *
 * It is the API's own error envelope — `{"error":{"code","message"}}` — so a
 * client that already parses API errors does not need a second parser for the
 * answers the transport produces. It is computed once and frozen: the bytes
 * that reach the wire have to be the same bytes under both runtimes, and a
 * fresh `JSON.stringify` per call would make that a promise rather than a
 * fact.
 */
export const PROTOCOL_ERROR_BODY: string = JSON.stringify({
  error: { code: PROTOCOL_ERROR_CODE, message: PROTOCOL_ERROR_MESSAGE },
});

/**
 * The headers of the canonical protocol error.
 *
 * `content-length` is set explicitly: the answer is written straight to the
 * socket in one of the two paths, and a socket write has no way to frame
 * itself the way `ServerResponse` does.
 */
export function protocolErrorHeaders(): Record<string, string> {
  return {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    connection: "close",
    "content-length": String(Buffer.byteLength(PROTOCOL_ERROR_BODY)),
  };
}

/**
 * Whether the request carries a body that the handler would have to read.
 *
 * `content-length: 0` is a *declaration that there is no body*, not a body.
 * Reverse proxies, API gateways and some HTTP clients add that header to
 * bodyless requests, so testing whether the header is *present* — rather than
 * whether the declared length is greater than zero — made every such request
 * answer 400 on endpoints that take no body at all: ending a device session
 * and deleting an uploaded image became impossible behind a gateway that
 * normalises the header.
 *
 * `transfer-encoding` still counts as a body: a chunked request may carry
 * bytes, and the handler will not read them.
 */
export function requestHasBody(request: IncomingMessage): boolean {
  const declaredLength = request.headers["content-length"];
  return (
    request.headers["transfer-encoding"] !== undefined ||
    (typeof declaredLength === "string" &&
      /^\d+$/.test(declaredLength) &&
      BigInt(declaredLength) > 0n)
  );
}

/**
 * The requests whose body the API read.
 *
 * The body readers are the only places a request's body is consumed, so they
 * are the only places that can say "this body was read, the connection is
 * clean". A `WeakSet` rather than a flag on the request: the request object
 * belongs to the runtime, and the API does not put its own state on it.
 */
const bodiesRead = new WeakSet<IncomingMessage>();

/**
 * Record that the API read this request's body.
 *
 * After this, the connection may be kept alive: there is nothing left in the
 * socket that the next request could start in the middle of.
 */
export function markBodyRead(request: IncomingMessage): void {
  bodiesRead.add(request);
}

/** Whether the API read this request's body. */
export function bodyWasRead(request: IncomingMessage): boolean {
  return bodiesRead.has(request);
}

/**
 * Make the connection declaration honest for an answer that is about to be
 * written.
 *
 * A request that carries a body nobody read must not be answered on a
 * connection the server is about to reuse: the unread bytes are still in the
 * socket, and the next request on that connection would begin in the middle
 * of them. So the answer says `Connection: close`, and the connection is
 * closed after it.
 *
 * This is the API's version of ADR 0062's discipline. It is applied through
 * the response rather than at each answer site, because the sites are many
 * and a discipline that has to be remembered at every one of them is a
 * discipline that will be forgotten at one of them.
 */
export function closeAfterUnreadBody(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  // The headers are already on the wire; there is nothing left to declare.
  if (response.headersSent) return;
  if (!requestHasBody(request)) return;
  if (bodyWasRead(request)) return;
  // Stop reading: the body is not going to be used, and an anonymous caller
  // must not be able to make the server pull an arbitrary amount of data it
  // is going to discard.
  request.pause();
  response.shouldKeepAlive = false;
  response.setHeader("connection", "close");
}

/**
 * Write the canonical protocol error through the response.
 *
 * This is the path a request the application *did* see takes: the
 * asterisk-form target is a request the parser accepts under Node and
 * rejects under Bun, so the application answers it with the same canonical
 * error the transport would have written, and the two runtimes agree.
 */
export function sendProtocolError(response: ServerResponse): void {
  response.writeHead(400, protocolErrorHeaders());
  response.end(PROTOCOL_ERROR_BODY);
}

/**
 * Write the canonical protocol error straight to the socket.
 *
 * The application never saw this request — the parser rejected it before the
 * headers were complete — so there is no response object to answer with.
 * The bytes written here are the same bytes `sendProtocolError` produces, so
 * that the answer does not depend on which of the two paths a request took.
 *
 * The request id is generated here for the same reason: every answer this
 * API gives carries one, and a client that quotes it back should not find
 * that the answers are two different shapes. It correlates nothing — there is
 * no application log for a request the application never saw — but a header
 * that is sometimes there and sometimes not is worse than one that is always
 * there.
 */
export function writeProtocolError(socket: Socket): void {
  const headers = { ...protocolErrorHeaders(), "x-request-id": randomUUID() };
  const head = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\r\n");
  socket.write(
    `HTTP/1.1 400 Bad Request\r\n${head}\r\ndate: ${new Date().toUTCString()}\r\n\r\n${PROTOCOL_ERROR_BODY}`,
    "latin1",
  );
  socket.end();
}

/**
 * The code the runtimes use for a request that ran out of time.
 *
 * A deadline is not a parse error. The runtimes already answer it the same
 * way — `408 Request Timeout` with no body and a closed connection — and
 * that answer is the API's established contract: a client that waited too
 * long gets a `408`, not a `400` and not a reset. So the transport writes
 * the same bytes, rather than the error envelope.
 */
export const REQUEST_TIMEOUT_CODE = "ERR_HTTP_REQUEST_TIMEOUT";

/**
 * Write the timeout answer.
 *
 * The bytes are the ones both runtimes write by default, so the answer does
 * not change when the transport takes the event over — and so the answer
 * does not depend on which runtime is deployed.
 */
function writeRequestTimeout(socket: Socket): void {
  socket.write("HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n", "latin1");
  socket.end();
}

/** Whether a parser error is the request deadline rather than a bad request. */
export function isRequestTimeout(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === REQUEST_TIMEOUT_CODE
  );
}

/**
 * Whether the parser gave up on this request.
 *
 * A request the parser rejected is *aborted*: the message never arrived
 * whole, and the runtime tears the request down. That is not the same as a
 * request whose body has not arrived **yet** — that message is still on its
 * way, and the application may well answer before it does.
 *
 * The two signals are read together, because one of them alone cannot tell
 * the two apart: `complete` says whether the message arrived whole, and
 * `destroyed` says whether the parser gave up on it. Both runtimes agree on
 * both, so the answer does not depend on which runtime is deployed:
 *
 *   - a plain read: complete, not destroyed;
 *   - a read with a body: complete, not destroyed;
 *   - a malformed chunk: not complete, destroyed;
 *   - an unknown transfer encoding: not complete, destroyed;
 *   - a body longer than the request declared: complete, destroyed — the
 *     request itself arrived whole, and it is the *next* one that the
 *     parser rejected.
 */
function requestWasAborted(request: IncomingMessage): boolean {
  return request.complete === false && request.destroyed === true;
}

/**
 * The transport's view of one connection: which requests the application has
 * taken and not yet answered.
 *
 * This is what decides whether a parser error is answered by the transport
 * or by the application. The two runtimes disagree about *when* they say it
 * — Node raises the parser error while the request is still being parsed,
 * Bun raises it after the application's own chain of promises has run — so
 * the decision cannot be "whoever gets there first". It is decided by
 * **what the parser rejected**, and both runtimes agree on that.
 */
export type ProtocolGuard = {
  /**
   * Take a request: install the connection discipline on its response and
   * remember that the application owes an answer.
   */
  begin(request: IncomingMessage, response: ServerResponse): void;
  /**
   * A parser error on a connection.
   *
   * The rule is **one answer per request**, and the cases are answered in
   * the order that keeps that true:
   *
   *   - **The transport already answered this connection.** Nothing more is
   *     written: a deadline produces a parser error of its own right after
   *     it, and two answers for one request are a protocol violation.
   *   - **The request ran out of time.** The deadline is the server's own,
   *     and the answer is `408 Request Timeout` — the one both runtimes
   *     write by default, and the API's established contract. It is written
   *     even while the application owes an answer: the connection is over,
   *     and the application's answer would only be a second answer to a
   *     request that already timed out.
   *   - **The application took a request the parser did not finish.** The
   *     parser rejected *that* request — a malformed chunk, an unknown
   *     transfer encoding — so the transport's canonical answer replaces
   *     the application's. The application's answer would be about a request
   *     that never arrived whole, and the two runtimes disagree about which
   *     of the two answers reaches the client.
   *   - **The application took a request that did arrive whole.** The
   *     parser's complaint is about what came *after* it, so the
   *     application's answer stands — and the connection, which the parser
   *     has broken, is closed once that answer is on the wire.
   *   - **The application already answered.** The answer is on the wire and
   *     the connection is broken, so the transport closes it and writes
   *     nothing. Writing here would put a second answer on a connection
   *     that already has one — and the two runtimes disagree about whether
   *     that second answer reaches the client at all.
   *   - **The application never saw the request.** The transport writes the
   *     canonical answer itself.
   */
  clientError(error: unknown, socket: Socket): void;
};

/**
 * What the guard remembers about a request the application took.
 */
type TakenRequest = {
  /** The request the application took. */
  request: IncomingMessage;
  /**
   * Whether the parser rejected this request.
   *
   * A request the parser rejected never arrived whole, so the transport's
   * canonical answer is the one on the wire — not the application's answer
   * about a request that does not exist.
   */
  rejected: boolean;
};

/**
 * Build the transport's guard for one server.
 */
export function createProtocolGuard(): ProtocolGuard {
  /** The requests the application took and has not answered yet. */
  const taken = new WeakMap<Socket, TakenRequest[]>();
  /** The connections the transport has already answered. */
  const answered = new WeakSet<Socket>();
  /** The connections the application has already answered. */
  const served = new WeakSet<Socket>();
  /** The connections the parser has broken. */
  const broken = new WeakSet<Socket>();

  /** The requests the application took on one connection, oldest first. */
  const stackOf = (socket: Socket): TakenRequest[] => {
    const existing = taken.get(socket);
    if (existing) return existing;
    const stack: TakenRequest[] = [];
    taken.set(socket, stack);
    return stack;
  };

  return {
    begin(request: IncomingMessage, response: ServerResponse): void {
      const socket = request.socket as unknown as Socket;
      const entry: TakenRequest = { request, rejected: false };
      const stack = stackOf(socket);
      stack.push(entry);
      response.once("finish", () => {
        const index = stack.indexOf(entry);
        if (index >= 0) stack.splice(index, 1);
        served.add(socket);
        // A connection the parser has broken cannot be reused: whatever the
        // client sends next would be read as the tail of a request the
        // server has already answered. It is closed here rather than left
        // to the runtime, so that both runtimes close it at the same point.
        if (broken.has(socket)) socket.end();
      });

      // The discipline is applied through the response rather than at each
      // answer site: the sites are many, and a discipline that has to be
      // remembered at every one of them is a discipline that will be
      // forgotten at one of them. `writeHead` is where the headers are
      // stored, and `end` covers the answers that never call it.
      const originalWriteHead = response.writeHead.bind(response);
      const originalWrite = response.write.bind(response);
      const originalEnd = response.end.bind(response);

      /** The application's own answer, held while the parser has not spoken. */
      let heldHead: Parameters<ServerResponse["writeHead"]> | null = null;
      let heldEnd: Parameters<ServerResponse["end"]> | null = null;
      /** Whether the answer has been let out. */
      let released = false;

      /** Write the transport's canonical answer. */
      const writeCanonical = (): void => {
        if (!response.headersSent) originalWriteHead(400, protocolErrorHeaders());
        originalEnd(PROTOCOL_ERROR_BODY);
      };

      /** Write the answer the application meant to write. */
      const writeApplicationAnswer = (): void => {
        if (heldHead) {
          originalWriteHead(...heldHead);
          heldHead = null;
        }
        if (heldEnd) originalEnd(...heldEnd);
      };

      /**
       * Let the answer out.
       *
       * The parser may still reject this request, and the two runtimes
       * disagree about when they say so: Node says so while the request is
       * still being parsed, Bun says so after the application's own chain
       * of promises has run. So an answer for a request that has not
       * arrived whole waits for the parser — one turn of the event loop at
       * most, which is where Bun's parser error arrives, and which every
       * answer would have reached anyway.
       */
      const release = (): void => {
        if (released) return;
        released = true;
        if (answered.has(socket)) return; // the transport answered already
        if (response.destroyed || response.writableEnded) return;
        if (entry.rejected) {
          writeCanonical();
          return;
        }
        writeApplicationAnswer();
      };

      response.writeHead = ((...args: Parameters<ServerResponse["writeHead"]>) => {
        closeAfterUnreadBody(request, response);
        if (entry.rejected) {
          // The transport owns this answer: the parser rejected the
          // request, so the canonical error replaces the application's.
          //
          // If the canonical head is already out, a second head would be a
          // second answer — and the runtime does not ignore it, it
          // **throws**, because the headers are already sent. So the late
          // answer is dropped, and the application is left with a response
          // whose headers are already sent.
          if (response.headersSent) return response;
          originalWriteHead(400, protocolErrorHeaders());
          return response;
        }
        if (request.complete) return originalWriteHead(...args);
        // The message has not arrived whole, so the parser may still reject
        // this request. The answer waits for it.
        heldHead = args;
        return response;
      }) as typeof response.writeHead;
      response.write = ((...args: Parameters<ServerResponse["write"]>) => {
        if (entry.rejected) {
          // The parser rejected this request, so the transport's canonical
          // error is the one answer. A body written now would ride along
          // with it — and the canonical answer declares its own length, so
          // the client would read the two as one malformed body. The body
          // is dropped, and the answer stays the canonical one.
          return false;
        }
        return originalWrite(...args);
      }) as typeof response.write;
      response.end = ((...args: Parameters<ServerResponse["end"]>) => {
        closeAfterUnreadBody(request, response);
        if (entry.rejected) {
          writeCanonical();
          return response;
        }
        if (request.complete) {
          if (heldHead) {
            originalWriteHead(...heldHead);
            heldHead = null;
          }
          return originalEnd(...args);
        }
        heldEnd = args;
        setImmediate(release);
        return response;
      }) as typeof response.end;
    },
    clientError(error: unknown, socket: Socket): void {
      if (answered.has(socket)) return; // one answer from the transport
      if (isRequestTimeout(error)) {
        answered.add(socket);
        writeRequestTimeout(socket);
        return;
      }
      const stack = taken.get(socket) ?? [];
      const current = stack[stack.length - 1];
      if (current) {
        // The application took a request and has not answered it yet.
        broken.add(socket);
        if (current.rejected) return; // the transport owns this answer
        if (!current.request.complete) {
          // The parser rejected *this* request, so the transport's canonical
          // answer is the one on the wire: the application's answer would be
          // about a request that never arrived whole.
          current.rejected = true;
        }
        return;
      }
      if (served.has(socket)) {
        // The application's answer is already on the wire. The connection is
        // broken, so it is closed — but nothing more is written, because a
        // second answer on a connection that already has one is a protocol
        // violation, and the two runtimes disagree about whether that second
        // answer reaches the client at all.
        socket.end();
        return;
      }
      answered.add(socket);
      writeProtocolError(socket);
    },
  };
}
