/**
 * `pnpm runtime:api-wire-parity` — the API's transport under both runtimes,
 * side by side.
 *
 *   pnpm runtime:api-wire-parity             compare the two runtimes
 *   pnpm runtime:api-wire-parity --json      the same, plus a machine-readable result
 *
 * **What it asks.** ADR 0060's parity question was "is `apps/api` the same
 * API under Node and Bun?", and ADR 0062 answered it for the Web tier: the
 * two runtimes have to behave the same, and only a side-by-side comparison
 * can see it. The API's *answers* were compared. The API's **transport** was
 * not: the requests that never reach the application, and the promises the
 * transport makes about the connection.
 *
 * **What it compares.** The wire, request by request:
 *
 *   1. **The requests the parser rejects.** A malformed chunk, an unknown
 *      transfer encoding, a content length that is not a number, the
 *      asterisk-form target. Until the API owned its `clientError` event,
 *      the runtime owned these answers, and the two runtimes owned them
 *      differently: the same malformed request got a bodyless `400` under
 *      Node and the application's `401` under Bun.
 *   2. **The connection declaration.** Whether the server's `Connection`
 *      header matches what it then does on the socket. The API answered a
 *      request whose body nobody read with `Connection: keep-alive`, which
 *      is the same lie ADR 0062 found in the Web tier.
 *   3. **The answers.** Status lines, headers and bodies, compared after the
 *      usual normalization, so that a generated id is not read as a
 *      difference and a changed status code still is.
 *
 * **Why a raw socket.** `fetch` hides the connection behind a pool, and the
 * pool is exactly what differs between the runtimes. A request that the
 * parser rejects never reaches `fetch`'s response object at all, so the
 * question cannot be asked with a client that expects an answer.
 *
 * **What it does not compare.** Timing. Two processes on two clocks are not
 * comparable, and turning a millisecond of jitter into a red light makes a
 * report nobody reads.
 *
 * **When Bun is not installed.** The script says so and exits non-zero. A
 * silent skip would make "Bun passed" true on a machine that has no Bun.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findBun, type Difference } from "./lib/runtime-parity.ts";
import {
  compareWireRuns,
  normalizeHead,
  type WireObservation,
} from "./lib/api-wire-parity.ts";

const repositoryRoot = join(import.meta.dirname, "..");
const apiDirectory = join(repositoryRoot, "apps", "api");

/** The runtimes being compared. */
type RuntimeName = "node" | "bun";

/** One request, written to the socket as raw bytes. */
type WireProbe = {
  /** The label used in the report. */
  label: string;
  /** The request, exactly as it goes on the wire. */
  raw: string;
  /**
   * The request is deliberately unfinished, so the answer is the server's
   * receive deadline rather than a response. Such a probe waits for the
   * deadline instead of the answer.
   */
  incomplete?: boolean;
};

/**
 * The credentials the API under test is started with.
 *
 * They are here rather than inline in the environment, because a probe has to
 * mint a token that the API accepts: the probe that sends more bytes than it
 * declared has to reach a handler that *reads* the body, or the connection
 * is closed before the parser ever sees the extra byte.
 */
const AUTH_SECRET = "runtime-api-wire-parity-secret-at-least-32-bytes";
const AUTH_ISSUER = "http://127.0.0.1";
const AUTH_AUDIENCE = "runtime-api-wire-parity";

/**
 * A token the API under test accepts.
 *
 * The same shape the API issues: a session id and a token id, both distinct,
 * and a revocation recorded against the token id — which is not recorded
 * here, so the token is not revoked.
 */
function signedToken(subject: string): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({
    alg: "HS256",
    typ: "application/vnd.no-wave.access+jwt",
  });
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({
    sub: subject,
    iss: AUTH_ISSUER,
    aud: AUTH_AUDIENCE,
    iat: now,
    exp: now + 60,
    sid: `session-${subject}`,
    jti: `token-${subject}`,
  });
  const unsigned = `${header}.${payload}`;
  const signature = createHmac("sha256", AUTH_SECRET)
    .update(unsigned)
    .digest("base64url");
  return `${unsigned}.${signature}`;
}

/**
 * The probes.
 *
 * They are the requests that never reach the application, plus the ones that
 * reach it with a body nobody read. The first group is where the runtime's
 * parser owns the answer; the second is where the transport's connection
 * promise is made.
 *
 * The last group is the one that is hardest to see: a client that sends more
 * bytes than it declared. The parser reads the extra byte as the start of
 * the next request and rejects it, but the application has already answered
 * the request it *did* see. So the connection has an answer on it and a
 * parser error on it at the same time, and the two runtimes used to disagree
 * about what that means.
 */
const PROBES: readonly WireProbe[] = Object.freeze([
  {
    label: "the asterisk-form target",
    raw: "OPTIONS * HTTP/1.1\r\nHost: parity\r\n\r\n",
  },
  {
    label: "a malformed chunk",
    raw: "POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n",
  },
  {
    label: "an unknown transfer encoding",
    raw: "POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: gzip\r\n\r\n",
  },
  {
    label: "a content length that is not a number",
    raw: "POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nContent-Length: abc\r\n\r\n",
  },
  {
    label: "a negative content length",
    raw: "POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nContent-Length: -1\r\n\r\n",
  },
  {
    label: "a header name with a space",
    raw: "GET /health HTTP/1.1\r\nHost: parity\r\nX Bad: 1\r\n\r\n",
  },
  {
    label: "a request line with too many parts",
    raw: "GET /health HTTP/1.1 extra\r\nHost: parity\r\n\r\n",
  },
  {
    label: "a plain read",
    raw: "GET /health HTTP/1.1\r\nHost: parity\r\nConnection: close\r\n\r\n",
  },
  {
    label: "a read with a body nobody read",
    raw: "GET /health HTTP/1.1\r\nHost: parity\r\nContent-Length: 4\r\n\r\nabcd",
  },
  {
    label: "a write with a body nobody read",
    raw: 'POST /api/v1/articles HTTP/1.1\r\nHost: parity\r\nContent-Type: application/json\r\nContent-Length: 7\r\n\r\n{"a":1}',
  },
  {
    label: "a body longer than the request declared",
    raw:
      "PUT /api/v1/featured HTTP/1.1\r\nHost: parity\r\n" +
      `Authorization: Bearer ${signedToken("protocol-user")}\r\n` +
      "Content-Type: application/json\r\nContent-Length: 7\r\n\r\nnot-json",
  },
  {
    label: "a request that never finishes its headers",
    raw: "GET /health HTTP/1.1\r\nHost: parity\r\nX-Unfinished: ",
    incomplete: true,
  },
]);

/** A running API. */
type RunningApi = {
  name: RuntimeName;
  process: ChildProcess;
  port: number;
  output: { text: string };
};

/** How long a probe waits for the connection to close. */
const PROBE_TIMEOUT_MS = 1_500;

/**
 * How long a probe waits for the answer to a request that is deliberately
 * unfinished. The answer is the server's receive deadline, so the wait has
 * to outlast it.
 */
const INCOMPLETE_TIMEOUT_MS = 5_000;

/**
 * Start the API under one runtime.
 *
 * The port is chosen by the kernel (`PORT=0`) and read back from the startup
 * log: picking a port here would risk a collision, and a collision looks
 * like "the two runtimes behave differently" when it is really "the second
 * process could not start".
 */
async function startApi(
  name: RuntimeName,
  executable: string,
  database: string,
): Promise<RunningApi> {
  const child = spawn(executable, [join(apiDirectory, "src", "server.ts")], {
    cwd: apiDirectory,
    env: {
      PATH: process.env.PATH ?? "",
      NODE_NO_WARNINGS: "1",
      DATABASE_PROVIDER: "sqlite",
      DATABASE_PATH: database,
      DATABASE_AUTO_MIGRATE: "true",
      HOST: "127.0.0.1",
      PORT: "0",
      OUTBOX_HEALTH_PORT: "0",
      AUTH_JWT_SECRET: AUTH_SECRET,
      AUTH_JWT_ISSUER: AUTH_ISSUER,
      AUTH_JWT_AUDIENCE: AUTH_AUDIENCE,
      // Short receive deadlines, so the probe that never finishes its
      // headers gets the server's `408` in seconds rather than in a quarter
      // of a minute. The deadline's answer is part of the contract.
      API_HEADERS_TIMEOUT_MS: "1000",
      API_REQUEST_TIMEOUT_MS: "2000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = { text: "" };
  child.stdout?.on("data", (chunk: Buffer) => {
    output.text += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output.text += chunk.toString();
  });
  const running: RunningApi = { name, process: child, port: 0, output };
  running.port = await waitForHealth(running);
  return running;
}

/** Read the port the kernel gave the process out of its startup log. */
function portFromLog(output: { text: string }): number | null {
  for (const line of output.text.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const record = JSON.parse(line) as { event?: unknown; port?: unknown };
      if (record.event !== "api.runtime_compatibility") continue;
      const port = Number(record.port);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // Not a log line we can read; keep looking.
    }
  }
  return null;
}

/** Wait until the API answers, or say why it did not. */
async function waitForHealth(running: RunningApi): Promise<number> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (running.process.exitCode !== null) {
      throw new Error(
        `The ${running.name} API exited with ${running.process.exitCode}.\n${running.output.text}`,
      );
    }
    const port = portFromLog(running.output);
    if (port !== null) {
      const answered = await probe(
        port,
        "GET /health HTTP/1.1\r\nHost: parity\r\n\r\n",
      );
      if (answered.statusLine.startsWith("HTTP/1.1 200")) return port;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `The ${running.name} API did not become ready within 30s.\n${running.output.text}`,
  );
}

/**
 * Send one request on a raw socket and report what came back.
 *
 * The socket is the point: a request the parser rejects never reaches a
 * `fetch` response object, so this is the only way to see what the server
 * did with it.
 */
async function probe(
  port: number,
  raw: string,
  incomplete = false,
): Promise<WireObservation> {
  const socket = connect(port, "127.0.0.1");
  let buffer = "";
  let closed = false;
  let error: string | null = null;

  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("latin1");
  });
  socket.on("error", (failure: Error) => {
    error = failure.message;
  });
  socket.on("close", () => {
    closed = true;
  });

  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  socket.write(raw, "latin1");

  // Wait for the head, then give a close a moment to arrive: a server that
  // answers and closes afterwards is only visible after the close.
  const deadline =
    Date.now() + (incomplete ? INCOMPLETE_TIMEOUT_MS : PROBE_TIMEOUT_MS);
  while (Date.now() < deadline && !buffer.includes("\r\n\r\n")) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 120));
  socket.destroy();

  const boundary = buffer.indexOf("\r\n\r\n");
  const head = boundary >= 0 ? buffer.slice(0, boundary) : buffer;
  const body = boundary >= 0 ? buffer.slice(boundary + 4) : "";
  const normalized = normalizeHead(head);
  return {
    label: "",
    statusLine: normalized.statusLine,
    headers: normalized.headers,
    body,
    closed,
    error,
  };
}

/** Probe every request against one API. */
async function probeAll(api: RunningApi): Promise<WireObservation[]> {
  const observations: WireObservation[] = [];
  for (const probeCase of PROBES) {
    const observation = await probe(
      api.port,
      probeCase.raw,
      probeCase.incomplete === true,
    );
    observations.push({ ...observation, label: probeCase.label });
  }
  return observations;
}

/** Stop an API. */
async function stopApi(api: RunningApi): Promise<void> {
  if (api.process.exitCode !== null || api.process.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    api.process.once("exit", () => resolve());
    api.process.kill("SIGTERM");
    setTimeout(() => {
      api.process.kill("SIGKILL");
      resolve();
    }, 5_000).unref();
  });
}

/** The result of one comparison. */
type Report = {
  skipped: boolean;
  skipReason: string | null;
  differences: Difference[];
  observations: { label: string; node: string; bun: string }[];
};

async function main(): Promise<number> {
  const bun = findBun(process.env["BUN_PATH"] ?? undefined);
  if (!bun) {
    const report: Report = {
      skipped: true,
      skipReason:
        "Bun is not installed, so the two runtimes could not be compared.",
      differences: [],
      observations: [],
    };
    console.log(JSON.stringify(report, null, 2));
    console.error(report.skipReason);
    return 1;
  }

  const node = process.execPath;
  // Each runtime gets its own database file, so the two processes cannot
  // write to each other's rows and a difference in the answers is a
  // difference in the runtimes rather than in the data.
  const workspace = await mkdtemp(join(tmpdir(), "runtime-api-wire-parity-"));
  const nodeApi = await startApi("node", node, join(workspace, "node.sqlite"));
  const bunApi = await startApi("bun", bun, join(workspace, "bun.sqlite"));
  try {
    const nodeObservations = await probeAll(nodeApi);
    const bunObservations = await probeAll(bunApi);
    const differences = compareWireRuns(nodeObservations, bunObservations);

    const report: Report = {
      skipped: false,
      skipReason: null,
      differences,
      observations: nodeObservations.map((item) => {
        const bunItem = bunObservations.find(
          (candidate) => candidate.label === item.label,
        );
        return {
          label: item.label,
          node: item.statusLine,
          bun: bunItem?.statusLine ?? "<missing>",
        };
      }),
    };
    console.log(JSON.stringify(report, null, 2));
    if (differences.length > 0) {
      console.error(
        `The API's transport behaved differently under the two runtimes (${differences.length} differences).`,
      );
      return 1;
    }
    console.log("The API's transport behaved the same under both runtimes.");
    return 0;
  } finally {
    await stopApi(nodeApi);
    await stopApi(bunApi);
    await rm(workspace, { recursive: true, force: true });
  }
}

process.exitCode = await main();
