/**
 * The Web tier's HTTP transport contract: what the transport promises about
 * the connection, and what it answers when a request never reaches the
 * application.
 *
 * **The same problem the API solved, one tier up.**
 *
 * ADR 0063 gave the API a transport that owns its protocol errors. Before
 * that, the API installed no `clientError` handler, so the *runtime* owned
 * the answer to a request the parser rejected — and the two runtimes owned
 * it differently. Node wrote a bodyless `400 Bad Request` and destroyed the
 * socket; Bun wrote nothing and let the application's answer through. The
 * same malformed bytes therefore produced two different contracts, and the
 * two runtimes did not even agree on *which* answer won: Node's parser
 * error arrived before the application's answer, Bun's after it.
 *
 * The Web tier had **no** `clientError` handler either, and it has the same
 * problem in the same shape. Measured on a raw socket, against the same
 * bytes:
 *
 * | Request | Node | Bun |
 * | --- | --- | --- |
 * | `OPTIONS *` | `200` + the application's answer | `400`, **no body**, `close` |
 *
 * The Web tier's answer to the asterisk-form target is the framework's, and
 * the framework never saw the request — so under Bun the client got a
 * bodyless `400` from the runtime and under Node it got the application's
 * `200`. Nothing in the Web tier chose between them; the runtime did, and
 * the runtime is not the same one in every deployment.
 *
 * **The contract this module establishes.**
 *
 *   1. A request the parser rejects is answered with **one** answer, and
 *      the answer is the Web tier's own: `400` with a JSON error envelope.
 *   2. Which of the two answers is on the wire does not depend on the
 *      runtime. The question the parser error answers is "what did the
 *      parser reject?", and both runtimes answer it the same way:
 *      - a request that never arrived whole is the transport's to answer,
 *        and the canonical answer replaces the application's;
 *      - a request that did arrive whole is the application's to answer,
 *        and the application's answer stands.
 *   3. When the application never saw the request at all, the transport
 *      writes the canonical answer itself.
 *
 * **Why this lives in `web-http` and not in `apps/web-rr`.** The API's
 * equivalent lives in the API's transport package, because the API *is* the
 * transport's only consumer. The Web tier has two: the production server
 * (`apps/web-rr/server.ts`) and the framework's own request listener. The
 * guard is stated once, in the package both of them already depend on, so
 * that the two runtimes cannot drift apart by accident.
 */
import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import { STATUS_CODES } from "node:http";
import type { Socket } from "node:net";
import { randomUUID } from "node:crypto";

/**
 * The arguments of one `writeHead` call.
 *
 * `WriteHeadArguments` cannot be used here: it captures
 * only the **last** overload, and that overload has no status-message
 * parameter at all — so the two-argument shape would look like the only one
 * there is, and the three-argument shape would be a type error rather than
 * a case to handle.
 */
type WriteHeadArguments = [
  statusCode: number,
  statusMessageOrHeaders?: string | OutgoingHttpHeaders,
  headers?: OutgoingHttpHeaders,
];

/**
 * The head call, without the overloads.
 *
 * `writeHead` has two overloads — `writeHead(status, headers)` and
 * `writeHead(status, statusMessage, headers)` — and the guard has to call
 * it with **either** shape, including a shape it built itself. The
 * overloads cannot be spread into, so the call goes through this shape.
 */
type LooseWriteHead = (...args: WriteHeadArguments) => ServerResponse;

/**
 * The standard reason phrase for a status code.
 *
 * The status line is part of the answer, and the two runtimes do not build
 * it the same way: Bun fills in the standard phrase for the status code,
 * and Node writes the phrase the caller passed — which is empty when the
 * caller passed none. So the phrase is looked up here, and the answer is
 * the same answer under both runtimes.
 */
export function standardReasonPhrase(status: number | undefined): string {
  if (typeof status !== "number") return "";
  return STATUS_CODES[status] ?? "";
}

/**
 * The encoding a chunk was written with, when it is one Node knows.
 *
 * The caller may hand over an encoding the runtime does not know — a
 * middleware that wraps `write` and passes an encoding of its own — and
 * `Buffer.from` would **throw** on it. An unknown encoding is treated as
 * "no encoding", which is the default encoding, rather than as an error the
 * application never asked for.
 */
export function bufferEncoding(encoding: unknown): BufferEncoding | undefined {
  if (typeof encoding !== "string") return undefined;
  const known: readonly string[] = [
    "ascii",
    "utf8",
    "utf-8",
    "utf16le",
    "ucs2",
    "ucs-2",
    "base64",
    "base64url",
    "latin1",
    "binary",
    "hex",
  ];
  return known.includes(encoding.toLowerCase())
    ? (encoding.toLowerCase() as BufferEncoding)
    : undefined;
}

/** The code the transport uses for a request it could not parse. */
export const WEB_PROTOCOL_ERROR_CODE = "BAD_REQUEST";

/** The message that goes with it. It says what happened, not what to do. */
export const WEB_PROTOCOL_ERROR_MESSAGE = "The request could not be parsed.";

/**
 * The body of the canonical protocol error.
 *
 * It is the Web tier's own error envelope — `{"error":{"code","message"}}` —
 * so a client that already parses Web errors does not need a second parser
 * for the answers the transport produces. It is computed once and frozen:
 * the bytes that reach the wire have to be the same bytes under both
 * runtimes, and a fresh `JSON.stringify` per call would make that a
 * promise rather than a fact.
 */
export const WEB_PROTOCOL_ERROR_BODY: string = JSON.stringify({
  error: { code: WEB_PROTOCOL_ERROR_CODE, message: WEB_PROTOCOL_ERROR_MESSAGE },
});

/**
 * The headers of the canonical protocol error.
 *
 * `content-length` is set explicitly: the answer is written straight to the
 * socket in one of the two paths, and a socket write has no way to frame
 * itself the way `ServerResponse` does.
 */
export function webProtocolErrorHeaders(): Record<string, string> {
  return {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
    connection: "close",
    "content-length": String(Buffer.byteLength(WEB_PROTOCOL_ERROR_BODY)),
  };
}

/**
 * The code the runtimes use for a request that ran out of time.
 *
 * A deadline is not a parse error. The runtimes already answer it the same
 * way — `408 Request Timeout` with no body and a closed connection — so the
 * transport writes the same bytes rather than the error envelope.
 */
export const WEB_REQUEST_TIMEOUT_CODE = "ERR_HTTP_REQUEST_TIMEOUT";

/** Whether a parser error is the request deadline rather than a bad request. */
export function isWebRequestTimeout(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === WEB_REQUEST_TIMEOUT_CODE
  );
}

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

/**
 * Write the canonical protocol error straight to the socket.
 *
 * The application never saw this request — the parser rejected it before the
 * headers were complete — so there is no response object to answer with.
 * The bytes written here are the same bytes `sendWebProtocolError`
 * produces, so that the answer does not depend on which of the two paths a
 * request took.
 *
 * The request id is generated here for the same reason: a header that is
 * sometimes there and sometimes not is worse than one that is always there.
 */
export function writeWebProtocolError(socket: Socket): void {
  const headers = webProtocolErrorHeadersWithId();
  const head = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\r\n");
  socket.write(
    `HTTP/1.1 400 Bad Request\r\n${head}\r\ndate: ${new Date().toUTCString()}\r\n\r\n${WEB_PROTOCOL_ERROR_BODY}`,
    "latin1",
  );
  socket.end();
}

/**
 * The headers of the canonical protocol error, with a request id.
 *
 * Both paths that answer a request the parser rejected use these headers:
 * the one that writes to a socket and the one that writes through a
 * response. A request id that is sometimes there and sometimes not is worse
 * than one that is always there, and the two answers must be the same
 * answer — the same headers, the same body — whichever path took it.
 */
export function webProtocolErrorHeadersWithId(): Record<string, string> {
  return { ...webProtocolErrorHeaders(), "x-request-id": randomUUID() };
}

/**
 * Write the canonical protocol error through the response.
 *
 * This is the path a request the application *did* see takes: the
 * asterisk-form target is a request the parser accepts under Node and
 * rejects under Bun, so the application answers it with the same canonical
 * error the transport would have written, and the two runtimes agree.
 */
export function sendWebProtocolError(response: ServerResponse): void {
  clearResponseHeaders(response);
  response.writeHead(400, webProtocolErrorHeadersWithId());
  response.end(WEB_PROTOCOL_ERROR_BODY);
}

/**
 * Take every header off a response.
 *
 * `writeHead(status, headers)` **merges** the headers it is given with the
 * ones already set on the response, and the ones already set win for a name
 * that appears in both. So a canonical answer written over a response the
 * application has already touched would carry the application's headers
 * with it — and the canonical answer has to be the *same* answer whether
 * the application touched the response or not.
 *
 * The two runtimes reach that state differently, which is the reason this
 * exists: under Node the parser rejects a malformed request before the
 * application's handler ever runs, and under Bun the handler runs first and
 * the parser's complaint comes afterwards. The answer has to be the same
 * answer under both, so the application's headers are taken off rather than
 * merged in.
 */
export function clearResponseHeaders(response: ServerResponse): void {
  // The response is a real `ServerResponse` in production. A test may hand
  // over a stand-in that does not keep headers at all, and there is
  // nothing to clear on one of those.
  const names = typeof response.getHeaderNames === "function"
    ? response.getHeaderNames()
    : [];
  for (const name of names) {
    response.removeHeader(name);
  }
}

/**
 * Whether the request declares a body at all.
 *
 * `content-length: 0` is a *declaration that there is no body*, not a body:
 * reverse proxies and API gateways add that header to bodyless requests.
 * `transfer-encoding` still counts: a chunked request may carry bytes.
 */
export function webRequestDeclaresBody(request: IncomingMessage): boolean {
  const declaredLength = request.headers["content-length"];
  return (
    request.headers["transfer-encoding"] !== undefined ||
    (typeof declaredLength === "string" &&
      /^\d+$/.test(declaredLength) &&
      BigInt(declaredLength) > 0n)
  );
}

/**
 * Whether the message arrived whole.
 *
 * `request.complete` says whether the parser finished the message, but it
 * is **late** for a message without a body: the runtime only sets it when
 * the request stream ends, and a handler that answers without reading the
 * body runs before that. So `complete` is false for a plain `GET` at the
 * moment the handler answers — and a transport that waits for it would hold
 * every bodyless answer forever.
 *
 * A message without a body is whole as soon as its headers are, and both
 * runtimes agree on that: there is nothing left to arrive. A message with a
 * body is whole when the parser says so, which is what `complete` means.
 *
 * So the two are read together:
 *
 *   - no declared body: whole at the headers;
 *   - a declared body: whole when the parser says `complete`.
 */
export function webMessageArrivedWhole(request: IncomingMessage): boolean {
  if (request.complete) return true;
  if (!webRequestDeclaresBody(request)) return true;
  return false;
}

/**
 * The shape of the request's own `push`, which is how the parser fills the
 * request's stream.
 *
 * `Parameters` is used rather than a written-out `any`: the type is the
 * runtime's, and the runtime's is what the transport has to keep working
 * with.
 */
type RequestPush = IncomingMessage["push"];

/**
 * Watch the request for the moment the parser finishes the message.
 *
 * **The parser announces it, and this is how the transport hears it.**
 *
 * `request.complete` says whether the parser finished the message, but it is
 * a **property**: nothing announces the moment it flips. A transport that
 * asks for it in a loop spends a whole core on every connection waiting for
 * a body that never comes — and a client only has to open a few of those to
 * take the process down. Asking for it *once* per turn of the event loop is
 * the same thing with extra steps.
 *
 * The other way round is worse. Node's own documentation says that
 * `'readable'` takes precedence over `'data'`: a request with a `'readable'`
 * listener stops flowing, and the application's `'data'` listener never sees
 * the body. Measured against a real socket, under **both** runtimes, the
 * application received **zero bytes** — the transport's own watcher had taken
 * the body away from the application. A transport that watches the parser
 * this way is not watching the parser; it is stealing the request.
 *
 * So the transport watches the parser where the parser speaks. Node's parser
 * does two things when it finishes a message (`lib/_http_common.js`):
 *
 *     stream.complete = true;
 *     stream.push(null);
 *
 * The second is the end of the request's own stream, and it is the moment
 * the message is whole. The runtime calls `push` **on the request**, so the
 * transport can hear the parser by watching that one call — without taking
 * the stream's flow away and without touching the application's body.
 *
 * Bun does the same thing at the same point: measured against a real socket,
 * the application still received every byte of the body, and the watch fired
 * exactly when the parser finished the message. That is what makes it a
 * contract rather than a detail of one runtime.
 *
 * The watch is installed before the parser can finish the message: the
 * runtime emits the request's event, the application takes the request, and
 * only then does the parser reach the end of it.
 */
export function watchForWholeMessage(
  request: IncomingMessage,
  onWhole: () => void,
): void {
  const original: RequestPush = request.push;
  // A stand-in for the request may not have one. Without it there is
  // nothing to watch, and the transport waits for the parser's complaint
  // instead.
  if (typeof original !== "function") return;
  const watched: RequestPush = function watchedPush(
    this: IncomingMessage,
    chunk: Parameters<RequestPush>[0],
    encoding?: Parameters<RequestPush>[1],
  ): boolean {
    const pushed = original.call(this, chunk, encoding);
    // `null` is the end of the stream: the parser has finished the message.
    if (chunk === null) onWhole();
    return pushed;
  };
  request.push = watched;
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
export function webRequestWasAborted(request: IncomingMessage): boolean {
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
export type WebProtocolGuard = {
  /**
   * Take a request: remember that the application owes an answer.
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
   *     write by default. It is written even while the application owes an
   *     answer: the connection is over, and the application's answer would
   *     only be a second answer to a request that already timed out.
   *   - **The application took a request the parser did not finish.** The
   *     parser rejected *that* request, so the transport's canonical answer
   *     replaces the application's. The application's answer would be about
   *     a request that never arrived whole, and the two runtimes disagree
   *     about which of the two answers reaches the client.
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
  /**
   * Let this request's answer out, now that the parser has spoken.
   *
   * The parser's complaint arrives on the guard's own event, so the guard
   * has to be able to reach the answer that is waiting for it. Without this
   * the answer would sit in the buffer until the next turn of the event
   * loop — which is late enough that a client with a short timeout has
   * already given up.
   */
  release: () => void;
};

/**
 * Build the transport's guard for one server.
 */
export function createWebProtocolGuard(): WebProtocolGuard {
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
      const entry: TakenRequest = { request, rejected: false, release: () => {} };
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

      // The guard wraps `writeHead` and `end`, and it has to be able to let
      // the *other* disciplines run when the answer is let out. The
      // connection discipline replaces `writeHead` too, and it must be
      // **outside** this one — the guard decides whether the headers go out
      // at all, and the discipline only adjusts a header set that is going
      // out.
      //
      // The chain therefore runs from the outside in: the guard is installed
      // first, the connection discipline second, and each replacement calls
      // the one it replaced. When the guard lets an answer out, it has to go
      // **through** the discipline — so it calls the response's current
      // `writeHead`, which is the disciplined one.
      //
      // That would recurse: the discipline calls the guard's replacement
      // again, which would hold the answer a second time. So the release
      // path sets a flag, and the guard's own replacement passes straight
      // through while the flag is set. The flag is what makes "let it out"
      // different from "hold it".
      const runtimeWriteHead = response.writeHead.bind(response) as LooseWriteHead;
      const runtimeWrite = response.write.bind(response);
      const runtimeEnd = response.end.bind(response);

      /** Whether an answer is being let out through the chain. */
      let lettingOut = false;

      /** The application's own answer, held while the parser has not spoken. */
      let heldHead: WriteHeadArguments | null = null;
      /** The body the application wrote while the answer was held. */
      let heldBody: Buffer[] = [];
      /** Whether the answer has been let out. */
      let released = false;
      /** Whether the application has finished writing its answer. */
      let ended = false;
      /**
       * Whether the application has answered and the answer is waiting for
       * the parser.
       *
       * Until the application has answered, there is nothing to wait for:
       * the request's bytes may arrive at any time, and the answer is the
       * application's to write.
       */
      let waitingForTheParser = false;

      /**
       * Whether the transport's canonical answer is already on the wire.
       *
       * It is written **once**. The contract is one answer per request, and
       * a second write would be a second answer.
       */
      let canonicalSent = false;

      /**
       * Write the transport's canonical answer.
       *
       * It goes through the response's own `writeHead`, so that the
       * connection discipline still adjusts the header set on the way out.
       * The canonical headers already say `close`, and the discipline says
       * it too.
       */
      const writeCanonical = (): void => {
        if (canonicalSent) return;
        canonicalSent = true;
        if (!response.headersSent) {
          // The application's own headers are taken off first: the
          // canonical answer replaces the application's answer, and a
          // header the application set would otherwise ride along with it.
          // The two runtimes reach that state differently — under Node the
          // parser rejects the request before the handler runs, and under
          // Bun the handler runs first — so the answer has to be made the
          // same here rather than left to whichever runtime is deployed.
          clearResponseHeaders(response);
          lettingOut = true;
          try {
            response.writeHead(400, webProtocolErrorHeadersWithId());
          } finally {
            lettingOut = false;
          }
        }
        lettingOut = true;
        try {
          runtimeEnd(WEB_PROTOCOL_ERROR_BODY);
        } finally {
          lettingOut = false;
        }
      };

      /**
       * Write a head through the response's **current** `writeHead`.
       *
       * The connection discipline is installed after the guard, so the
       * response's own `writeHead` is the disciplined one, and the answer
       * has to go through it — the discipline only adjusts a header set that
       * is going out. The call is made at the moment it happens, not when
       * the guard was installed, because the replacement is not there yet.
       */
      const writeHeadThrough = (args: WriteHeadArguments): ServerResponse =>
        (response.writeHead as unknown as LooseWriteHead)(...args);

      /**
       * Write the answer the application meant to write.
       *
       * The head is written first — through the response's own `writeHead`,
       * so the connection discipline still adjusts it — and then the body
       * that was buffered while the answer was held.
       */
      const writeApplicationAnswer = (): void => {
        if (heldHead) {
          const head = heldHead;
          heldHead = null;
          lettingOut = true;
          try {
            writeHeadThrough(withReasonPhrase(head));
          } finally {
            lettingOut = false;
          }
        }
        for (const chunk of heldBody) {
          lettingOut = true;
          try {
            runtimeWrite(chunk);
          } finally {
            lettingOut = false;
          }
        }
        heldBody = [];
        lettingOut = true;
        try {
          runtimeEnd();
        } finally {
          lettingOut = false;
        }
      };

      /**
       * Let the answer out.
       *
       * The parser may still reject this request, and the two runtimes
       * disagree about **when** they say so:
       *
       *   - Node raises the parser error while the request is still being
       *     parsed — synchronously, before the application's own answer
       *     reaches the socket;
       *   - Bun raises it later, after the application's chain of promises
       *     has run.
       *
       * So "one turn of the event loop" is not a safe answer on its own: it
       * is enough for Bun and it is more than enough for Node, but it is
       * not enough when the parser has not had its turn **yet** — a request
       * whose body nobody read leaves the parser waiting for bytes that
       * never come, and the error arrives on the next turn of the event
       * loop *after* that.
       *
       * The answer therefore waits for the parser to **say something**,
       * rather than for a fixed amount of time. Two things say it:
       *
       *   - the parser rejected the request (`clientError`), and the
       *     canonical answer replaces the application's;
       *   - the parser finished the message, and the application's answer
       *     is the right one.
       *
       * The wait is bounded: the connection's own deadline ends it, and so
       * does the client going away. A request that never finishes its
       * headers is answered by the runtime's own timeout, and the transport
       * answers that one too.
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

      /**
       * Let the answer out if the parser has already spoken.
       *
       * The parser may have finished the message before the application
       * answered — a body that arrived with the headers, say — and then
       * there is nothing to wait for, and the answer goes out at once.
       *
       * Otherwise the answer waits, and the wait is an **event**: the
       * parser's own announcement that the message is whole, or the
       * parser's complaint. Polling for the complaint would spend a whole
       * core on every connection that is waiting for a body it never sent
       * — and a client only has to open a few of those to take the process
       * down.
       */
      const releaseWhenTheParserHasSpoken = (): void => {
        if (released) return;
        if (entry.rejected || answered.has(socket)) {
          release();
          return;
        }
        if (webMessageArrivedWhole(request)) {
          // The message arrived whole. The parser has nothing to complain
          // about, and the application's answer is the right one.
          release();
          return;
        }
        // The parser has not spoken yet, so the answer waits for it. The
        // watch below is what wakes the answer up.
      };

      /**
       * The parser announces that the message is whole, and the answer that
       * was waiting for that goes out now.
       *
       * The watch is the parser's own announcement — the end of the
       * request's stream — and not a question asked on every turn of the
       * event loop. A request whose body never arrives leaves the answer
       * waiting, and the waiting costs nothing: the process is idle until
       * the parser speaks or the connection is over.
       *
       * The answer is only let out when there **is** an answer waiting. A
       * request the application has not answered yet has nothing to let
       * out, and ending the response then would answer a question nobody
       * asked.
       */
      watchForWholeMessage(request, () => {
        if (released || !waitingForTheParser) return;
        release();
      });

      // The parser reaches the guard through `clientError`, and it has to be
      // able to let this request's answer out at that moment.
      entry.release = release;

      /**
       * The head with a reason phrase in it.
       *
       * The status line is part of the answer, and the two runtimes do not
       * build it the same way: Bun fills in the standard phrase for the
       * status code, and Node writes the phrase the caller passed — which
       * is empty when the caller passed none. So the phrase is filled in
       * here, and the answer is the same answer under both runtimes.
       *
       * A caller that passed a phrase of its own keeps it: the phrase is
       * only filled in when there is none.
       */
      const withReasonPhrase = (args: WriteHeadArguments): WriteHeadArguments => {
        const status = args[0];
        const given = args[1];
        if (typeof given === "string" && given.length > 0) return args;
        const phrase = standardReasonPhrase(status);
        if (!phrase) return args;
        // The two-argument shape is `writeHead(status, headers)`, and the
        // header set is the second argument — so the phrase goes into the
        // status message instead of taking the header set's place.
        if (args.length <= 1) return [status];
        if (typeof given === "string") {
          return [status, phrase, args[2]];
        }
        response.statusMessage = phrase;
        return args;
      };

      /**
       * The bytes of a body chunk.
       *
       * The chunk may be a string or any byte array, and the two runtimes
       * do not agree on which one they hand over: Node passes a `Buffer`,
       * Bun passes a `Uint8Array`. Both are byte arrays, and a byte array
       * that is stringified becomes a list of numbers — so the chunk is
       * copied as bytes rather than as text.
       */
      const chunkBytes = (chunk: unknown, encoding: unknown): Buffer => {
        if (typeof chunk === "string") {
          return Buffer.from(chunk, bufferEncoding(encoding));
        }
        if (chunk instanceof Uint8Array) return Buffer.from(chunk);
        if (chunk === undefined || chunk === null) return Buffer.alloc(0);
        return Buffer.from(String(chunk));
      };

      /**
       * Hold the answer's head, if it is not held already.
       *
       * A middleware may call `writeHead` more than once: the framework
       * writes the head it means, and a middleware that wraps `write` and
       * `end` calls `writeHead(this.statusCode)` to make sure the headers
       * are out before the body is. Only the **first** call carries the
       * answer — the later ones carry a bare status code and would replace
       * the header set with nothing. So the first call wins and the later
       * ones are ignored.
       */
      const holdHead = (args: WriteHeadArguments): void => {
        if (heldHead) return;
        heldHead = args;
      };

      response.writeHead = ((...args: WriteHeadArguments) => {
        // The answer is being let out: the guard's decision has been made
        // already, so this call goes straight to the bottom of the chain.
        if (lettingOut) return runtimeWriteHead(...args);
        if (entry.rejected) {
          // The transport has already answered this request: the canonical
          // error is on the wire, because the parser rejected a request
          // that never arrived whole. The application's answer would be the
          // second one, and the contract is one answer per request.
          //
          // A second head is not quietly ignored by the runtime — it
          // **throws**. The headers are already out, and both runtimes
          // refuse to write them twice; only the wording of the refusal
          // differs. So the late answer is dropped here, and the
          // application is left with a response whose headers are already
          // sent — the same thing every other answer path tells it.
          return response;
        }
        if (webMessageArrivedWhole(request)) {
          // The reason phrase is part of the status line, and the two
          // runtimes do not build it the same way — so it is filled in here
          // rather than left to whichever runtime happens to be deployed.
          return runtimeWriteHead(...withReasonPhrase(args));
        }
        // The message has not arrived whole, so the parser may still reject
        // this request. The answer waits for it.
        holdHead(args);
        return response;
      }) as typeof response.writeHead;

      response.write = ((...args: Parameters<ServerResponse["write"]>) => {
        if (lettingOut) return runtimeWrite(...args);
        if (entry.rejected) {
          // The parser rejected this request: the application's answer is
          // about a request that never arrived whole, and it does not go
          // out. The canonical answer replaces it.
          return false;
        }
        if (webMessageArrivedWhole(request)) return runtimeWrite(...args);
        // The body is buffered rather than written: writing it would put
        // the headers on the wire, and the headers are what the parser may
        // still replace.
        heldBody.push(chunkBytes(args[0], args[1]));
        return true;
      }) as typeof response.write;

      response.end = ((...args: Parameters<ServerResponse["end"]>) => {
        if (lettingOut) return runtimeEnd(...args);
        if (entry.rejected) {
          writeCanonical();
          return response;
        }
        if (webMessageArrivedWhole(request)) {
          if (heldHead) {
            const head = heldHead;
            heldHead = null;
            runtimeWriteHead(...head);
          }
          return runtimeEnd(...args);
        }
        // The answer's body is buffered, and the answer waits for the
        // parser: the parser's own announcement that the message is whole,
        // or the parser's complaint. Both are events, and both are the
        // runtime's own.
        if (args[0] !== undefined && args[0] !== null) {
          heldBody.push(chunkBytes(args[0], args[1]));
        }
        if (!ended) {
          ended = true;
          waitingForTheParser = true;
          releaseWhenTheParserHasSpoken();
        }
        return response;
      }) as typeof response.end;
    },
    clientError(error: unknown, socket: Socket): void {
      if (answered.has(socket)) return; // one answer from the transport
      if (isWebRequestTimeout(error)) {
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
        if (!webMessageArrivedWhole(current.request)) {
          // The parser rejected *this* request, so the transport's canonical
          // answer is the one on the wire: the application's answer would be
          // about a request that never arrived whole.
          current.rejected = true;
          // The parser has spoken, so the answer that was waiting for it
          // can go out now — as the canonical error, because the parser
          // rejected this request.
          current.release();
          return;
        }
        // The request arrived whole, so the parser's complaint is about
        // what came *after* it, and the application's answer is the right
        // one. It is deliberately **not** released here.
        //
        // Releasing it would end the response while the application is
        // still writing it, and the client would get an empty answer
        // instead of the one the application meant to send: a request that
        // arrived whole would be answered with a body of zero bytes.
        // The connection the parser broke is closed once that answer is on
        // the wire — the `finish` handler in `begin` does that, and it is
        // the same order the contract states: the answer first, the close
        // after it.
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
      writeWebProtocolError(socket);
    },
  };
}
