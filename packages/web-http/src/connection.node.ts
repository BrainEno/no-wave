/**
 * A connection that still holds an unread request body must not go back to
 * the pool.
 *
 * The rule exists because of what HTTP actually is: a connection carries a
 * **stream** of requests, and the next request on a connection starts where
 * the last one stopped. When a server answers a request without reading its
 * body, the bytes of that body are still in the socket's receive buffer. If
 * the server then reuses the connection, those bytes are read as the beginning
 * of the *next* request — and the connection is corrupt.
 *
 * So a server that answers without reading has exactly two honest options:
 * read the body, or close the connection. The API chooses to close it, and
 * says so with `Connection: close` (ADR 0058): an anonymous caller must not be
 * able to make the server read an arbitrary amount of data it is going to
 * discard.
 *
 * The Web tier had no such rule. It answered a refused write — a cross-origin
 * write, a write without a session, a write with the wrong method — while the
 * body was still unread, and then let the connection go away **without saying
 * so**: the response claimed `Connection: keep-alive` and the socket was
 * closed a moment later. A client that believes the connection is reusable
 * puts it back in its pool, and the *next* request on that pooled connection
 * fails. Node's client survives a connection that dies under it; Bun's client
 * does not, and reports `ECONNRESET` instead of the answer the server sent.
 *
 * That is not a Bun bug the Web tier can fix, and it is not a Node behaviour
 * worth relying on: the server was lying about the connection it was about to
 * close. The rule below is stated once, in one place, and it is stated the
 * same way under both runtimes — Node and Bun agree on `readableDidRead` and
 * `readableEnded`, so the decision does not depend on the runtime.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Whether the request declares a body at all.
 *
 * `content-length: 0` is a *declaration that there is no body*, not a body:
 * reverse proxies and API gateways add that header to bodyless requests, and
 * a request that carries no body has nothing to leave unread.
 *
 * `transfer-encoding` still counts as a body: a chunked request may carry
 * bytes, and nobody has read them yet.
 */
export function requestDeclaresBody(request: IncomingMessage): boolean {
  const declaredLength = request.headers["content-length"];
  return (
    request.headers["transfer-encoding"] !== undefined ||
    (typeof declaredLength === "string" &&
      /^\d+$/.test(declaredLength) &&
      BigInt(declaredLength) > 0n)
  );
}

/**
 * Whether the request's body was left unread.
 *
 * A body that was read to its end leaves `readableDidRead` and
 * `readableEnded` set. A body that was not touched leaves both unset, and a
 * body that was read only in part leaves `readableEnded` unset — there are
 * still bytes in the socket, and they are still going to be read as the next
 * request.
 *
 * The check is deliberately about the **request stream**, not about what the
 * application did with it. A framework may hand the body to the application as
 * a `ReadableStream` and the application may never read it; from the socket's
 * point of view the bytes are still there.
 */
export function bodyWasLeftUnread(request: IncomingMessage): boolean {
  if (!requestDeclaresBody(request)) return false;
  return !request.readableDidRead || !request.readableEnded;
}

/**
 * The header set a `writeHead` call is about to send, with `connection: close`
 * forced into it.
 *
 * The header has to be present in the set that goes on the wire, not only in
 * the response's own header store: `writeHead(status, statusMessage, headers)`
 * replaces the stored header of the same name, so a route that sets
 * `connection: keep-alive` of its own accord would otherwise be able to undo
 * the decision. The route's own value is not honoured — the server knows
 * whether it is going to reuse the connection, and the route does not.
 *
 * The caller's header set is **copied**, never modified: a framework is free
 * to hand the same object to every response, and adding a header to it would
 * change every response that follows.
 */
function headersWithConnectionClose(headers: unknown): unknown {
  if (headers === null || typeof headers !== "object") return headers;
  // A header set given as a list of pairs rather than an object.
  if (Array.isArray(headers)) {
    const copied = (headers as unknown[]).map((entry) =>
      Array.isArray(entry) ? [...entry] : entry,
    );
    for (const entry of copied as unknown[]) {
      if (Array.isArray(entry) && String(entry[0]).toLowerCase() === "connection") {
        entry[1] = "close";
      }
    }
    return copied;
  }
  const copied: Record<string, unknown> = { ...(headers as Record<string, unknown>) };
  copied["connection"] = "close";
  return copied;
}

/**
 * Close the connection when the request's body was left unread.
 *
 * The decision is made at the moment the headers go out, because that is the
 * last moment at which the server can still tell the client the truth about
 * the connection. By then the handler has run, so it is known whether the body
 * was read; and the header has not been sent, so `Connection: close` can
 * still be added.
 *
 * The response object is patched rather than wrapped, because the response
 * is what the runtime writes to the socket: `shouldKeepAlive` is the runtime's
 * own switch, and the explicit header is what a client reads.
 */
export function closeConnectionAfterUnreadBody(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const writeHead = response.writeHead.bind(response);
  response.writeHead = ((
    status: number,
    ...rest: unknown[]
  ): ServerResponse => {
    if (bodyWasLeftUnread(request)) {
      response.shouldKeepAlive = false;
      // The stored header covers the `writeHead(status)` and
      // `writeHead(status, headers)` shapes; the header set covers the
      // `writeHead(status, statusText, headers)` shape, where the set wins.
      response.setHeader("connection", "close");
      const headerIndex = rest.findIndex(
        (argument) => argument !== null && typeof argument === "object",
      );
      if (headerIndex >= 0) {
        rest[headerIndex] = headersWithConnectionClose(rest[headerIndex]);
      }
    }
    return (writeHead as (...args: unknown[]) => ServerResponse)(
      status,
      ...rest,
    );
  }) as typeof response.writeHead;
}
