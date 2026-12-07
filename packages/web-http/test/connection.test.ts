/**
 * The connection discipline for a request whose body nobody read.
 *
 * The rule is stated once, in `packages/web-http/src/connection.node.ts`, and
 * these tests hold it to that statement. They run under Node *and* under Bun
 * (the file is in the root group, which the Bun gate executes), because the
 * rule has to mean the same thing under both — a server that closes a
 * connection under one runtime and keeps it under the other is exactly the
 * difference this repository is trying to close.
 */
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { after, test } from "node:test";

import {
  bodyWasLeftUnread,
  closeConnectionAfterUnreadBody,
  requestDeclaresBody,
} from "../src/connection.node.ts";

/** A request as a server sees it, with the headers a test needs. */
function fakeRequest(headers: Record<string, string>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

/**
 * A response as a server sees it, with the two switches the rule touches.
 *
 * The headers are captured outside the response object, because the real
 * `ServerResponse` does not expose them: they live in the runtime's own
 * header store. The tests read the capture to see what would go on the wire.
 */
function fakeResponse(): {
  response: ServerResponse;
  headers: Record<string, string>;
  written: () => number;
  sentHeaders: () => unknown;
} {
  const headers: Record<string, string> = {};
  let written = 0;
  let sent: unknown;
  const response = {
    shouldKeepAlive: true,
    writeHead(this: unknown, status: number, ...rest: unknown[]) {
      written += 1;
      void status;
      // Record what actually reaches the socket, not what the caller passed:
      // the rule is allowed to rewrite the header set on the way out.
      sent = rest.find(
        (argument) => argument !== null && typeof argument === "object",
      );
      return response;
    },
    setHeader(this: unknown, name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return response;
    },
  };
  return {
    response: response as unknown as ServerResponse,
    headers,
    written: () => written,
    sentHeaders: () => sent,
  };
}

test("a request without a declared body has nothing to leave unread", () => {
  assert.equal(requestDeclaresBody(fakeRequest({})), false);
  assert.equal(
    requestDeclaresBody(fakeRequest({ "content-length": "0" })),
    false,
    "content-length: 0 declares that there is no body",
  );
  assert.equal(bodyWasLeftUnread(fakeRequest({})), false);
});

test("a request that declares a body has one to leave unread", () => {
  assert.equal(requestDeclaresBody(fakeRequest({ "content-length": "12" })), true);
  assert.equal(
    requestDeclaresBody(fakeRequest({ "transfer-encoding": "chunked" })),
    true,
    "a chunked request may carry bytes nobody has read",
  );
  assert.equal(
    bodyWasLeftUnread(fakeRequest({ "content-length": "12" })),
    true,
    "a body nobody read is left unread",
  );
});

test("a body that was read to its end is not left unread", () => {
  const request = fakeRequest({ "content-length": "12" });
  Object.assign(request, { readableDidRead: true, readableEnded: true });
  assert.equal(bodyWasLeftUnread(request), false);
});

test("a body that was read only in part is still left unread", () => {
  const request = fakeRequest({ "content-length": "12" });
  Object.assign(request, { readableDidRead: true, readableEnded: false });
  assert.equal(
    bodyWasLeftUnread(request),
    true,
    "the rest of the body would be read as the next request",
  );
});

test("the response is left alone when the body was read", () => {
  const request = fakeRequest({ "content-length": "12" });
  Object.assign(request, { readableDidRead: true, readableEnded: true });
  const { response, headers } = fakeResponse();
  closeConnectionAfterUnreadBody(request, response);
  response.writeHead(200, { "content-type": "text/plain" });
  assert.equal(response.shouldKeepAlive, true);
  assert.equal(headers["connection"], undefined);
});

test("the connection is closed and declared closed when the body was left unread", () => {
  const request = fakeRequest({ "content-length": "12" });
  const { response, headers } = fakeResponse();
  closeConnectionAfterUnreadBody(request, response);
  response.writeHead(405, { "content-type": "text/plain" });
  assert.equal(response.shouldKeepAlive, false);
  assert.equal(
    headers["connection"],
    "close",
    "the response must not claim a connection the server is about to close",
  );
});

test("a request without a body keeps its connection", () => {
  const request = fakeRequest({});
  const { response, headers } = fakeResponse();
  closeConnectionAfterUnreadBody(request, response);
  response.writeHead(200, { "content-type": "text/plain" });
  assert.equal(response.shouldKeepAlive, true);
  assert.equal(headers["connection"], undefined);
});

test("a route cannot claim a connection the server is about to close", () => {
  const request = fakeRequest({ "content-length": "12" });
  const { response, headers, sentHeaders } = fakeResponse();
  closeConnectionAfterUnreadBody(request, response);
  response.writeHead(405, "Method Not Allowed", { connection: "keep-alive" });
  const sent = sentHeaders() as Record<string, string>;
  assert.equal(
    sent["connection"],
    "close",
    "the header set that goes on the wire wins over the route's own value",
  );
  assert.equal(headers["connection"], "close");
});

test("the caller's header set is copied, never modified", () => {
  // A framework is free to hand the same header object to every response.
  // Adding a header to it would change every response that follows.
  const request = fakeRequest({ "content-length": "12" });
  const { response, sentHeaders } = fakeResponse();
  closeConnectionAfterUnreadBody(request, response);
  const shared: Record<string, string> = { "content-type": "text/plain" };
  response.writeHead(405, "Method Not Allowed", shared);
  assert.equal(shared["connection"], undefined, "the caller's object is untouched");
  const sent = sentHeaders() as Record<string, string>;
  assert.equal(sent["connection"], "close", "the copy carries the decision");
  assert.equal(sent["content-type"], "text/plain", "the copy keeps the rest");
});

/** Ask a server and report what came back, including the connection header. */
async function ask(
  port: number,
  body: string | null,
): Promise<{ status: number; connection: string | null }> {
  return await new Promise((resolve, reject) => {
    const clientRequest = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: body === null ? "GET" : "POST",
        headers: body === null ? {} : { "content-length": Buffer.byteLength(body) },
      },
      (response) => {
        response.resume();
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            connection: response.headers.connection ?? null,
          }),
        );
      },
    );
    clientRequest.on("error", reject);
    if (body !== null) clientRequest.write(body);
    clientRequest.end();
  });
}

const openServers: { close(): void }[] = [];
after(() => {
  for (const server of openServers) server.close();
});

test("a real server closes the connection of a request whose body it did not read", async () => {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    closeConnectionAfterUnreadBody(request, response);
    response.writeHead(405, { "content-type": "text/plain" });
    response.end("Method not allowed.\n");
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;

  const refused = await ask(port, "synthetic-payload");
  assert.equal(refused.status, 405);
  assert.equal(
    refused.connection,
    "close",
    "the server says the connection is closed, because it is",
  );
});

test("a real server keeps the connection of a request whose body it read", async () => {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    closeConnectionAfterUnreadBody(request, response);
    // The handler is not `async`: Node's request listener takes a `void`
    // return, and a promise there is a promise nobody awaits.
    void (async () => {
      for await (const _chunk of request) {
        // Read the body so the connection can be reused.
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok\n");
    })();
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;

  const accepted = await ask(port, "synthetic-payload");
  assert.equal(accepted.status, 200);
  assert.notEqual(
    accepted.connection,
    "close",
    "a body that was read leaves nothing behind, so the connection stays",
  );
});
