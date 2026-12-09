/**
 * `pnpm runtime:web-wire-parity` — the Web tier's transport under both
 * runtimes, side by side.
 *
 *   pnpm runtime:web-wire-parity             compare the two runtimes
 *   pnpm runtime:web-wire-parity --json      the same, plus a machine-readable result
 *
 * **What it asks.** ADR 0060's parity question was "is `apps/api` the same
 * API under Node and Bun?". ADR 0063 answered it for the API's transport:
 * the requests that never reach the application, and the promises the
 * transport makes about the connection. The Web tier's *answers* were
 * compared (ADR 0062), and its *transport* was not — until now.
 *
 * The gap was real. The Web tier installed no `clientError` handler, so the
 * **runtime** owned the answer to a request the parser rejected, and the two
 * runtimes owned it differently: the same bytes got a bodyless `400` under
 * Bun and the application's own answer under Node. A client could not tell
 * that the two deployments answered the same request differently, and the
 * deployment picks the runtime.
 *
 * **What it compares.** The wire, request by request:
 *
 *   1. **The requests the parser rejects.** A malformed chunk, an unknown
 *      transfer encoding, a content length that is not a number, the
 *      asterisk-form target.
 *   2. **The connection declaration.** Whether the server's `Connection`
 *      header matches what it then does on the socket.
 *   3. **The answers.** Status lines, headers and bodies, compared after
 *      the usual normalization, so that a generated id is not read as a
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
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

import { findBun, type Difference } from "./lib/runtime-parity.ts";
import {
  compareWebWireRuns,
  splitWebWire,
  type WebWireObservation,
} from "./lib/web-wire-parity.ts";

const repositoryRoot = join(import.meta.dirname, "..");
const webDirectory = join(repositoryRoot, "apps", "web-rr");

/** The runtimes being compared. */
type RuntimeName = "node" | "bun";

/** One request, written to the socket as raw bytes. */
type WebWireProbe = {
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
const PROBES: readonly WebWireProbe[] = Object.freeze([
  {
    label: "the asterisk-form target",
    raw: "OPTIONS * HTTP/1.1\r\nHost: parity\r\n\r\n",
  },
  {
    label: "a malformed chunk",
    raw: "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n",
  },
  {
    label: "an unknown transfer encoding",
    raw: "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nTransfer-Encoding: gzip\r\n\r\n",
  },
  {
    label: "a content length that is not a number",
    raw: "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nContent-Length: abc\r\n\r\n",
  },
  {
    label: "a negative content length",
    raw: "POST /robots.txt HTTP/1.1\r\nHost: parity\r\nContent-Length: -1\r\n\r\n",
  },
  {
    label: "a header name with a space",
    raw: "GET /robots.txt HTTP/1.1\r\nHost: parity\r\nX Bad: 1\r\n\r\n",
  },
  {
    label: "a request line with too many parts",
    raw: "GET /robots.txt HTTP/1.1 extra\r\nHost: parity\r\n\r\n",
  },
  {
    label: "a plain read",
    raw: "GET /robots.txt HTTP/1.1\r\nHost: parity\r\nConnection: close\r\n\r\n",
  },
  {
    label: "a read with a body nobody read",
    raw: "GET /robots.txt HTTP/1.1\r\nHost: parity\r\nContent-Length: 4\r\n\r\nabcd",
  },
  {
    label: "a write with a body nobody read",
    raw: 'POST /robots.txt HTTP/1.1\r\nHost: parity\r\nContent-Length: 7\r\n\r\n{"a":1}',
  },
  {
    label: "a body longer than the request declared",
    raw:
      "POST /robots.txt HTTP/1.1\r\nHost: parity\r\n" +
      "Content-Type: application/json\r\nContent-Length: 7\r\n\r\nnot-json",
  },
  {
    label: "a request that never finishes its headers",
    raw: "GET /robots.txt HTTP/1.1\r\nHost: parity\r\nX-Unfinished: ",
    incomplete: true,
  },
]);

/** A running Web tier. */
type RunningWeb = {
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
const INCOMPLETE_TIMEOUT_MS = 6_000;

/**
 * Start the Web tier under one runtime.
 *
 * The port is chosen by the kernel (`PORT=0`) and read back from the startup
 * log: picking a port here would risk a collision, and a collision looks
 * like "the two runtimes behave differently" when it is really "the second
 * process could not start".
 */
async function startWeb(
  name: RuntimeName,
  executable: string,
): Promise<RunningWeb> {
  const child = spawn(executable, ["server.ts"], {
    cwd: webDirectory,
    env: {
      PATH: process.env.PATH ?? "",
      NODE_NO_WARNINGS: "1",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "0",
      // The Web tier's upstream is not part of this comparison: the probes
      // never reach it, and a missing API would only add a second variable.
      API_SERVICE_URL: "",
      API_GRAPHQL_URL: "",
      SITE_URL: "https://publication.example",
      // Short receive deadlines, so the probe that never finishes its
      // headers gets the server's own timeout in seconds rather than in a
      // quarter of a minute. The deadline's answer is part of the contract.
      WEB_HEADERS_TIMEOUT_MS: "1000",
      WEB_REQUEST_TIMEOUT_MS: "2000",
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
  const running: RunningWeb = { name, process: child, port: 0, output };
  running.port = await waitForHealth(running);
  return running;
}

/** Read the port the kernel gave the process out of its startup log. */
function portFromLog(output: { text: string }): number | null {
  for (const line of output.text.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const record = JSON.parse(line) as { event?: unknown; port?: unknown };
      if (record.event !== "server_listening") continue;
      const port = Number(record.port);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // Not a log line we can read; keep looking.
    }
  }
  return null;
}

/** Wait until the Web tier answers, or say why it did not. */
async function waitForHealth(running: RunningWeb): Promise<number> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (running.process.exitCode !== null) {
      throw new Error(
        `The ${running.name} Web tier exited with ${running.process.exitCode}.\n${running.output.text}`,
      );
    }
    const port = portFromLog(running.output);
    if (port !== null) {
      const answered = await probe(
        port,
        "GET /healthz HTTP/1.1\r\nHost: parity\r\n\r\n",
      );
      if (answered.statusLine.startsWith("HTTP/1.1 200")) return port;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `The ${running.name} Web tier did not become ready within 30s.\n${running.output.text}`,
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
): Promise<WebWireObservation> {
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

  const normalized = splitWebWire(buffer);
  return {
    label: "",
    statusLine: normalized.statusLine,
    headers: normalized.headers,
    body: normalized.body,
    closed,
    error,
  };
}

/** Probe every request against one Web tier. */
async function probeAll(web: RunningWeb): Promise<WebWireObservation[]> {
  const observations: WebWireObservation[] = [];
  for (const probeCase of PROBES) {
    const observation = await probe(
      web.port,
      probeCase.raw,
      probeCase.incomplete === true,
    );
    observations.push({ ...observation, label: probeCase.label });
  }
  return observations;
}

/** Stop a Web tier. */
async function stopWeb(web: RunningWeb): Promise<void> {
  if (web.process.exitCode !== null || web.process.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    web.process.once("exit", () => resolve());
    web.process.kill("SIGTERM");
    setTimeout(() => {
      web.process.kill("SIGKILL");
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
  if (!existsSync(join(webDirectory, "build", "server", "index.js"))) {
    console.error(
      "The Web tier's production build is missing. Run `pnpm build` first: " +
        "the comparison runs the real production server, not the dev server.",
    );
    return 1;
  }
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
  const nodeWeb = await startWeb("node", node);
  const bunWeb = await startWeb("bun", bun);
  try {
    const nodeObservations = await probeAll(nodeWeb);
    const bunObservations = await probeAll(bunWeb);
    const differences = compareWebWireRuns(nodeObservations, bunObservations);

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
        `The Web tier's transport behaved differently under the two runtimes (${differences.length} differences).`,
      );
      return 1;
    }
    console.log(
      "The Web tier's transport behaved the same under both runtimes.",
    );
    return 0;
  } finally {
    await stopWeb(nodeWeb);
    await stopWeb(bunWeb);
  }
}

process.exitCode = await main();
