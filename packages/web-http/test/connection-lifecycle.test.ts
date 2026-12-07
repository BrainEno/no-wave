/**
 * The connection lifecycle contract, at the protocol level.
 *
 * These tests hold the contract to its own words: a server's `Connection`
 * declaration and the server's behaviour have to agree. They run under Node
 * *and* under Bun, because the whole point of the contract is that the two
 * runtimes must not be allowed to differ here — and because a test that only
 * ran under Node would have passed while the Web tier was broken under Bun.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createServerSocket } from "node:net";
import { after, test } from "node:test";

import {
  CONNECTION_KEEP_ALIVE,
  connectionDeclaration,
  declarationEndsConnection,
  declarationMatchesBehaviour,
  probeConnectionLifecycle,
  type LifecycleObservation,
} from "../src/connection-lifecycle.node.ts";

const openServers: { close(): void }[] = [];
after(() => {
  for (const server of openServers) server.close();
});

/** Start a server, answer without reading the body, and close the connection. */
async function refuseAndClose(): Promise<{ port: number }> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    request.pause();
    response.shouldKeepAlive = false;
    response.setHeader("connection", "close");
    response.writeHead(405, { "content-type": "text/plain" });
    response.end("Method not allowed.\n");
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { port: (server.address() as { port: number }).port };
}

/**
 * Start a server that answers and closes the connection a moment later.
 *
 * The delay is what makes the race deterministic. A server that closes at
 * once gives the probe a chance to sample the connection in the gap between
 * the response and the close, but the chance is a chance — the test would
 * fail intermittently, and an intermittent test is a test nobody trusts. A
 * server that waits, say, thirty milliseconds before closing **always** puts
 * the close after the response, so a probe that samples the instant the
 * response arrives always misses it.
 *
 * The server speaks HTTP on a raw socket so that the timing is under the
 * test's control. A Node HTTP server with `shouldKeepAlive = false` closes
 * the socket itself the moment the response is flushed, which leaves no gap
 * to widen.
 */
async function refuseAndCloseLate(delayMs = 30): Promise<{ port: number }> {
  const server = createServerSocket((socket) => {
    socket.on("data", () => {
      socket.write(
        "HTTP/1.1 405 Method Not Allowed\r\n" +
          "Content-Type: text/plain\r\n" +
          "Content-Length: 19\r\n" +
          "Connection: close\r\n" +
          "\r\n" +
          "Method not allowed.\n",
      );
      // The close lands after the response, by design.
      setTimeout(() => socket.destroy(), delayMs);
    });
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { port: (server.address() as { port: number }).port };
}

/** Start a server that answers without reading the body and keeps the socket. */
async function refuseAndKeep(): Promise<{ port: number }> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    request.resume();
    response.writeHead(405, { "content-type": "text/plain" });
    response.end("Method not allowed.\n");
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { port: (server.address() as { port: number }).port };
}

/** Start a server that reads the body and then answers. */
async function readAndAnswer(): Promise<{ port: number }> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    // The handler is not `async`: Node's request listener takes a `void`
    // return, and a promise there is a promise nobody awaits.
    void (async () => {
      for await (const _chunk of request) {
        // Read the body so the connection stays clean.
      }
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok\n");
    })();
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { port: (server.address() as { port: number }).port };
}

test("a connection header is read case-insensitively and trimmed", () => {
  assert.equal(connectionDeclaration("HTTP/1.1 405\r\nConnection: close\r\n\r\n"), "close");
  assert.equal(connectionDeclaration("HTTP/1.1 200\r\nconnection: close\r\n\r\n"), "close");
  assert.equal(connectionDeclaration("HTTP/1.1 200\r\nCONNECTION: Keep-Alive\r\n\r\n"), "keep-alive");
  assert.equal(connectionDeclaration("HTTP/1.1 200\r\n\r\n"), "absent");
  assert.equal(
    connectionDeclaration("HTTP/1.1 200\r\nX-Connection: close\r\n\r\n"),
    "absent",
    "a header whose name merely ends in 'connection' is not the connection header",
  );
});

test("an absent declaration ends the connection, because it never promised one", () => {
  assert.equal(declarationEndsConnection("absent"), true);
  assert.equal(declarationEndsConnection("close"), true);
  assert.equal(declarationEndsConnection("keep-alive"), false);
});

test("a promise that is broken is a contract violation", () => {
  const observation: LifecycleObservation = {
    first: {
      status: 405,
      connection: "keep-alive",
      head: "HTTP/1.1 405\r\nConnection: keep-alive\r\n\r\n",
      closed: true,
      error: null,
    },
    second: { status: null, connection: null, head: "", closed: true, error: "ECONNRESET" },
    reusedConnection: false,
  };
  const verdict = declarationMatchesBehaviour(observation);
  assert.equal(verdict.satisfied, false);
  assert.match(verdict.reason, /promised a reusable connection/);
});

test("a promise that is kept is not a violation", () => {
  const observation: LifecycleObservation = {
    first: {
      status: 405,
      connection: "keep-alive",
      head: "HTTP/1.1 405\r\nConnection: keep-alive\r\n\r\n",
      closed: false,
      error: null,
    },
    second: { status: 200, connection: "keep-alive", head: "HTTP/1.1 200\r\n\r\n", closed: true, error: null },
    reusedConnection: true,
  };
  assert.equal(declarationMatchesBehaviour(observation).satisfied, true);
});

test("a declaration of close that is honoured is not a violation", () => {
  const observation: LifecycleObservation = {
    first: {
      status: 405,
      connection: "close",
      head: "HTTP/1.1 405\r\nConnection: close\r\n\r\n",
      closed: true,
      error: null,
    },
    second: { status: null, connection: null, head: "", closed: true, error: null },
    reusedConnection: false,
  };
  assert.equal(declarationMatchesBehaviour(observation).satisfied, true);
});

test("a server that declares close and then answers another request on it is wrong", () => {
  const observation: LifecycleObservation = {
    first: {
      status: 405,
      connection: "close",
      head: "HTTP/1.1 405\r\nConnection: close\r\n\r\n",
      closed: false,
      error: null,
    },
    second: { status: 200, connection: "close", head: "HTTP/1.1 200\r\n\r\n", closed: true, error: null },
    reusedConnection: true,
  };
  const verdict = declarationMatchesBehaviour(observation);
  assert.equal(verdict.satisfied, false);
  assert.match(verdict.reason, /declared the connection closed/);
});

test("a server that refuses and closes is honest about it", async () => {
  const { port } = await refuseAndClose();
  const observation = await probeConnectionLifecycle({
    host: "127.0.0.1",
    port,
    first: { path: "/sitemap.xml", method: "POST", body: "synthetic-payload" },
    second: { path: "/robots.txt" },
  });
  assert.equal(observation.first.status, 405);
  assert.equal(observation.first.connection, "close");
  assert.equal(observation.first.closed, true);
  assert.equal(
    declarationMatchesBehaviour(observation).satisfied,
    true,
    "the declaration and the behaviour agree",
  );
});

test("a server that refuses and keeps the connection is honest about it too", async () => {
  const { port } = await refuseAndKeep();
  const observation = await probeConnectionLifecycle({
    host: "127.0.0.1",
    port,
    first: { path: "/sitemap.xml", method: "POST", body: "synthetic-payload" },
    second: { path: "/robots.txt" },
  });
  assert.equal(observation.first.status, 405);
  assert.notEqual(observation.first.connection, "close");
  assert.equal(
    declarationMatchesBehaviour(observation).satisfied,
    true,
    "the declaration and the behaviour agree",
  );
});

test("a server that reads the body keeps the connection", async () => {
  const { port } = await readAndAnswer();
  const observation = await probeConnectionLifecycle({
    host: "127.0.0.1",
    port,
    first: { path: "/api/auth/login", method: "POST", body: "synthetic-payload" },
    second: { path: "/robots.txt" },
  });
  assert.equal(observation.first.status, 200);
  assert.equal(
    declarationMatchesBehaviour(observation).satisfied,
    true,
    "the declaration and the behaviour agree",
  );
});

test("the probe reports the second request's answer when the connection survived", async () => {
  const { port } = await refuseAndKeep();
  const observation = await probeConnectionLifecycle({
    host: "127.0.0.1",
    port,
    first: { path: "/sitemap.xml", method: "POST", body: "synthetic-payload" },
    second: { path: "/robots.txt" },
  });
  assert.equal(observation.reusedConnection, true);
  assert.equal(observation.second.status !== null, true);
});

test("the probe reports the failure when the connection did not survive", async () => {
  const { port } = await refuseAndClose();
  const observation = await probeConnectionLifecycle({
    host: "127.0.0.1",
    port,
    first: { path: "/sitemap.xml", method: "POST", body: "synthetic-payload" },
    second: { path: "/robots.txt" },
  });
  assert.equal(observation.reusedConnection, false);
  assert.equal(observation.second.status, null);
});

test("the probe sees the close that follows the response, every time", async () => {
  // The response and the close that follows it are two events, and the close
  // lands a moment later. A probe that sampled the connection the instant
  // the response was parsed would report a server that closed correctly as
  // one that kept its connection.
  //
  // The server here waits before closing, so the gap is wide and the test
  // is deterministic: a probe that samples too early misses the close every
  // single time, rather than most of the time.
  const { port } = await refuseAndCloseLate();
  for (let round = 0; round < 3; round += 1) {
    const observation = await probeConnectionLifecycle({
      host: "127.0.0.1",
      port,
      first: { path: "/sitemap.xml", method: "POST", body: "synthetic-payload" },
      second: { path: "/robots.txt" },
    });
    assert.equal(
      observation.first.closed,
      true,
      `round ${round}: the server closed the connection but the probe did not see it`,
    );
    assert.equal(
      declarationMatchesBehaviour(observation).satisfied,
      true,
      `round ${round}: the declaration and the behaviour agree`,
    );
  }
});
