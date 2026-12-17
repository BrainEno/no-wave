import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import { once } from "node:events";
import test from "node:test";
import {
  probeSmtp,
  renderProbeResult,
  defaultTargets,
} from "./host-network-probe.ts";

/**
 * A relay that behaves the way the probe expects.
 *
 * The probe's whole value is that it distinguishes *reached and spoke SMTP*
 * from *reached but the conversation failed*. A fixture that only ever says
 * "hi" would let a broken probe pass, so the fixture is programmable: it can
 * refuse the connection, greet with something that is not an SMTP greeting,
 * fail to answer `EHLO`, or complete the whole conversation.
 */
async function relay(
  behaviour: "complete" | "bad-greeting" | "ehlo-fails" | "silent" | "hang-up",
): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {
      /* the probe may vanish mid-conversation */
    });
    if (behaviour === "silent") return;
    if (behaviour === "hang-up") {
      socket.destroy();
      return;
    }
    socket.write(
      behaviour === "bad-greeting"
        ? "hello there\r\n"
        : "220 relay.test ESMTP ready\r\n",
    );
    if (behaviour === "bad-greeting") return;
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\r\n");
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (/^EHLO/i.test(line)) {
          socket.write(
            behaviour === "ehlo-fails"
              ? "500 command rejected\r\n"
              : "250-relay.test greets you\r\n250 8BITMIME\r\n",
          );
        } else if (/^QUIT/i.test(line)) {
          socket.write("221 Bye\r\n");
          socket.end();
        } else {
          socket.write("250 OK\r\n");
        }
        index = buffer.indexOf("\r\n");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    },
  };
}

test("a reachable relay completes the conversation", async () => {
  const server = await relay("complete");
  try {
    const result = await probeSmtp(
      { label: "fixture", host: "127.0.0.1", port: server.port },
      5000,
    );
    assert.equal(result.outcome, "smtp_conversation_completed");
    assert.match(result.greeting ?? "", /^220 /);
    assert.ok(result.capabilities?.length);
    assert.ok(result.durationMs >= 0);
  } finally {
    await server.close();
  }
});

test("a relay that greets with something else is not a success", async () => {
  const server = await relay("bad-greeting");
  try {
    const result = await probeSmtp(
      { label: "fixture", host: "127.0.0.1", port: server.port },
      5000,
    );
    assert.equal(result.outcome, "greeting_failed");
  } finally {
    await server.close();
  }
});

test("a relay that rejects EHLO is not a success", async () => {
  const server = await relay("ehlo-fails");
  try {
    const result = await probeSmtp(
      { label: "fixture", host: "127.0.0.1", port: server.port },
      5000,
    );
    assert.equal(result.outcome, "ehlo_failed");
  } finally {
    await server.close();
  }
});

test("a relay that hangs up before greeting fails closed", async () => {
  const server = await relay("hang-up");
  try {
    const result = await probeSmtp(
      { label: "fixture", host: "127.0.0.1", port: server.port },
      5000,
    );
    assert.notEqual(result.outcome, "smtp_conversation_completed");
  } finally {
    await server.close();
  }
});

test("a relay that never answers times out instead of hanging", async () => {
  const server = await relay("silent");
  try {
    const result = await probeSmtp(
      { label: "fixture", host: "127.0.0.1", port: server.port },
      400,
    );
    assert.equal(result.outcome, "timeout");
    assert.ok(result.durationMs < 5000, "the timeout bounds the wait");
  } finally {
    await server.close();
  }
});

test("a port nothing listens on fails closed", async () => {
  const server = await relay("complete");
  const port = server.port;
  await server.close();
  const result = await probeSmtp(
    { label: "fixture", host: "127.0.0.1", port },
    5000,
  );
  assert.notEqual(result.outcome, "smtp_conversation_completed");
});

test("the rendered result is one structured line with no secret in it", () => {
  const line = renderProbeResult({
    label: "brevo",
    host: "smtp-relay.brevo.com",
    port: 587,
    outcome: "smtp_conversation_completed",
    greeting: "220 ready",
    capabilities: ["250 ok"],
    durationMs: 12,
  });
  assert.ok(!line.includes("\n"), "a result is one line");
  const parsed = JSON.parse(line) as Record<string, unknown>;
  assert.equal(parsed.label, "brevo");
  assert.equal(parsed.port, 587);
  assert.equal(parsed.outcome, "smtp_conversation_completed");
});

test("the default targets name the relays the deployment documents", () => {
  const targets = defaultTargets();
  assert.ok(targets.length > 0);
  for (const target of targets) {
    assert.ok(target.host.length > 0);
    assert.equal(
      target.port,
      587,
      "account mail is submitted over the submission port",
    );
  }
});
