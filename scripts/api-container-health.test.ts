import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { delimiter, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Exercise the exact command embedded in the image without needing Docker.
 * CI additionally builds the image and waits for Docker's real health status.
 *
 * The probe is a **file** (`apps/api/healthcheck.mjs`), not an inline string,
 * because the image can serve under either runtime and the health check has
 * to run under the runtime that is actually serving. So the same file is
 * executed here under every runtime this machine has: a probe that only
 * worked under Node would pass the Node half and fail the deployment that
 * chose Bun.
 */
const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const probeFile = join(repositoryRoot, "apps", "api", "healthcheck.mjs");

let probe: string;
let server: Server;
let port: number;
let nextStatus = 200;
let nextMode: "reply" | "hang" | "reset" = "reply";
let observed: string[] = [];

/** The Bun binary, when this machine has one. */
function bunBinary(): string | null {
  const explicit = process.env.NW_BUN_BINARY ?? process.env.BUN_BINARY;
  if (explicit && existsSync(explicit)) return explicit;
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    for (const name of ["bun", "bun.exe"]) {
      const candidate = join(directory, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** The runtimes the image can serve under. */
const runtimes: { name: string; command: string }[] = [
  { name: "Node.js", command: process.execPath },
  ...(bunBinary() ? [{ name: "Bun", command: bunBinary()! }] : []),
];

before(async () => {
  probe = readFileSync(probeFile, "utf8");
  server = createServer((req, res) => {
    observed.push(`${req.method} ${req.url}`);
    if (nextMode === "reset") {
      req.socket.destroy();
      return;
    }
    if (nextMode === "hang") return;
    if (nextStatus >= 300 && nextStatus < 400)
      res.setHeader("location", "/success");
    res.writeHead(nextStatus, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ status: nextStatus === 200 ? "ok" : "unavailable" }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  port = address.port;
});

after(async () => {
  server.close();
  server.closeAllConnections();
  await once(server, "close");
});

function runProbe(
  runtime: string,
  env: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(runtime, [probeFile], {
      env: { PATH: process.env.PATH, PORT: String(port), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

for (const runtime of runtimes) {
  test(`a successful readiness response makes the container probe succeed (${runtime.name})`, async () => {
    observed = [];
    nextMode = "reply";
    nextStatus = 200;
    const result = await runProbe(runtime.command);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
    assert.deepEqual(observed, ["GET /ready"]);
  });

  test(`2xx responses are accepted and readiness failures are rejected (${runtime.name})`, async () => {
    nextMode = "reply";
    for (const [status, expected] of [
      [204, 0],
      [301, 1],
      [302, 1],
      [307, 1],
      [401, 1],
      [404, 1],
      [500, 1],
      [503, 1],
    ] as const) {
      nextStatus = status;
      observed = [];
      const result = await runProbe(runtime.command);
      assert.equal(result.code, expected, `status ${status}`);
      assert.deepEqual(observed, ["GET /ready"]);
    }
  });

  test(`connection refusal and a reset fail rather than hanging or succeeding (${runtime.name})`, async () => {
    nextMode = "reset";
    nextStatus = 200;
    assert.equal((await runProbe(runtime.command)).code, 1);
    // Reserve and release a port so that no service is listening on it.
    const temporary = createServer();
    temporary.listen(0, "127.0.0.1");
    await once(temporary, "listening");
    const address = temporary.address();
    assert.ok(address && typeof address !== "string");
    temporary.close();
    await once(temporary, "close");
    assert.equal(
      (await runProbe(runtime.command, { PORT: String(address.port) })).code,
      1,
    );
  });

  test(`a stalled readiness endpoint is bounded by the probe timeout (${runtime.name})`, async () => {
    nextMode = "hang";
    const started = Date.now();
    const result = await runProbe(runtime.command);
    assert.equal(result.code, 1);
    assert.ok(
      Date.now() - started < 5000,
      "a stalled probe must not block health indefinitely",
    );
    nextMode = "reply";
  });

  test(`an invalid port fails closed without exposing environment values (${runtime.name})`, async () => {
    const result = await runProbe(runtime.command, {
      PORT: "not-a-port",
      AUTH_JWT_SECRET: "test-private-value",
    });
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /test-private-value/);
  });

  test(`the same image's worker role probes its independent readiness port instead of the API (${runtime.name})`, async () => {
    nextMode = "reply";
    nextStatus = 200;
    observed = [];
    const result = await runProbe(runtime.command, {
      SERVICE_ROLE: "notification-worker",
      OUTBOX_HEALTH_PORT: String(port),
      PORT: "invalid-api-port",
    });
    assert.equal(result.code, 0);
    assert.deepEqual(observed, ["GET /ready"]);
  });

  test(`an unrecognized role cannot silently pass the API healthcheck (${runtime.name})`, async () => {
    nextMode = "reply";
    nextStatus = 200;
    const result = await runProbe(runtime.command, {
      SERVICE_ROLE: "typo-worker",
    });
    assert.equal(result.code, 1);
  });
}

test("the probe file is the one the image runs", () => {
  const dockerfile = readFileSync(
    join(repositoryRoot, "apps", "api", "Dockerfile"),
    "utf8",
  );
  assert.match(dockerfile, /apps\/api\/healthcheck\.mjs/);
  assert.match(dockerfile, /^ENV RUNTIME=node$/m);
  // The health check and the service must agree on the runtime, or the
  // container's verdict would come from a different one than the server.
  assert.match(
    dockerfile,
    /HEALTHCHECK[\s\S]*?CMD exec "\$\{RUNTIME:-node\}" apps\/api\/healthcheck\.mjs/,
  );
  assert.match(
    dockerfile,
    /CMD \["sh", "-c", ".*\$\{RUNTIME:-node\}.* exec .*apps\/api\/src\/service\.ts"\]/,
  );
  // An unknown runtime is refused with a sentence, not with a shell error.
  assert.match(dockerfile, /RUNTIME must be node or bun/);
  assert.ok(probe.includes("/ready"));
});
