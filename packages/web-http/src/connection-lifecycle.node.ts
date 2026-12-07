/**
 * The connection lifecycle contract, measured at the protocol level.
 *
 * The Web tier refuses a lot of writes: a cross-origin write, a write without
 * a session, a write with the wrong method, a write with a body nobody read.
 * Every one of those refusals happens **while the request body is still
 * unread**, and an unread body means the socket still holds bytes that belong
 * to the request that was just refused.
 *
 * That puts the server in a corner with two honest ways out:
 *
 *   - **Read the body.** Then the socket is clean and the connection can be
 *     reused. This costs the server whatever the body is, and ADR 0058
 *     decided the API must not do that for an anonymous caller: a refusal
 *     must not be a way to make the server swallow an arbitrary amount of
 *     data it is going to throw away.
 *   - **Close the connection.** Then the bytes never become the next request.
 *     This costs the client one round trip, and it is the API's choice.
 *
 * Either way, the **response has to say which one happened**. A server that
 * says `Connection: keep-alive` and then closes the socket has told the
 * client something false, and the client is entitled to believe it: a client
 * with a connection pool puts the connection back in the pool, and the next
 * request on it fails with `ECONNRESET` instead of being answered.
 *
 * That is not a client bug. It is what a pooled client is *for*. Node's
 * client happens to recover from a connection that dies under it; Bun's does
 * not. A server must not depend on which one it has.
 *
 * This module states the contract and measures it. The measurement is done on
 * a raw socket, because the thing under test is the socket: `fetch` hides
 * connection reuse behind a pool, and a pool's behaviour is exactly what
 * differs between the runtimes.
 */
import { connect } from "node:net";

/** One request in a connection-lifecycle probe. */
export type LifecycleProbeRequest = {
  /** The request line's path. */
  readonly path: string;
  /** The request method. Defaults to `GET`. */
  readonly method?: string;
  /** The request body. `undefined` means no body at all. */
  readonly body?: string;
  /** Extra request headers. */
  readonly headers?: Readonly<Record<string, string>>;
};

/** What one probe request looked like, from the wire. */
export type LifecycleResponse = {
  /** The HTTP status code, or `null` when no response arrived. */
  readonly status: number | null;
  /** The `Connection` header as the server sent it, lowercased. */
  readonly connection: string | null;
  /** The raw response head (status line and headers), for the report. */
  readonly head: string;
  /** Whether the server closed the connection after this response. */
  readonly closed: boolean;
  /** The transport error, when the connection failed instead of answering. */
  readonly error: string | null;
};

/** What one probe measured. */
export type LifecycleObservation = {
  /** The first request's answer. */
  readonly first: LifecycleResponse;
  /** The second request's answer, sent on the same connection. */
  readonly second: LifecycleResponse;
  /** Whether the two requests shared one connection. */
  readonly reusedConnection: boolean;
};

/**
 * The connection header values a server may send.
 *
 * `close` and `keep-alive` are the two the contract talks about. A response
 * with neither is HTTP/1.0 behaviour and is treated as "close", because that
 * is what it means: the connection ends at the end of this response.
 */
export const CONNECTION_CLOSE = "close";
export const CONNECTION_KEEP_ALIVE = "keep-alive";

/** What the contract says about a server's declaration. */
export type ConnectionDeclaration = "close" | "keep-alive" | "absent";

/**
 * Read the `Connection` header out of a response head.
 *
 * The header is compared case-insensitively and its value is trimmed: a
 * server that writes `Connection: Close` means the same thing as one that
 * writes `connection: close`.
 */
export function connectionDeclaration(head: string): ConnectionDeclaration {
  const match = /(^|\r?\n)connection:[ \t]*(close|keep-alive)[ \t]*(\r?\n|$)/i.exec(head);
  if (!match) return "absent";
  return match[2].toLowerCase() as ConnectionDeclaration;
}

/**
 * Whether a declaration means the connection ends with this response.
 *
 * An absent declaration means `close`: HTTP/1.0's default, and the only safe
 * reading for a response that did not promise a reusable connection.
 */
export function declarationEndsConnection(declaration: ConnectionDeclaration): boolean {
  return declaration !== CONNECTION_KEEP_ALIVE;
}

/**
 * Whether the observation satisfies the contract.
 *
 * The contract is a single sentence: **the declaration and the behaviour must
 * agree.**
 *
 *   - The server said `keep-alive`, so the connection must still be usable:
 *     the second request has to be answered.
 *   - The server said `close` (or said nothing), so the connection must be
 *     gone: the second request must *not* be answered, because the client
 *     was told not to send it.
 *
 * A server that says `keep-alive` and closes the socket fails this check,
 * and so does a server that says `close` and keeps the socket open with an
 * unread body still on it — the bytes would become the next request.
 */
export function declarationMatchesBehaviour(observation: LifecycleObservation): {
  readonly satisfied: boolean;
  readonly reason: string;
} {
  const declaration = connectionDeclaration(observation.first.head);
  const closed = observation.first.closed;
  if (declaration === CONNECTION_KEEP_ALIVE && closed) {
    return {
      satisfied: false,
      reason:
        "the response promised a reusable connection and the server closed it anyway",
    };
  }
  if (declaration === CONNECTION_KEEP_ALIVE && !closed && observation.second.status === null) {
    return {
      satisfied: false,
      reason:
        "the response promised a reusable connection and the next request on it was never answered",
    };
  }
  if (declaration !== CONNECTION_KEEP_ALIVE && !closed && observation.second.status !== null) {
    return {
      satisfied: false,
      reason:
        "the response declared the connection closed but the server answered another request on it",
    };
  }
  return {
    satisfied: true,
    reason: declaration === CONNECTION_KEEP_ALIVE
      ? "the connection was promised and kept"
      : "the connection was declared closed and closed",
  };
}

/** One parsed response, and how many bytes of the stream it occupied. */
type ParsedResponse = {
  head: string;
  status: number | null;
  /** How many bytes of the raw stream this response (head and body) took. */
  length: number;
};

/**
 * How many bytes of body a response declares.
 *
 * `null` means the body length is not known from the head alone, which is
 * the chunked case: the body ends at the terminating zero-length chunk.
 */
function declaredBodyLength(head: string): number | null {
  const length = /\r\ncontent-length:[ \t]*(\d+)/i.exec(head);
  if (length) return Number(length[1]);
  if (/\r\ntransfer-encoding:[ \t]*chunked/i.test(head)) return null;
  return 0;
}

/**
 * Parse the responses that have arrived so far.
 *
 * The parser is incremental and re-runs over the whole buffer each time,
 * because the probe does not know how a response is framed until it reads
 * the head: `content-length` and `chunked` are both legal, and the two need
 * different amounts of the stream.
 */
export function parseResponses(buffer: string): ParsedResponse[] {
  const responses: ParsedResponse[] = [];
  let offset = 0;
  for (;;) {
    const boundary = buffer.indexOf("\r\n\r\n", offset);
    if (boundary < 0) break;
    const head = buffer.slice(offset, boundary + 4);
    const status = /^HTTP\/1\.[01] (\d{3})/i.exec(head);
    const bodyLength = declaredBodyLength(head);
    let consumed = boundary + 4;
    if (bodyLength === null) {
      // A chunked body ends at the zero-length chunk, followed by the
      // trailer's own blank line.
      const terminator = /\r\n0\r\n\r\n/.exec(buffer.slice(consumed));
      if (!terminator) break;
      consumed += terminator.index + terminator[0].length;
    } else {
      if (buffer.length < consumed + bodyLength) break;
      consumed += bodyLength;
    }
    responses.push({
      head,
      status: status ? Number(status[1]) : null,
      length: consumed - offset,
    });
    offset = consumed;
  }
  return responses;
}

/**
 * Probe one server's connection lifecycle.
 *
 * Two requests go down **one** socket: the first is the one under test (the
 * refusal, with a body nobody read), the second is a plain `GET` that shows
 * whether the connection was still usable afterwards.
 *
 * The probe never asserts anything itself — it reports what it saw, and
 * {@link declarationMatchesBehaviour} judges it. A probe that both measured
 * and judged would hide the measurement, and the measurement is the part a
 * reader wants to check.
 *
 * `closeGraceMs` is how long the probe waits for the server's close to
 * arrive after a response, so that "the connection ended" is **observed**
 * rather than inferred. It defaults to sixty milliseconds, which is far more
 * than the close actually takes and short enough not to slow a caller down.
 */
export async function probeConnectionLifecycle(options: {
  readonly host: string;
  readonly port: number;
  readonly first: LifecycleProbeRequest;
  readonly second?: LifecycleProbeRequest;
  readonly timeoutMs?: number;
  readonly closeGraceMs?: number;
}): Promise<LifecycleObservation> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  // How long the probe waits for the server's close to arrive after a
  // response. It is a grace period, not a timeout: the wait ends the moment
  // the close does arrive, and only runs its course when the connection is
  // staying open.
  //
  // Sixty milliseconds is comfortably more than the close takes (measured at
  // about one) and short enough that a probe of a connection that stays open
  // does not slow the caller down.
  const closeGraceMs = options.closeGraceMs ?? 60;
  const socket = connect(options.port, options.host);
  let buffer = "";
  let closed = false;
  let transportError: string | null = null;

  const write = (request: LifecycleProbeRequest): void => {
    const method = request.method ?? "GET";
    const body = request.body;
    const headers: string[] = [`${method} ${request.path} HTTP/1.1`];
    headers.push(`Host: ${options.host}:${options.port}`);
    headers.push("Connection: keep-alive");
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      headers.push(`${name}: ${value}`);
    }
    if (body !== undefined) {
      headers.push("Content-Type: application/json");
      headers.push(`Content-Length: ${Buffer.byteLength(body)}`);
    }
    socket.write(`${headers.join("\r\n")}\r\n\r\n${body ?? ""}`);
  };

  /**
   * Resolve once the predicate holds, the socket closes, or time runs out.
   *
   * `limitMs` is separate from the probe's own timeout: a probe that waited
   * its whole budget every time would make every call slow, and the slow
   * calls are the ones where nothing arrived — which is exactly the case the
   * caller wants to know about quickly.
   */
  const until = async (predicate: () => boolean, limitMs = timeoutMs): Promise<void> => {
    const deadline = Date.now() + limitMs;
    while (Date.now() < deadline) {
      if (predicate() || closed || transportError !== null) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
  };

  socket.setTimeout(timeoutMs, () => {
    transportError = transportError ?? "timeout";
    socket.destroy();
  });
  socket.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
  });
  socket.on("error", (error: Error) => {
    transportError = transportError ?? error.message;
  });
  socket.on("close", () => {
    closed = true;
  });

  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });

  write(options.first);
  await until(() => parseResponses(buffer).length >= 1);

  // Let the server's close arrive **before** the connection's state is
  // sampled.
  //
  // The response and the FIN that follows it are two separate events, and the
  // second one lands a moment after the first — measured at about a
  // millisecond, but a moment is a moment. Sampling the moment the response
  // was parsed reports a connection that is about to close as still open, and
  // the report then says a server that closed correctly kept its connection.
  // The two runtimes deliver the events close together, but not identically,
  // so the probe must not depend on the order.
  //
  // The wait is bounded and short on purpose: a server that keeps the
  // connection open is not going to close it in the next moment, and the
  // probe must not hold the caller for its whole budget to find that out.
  // It returns the moment the close does arrive.
  await until(() => false, closeGraceMs);

  const closedAfterFirst = closed;
  const errorAfterFirst = transportError;
  if (options.second && !closedAfterFirst && errorAfterFirst === null) {
    write(options.second);
    await until(() => parseResponses(buffer).length >= 2);
  }
  // The second response may be the last thing on the connection, so the
  // close that follows it is given the same moment to arrive.
  await until(() => false, closeGraceMs);

  const responses = parseResponses(buffer);
  const first = describeResponse(responses[0], closedAfterFirst, errorAfterFirst);
  const second = describeResponse(responses[1], closed, transportError);
  return {
    first,
    second,
    reusedConnection: second.status !== null,
  };
}

/** Turn a parsed response into the fields the contract talks about. */
function describeResponse(
  response: ParsedResponse | undefined,
  closed: boolean,
  error: string | null,
): LifecycleResponse {
  const head = response?.head ?? "";
  const declaration = connectionDeclaration(head);
  return {
    status: response?.status ?? null,
    connection: declaration === "absent" ? null : declaration,
    head,
    closed,
    error,
  };
}
