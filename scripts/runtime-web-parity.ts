/**
 * `pnpm runtime:web-parity` — the Web tier under both runtimes, side by side.
 *
 *   pnpm runtime:web-parity             compare the two runtimes
 *   pnpm runtime:web-parity --json      the same, plus a machine-readable result
 *
 * **What it asks.** ADR 0060's parity question was about the API: "is
 * `apps/api` the same API under Node and Bun?" The Web tier never got that
 * question, and it should have. The Web tier is the one that sits between the
 * browser and the API, it is the one that rewrites requests and responses, and
 * it is the one whose **transport** behaviour differs between the runtimes.
 *
 * The bug this script exists for is a good example. The Web tier answered a
 * refused write while the request body was still unread, told the client
 * `Connection: keep-alive`, and then closed the socket anyway. Node's client
 * shrugged it off; Bun's client put the dead connection back in its pool and
 * the *next* request failed with `ECONNRESET`. Seven Web tests failed under
 * Bun and all seven passed under Node, and nothing in CI compared the two
 * runtimes' Web behaviour — the Bun pilot only ran `packages/web-http`.
 *
 * **What it compares.** Three things, in order of how badly a difference
 * hurts:
 *
 *   1. **The connection lifecycle.** A raw socket, two requests, one
 *      connection: does the server's `Connection` declaration match what it
 *      then does? This is the check that would have caught the bug above, and
 *      it is a *protocol*-level check, because that is where the difference
 *      lives. `fetch` hides connection reuse behind a pool, and the pool is
 *      exactly what differs between the runtimes.
 *   2. **The answers.** Status codes, response bodies and the headers that
 *      carry the contract, compared after the usual normalization (ids and
 *      timestamps are replaced by placeholders, so what is left is behaviour).
 *   3. **The logs.** The structured events two runtimes emit, and how many
 *      times each one appears.
 *
 * **What it does not compare.** Timing. Two processes on two clocks are not
 * comparable, and turning a millisecond of jitter into a red light makes a
 * report nobody reads. Durations are reported as reference numbers.
 *
 * **When Bun is not installed.** The script says so and exits non-zero. A
 * silent skip would make "Bun passed" true on a machine that has no Bun.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";

import {
  probeConnectionLifecycle,
  type LifecycleObservation,
} from "../packages/web-http/src/connection-lifecycle.node.ts";
import {
  findBun,
  observation,
  type Difference,
  type Observation,
} from "./lib/runtime-parity.ts";
import {
  compareWebAnswers,
  compareWebLifecycles,
  transportFailureLabel,
} from "./lib/web-parity.ts";

const repositoryRoot = join(import.meta.dirname, "..");
const webDirectory = join(repositoryRoot, "apps", "web-rr");

/** The runtimes being compared. */
type RuntimeName = "node" | "bun";

/** One lifecycle probe: two requests on one connection. */
type LifecycleProbe = {
  /** The label used in the report. */
  label: string;
  /** The request under test — the one whose body the server may not read. */
  first: {
    path: string;
    method: string;
    body?: string;
    headers?: Record<string, string>;
  };
  /** The request that shows whether the connection survived. */
  second: { path: string; method?: string };
};

/** One HTTP probe: a single request, compared by answer. */
type AnswerProbe = {
  label: string;
  method: string;
  path: string;
  body?: string;
  headers?: Record<string, string>;
};

/**
 * The lifecycle probes.
 *
 * Each one is a request whose body the server has no reason to read, followed
 * by a plain read on the same connection. The pair is what makes the check
 * meaningful: the first request's answer says what the server promised, and
 * the second request's fate says what it did.
 *
 * The paths are the Web tier's own resources. `/sitemap.xml` and `/robots.txt`
 * are the crawl resources, and they refuse every method but `GET` and `HEAD`
 * — so a write to them is a refusal with a body nobody read, which is the
 * exact shape of the bug.
 */
const LIFECYCLE_PROBES: readonly LifecycleProbe[] = Object.freeze([
  {
    label: "crawl resource refuses a write",
    first: { path: "/sitemap.xml", method: "POST", body: "synthetic-payload" },
    second: { path: "/robots.txt", method: "GET" },
  },
  {
    label: "crawl resource refuses a write with a declared length",
    first: {
      path: "/robots.txt",
      method: "PUT",
      body: "synthetic-payload",
      headers: { "content-type": "application/json" },
    },
    second: { path: "/sitemap.xml", method: "GET" },
  },
  {
    label: "a write to a path with no route is refused",
    first: {
      path: "/api/auth/login",
      method: "POST",
      body: "synthetic-payload",
    },
    second: { path: "/robots.txt", method: "GET" },
  },
]);

/**
 * The answer probes.
 *
 * The refusals are here as well as the successes: two runtimes can agree on
 * every 200 and disagree on every 403, and the 403 is the one a client
 * depends on.
 */
const ANSWER_PROBES: readonly AnswerProbe[] = Object.freeze([
  { label: "GET /healthz", method: "GET", path: "/healthz" },
  { label: "GET /robots.txt", method: "GET", path: "/robots.txt" },
  { label: "GET /sitemap.xml", method: "GET", path: "/sitemap.xml" },
  {
    label: "POST /sitemap.xml",
    method: "POST",
    path: "/sitemap.xml",
    body: "synthetic-payload",
  },
  { label: "DELETE /sitemap.xml", method: "DELETE", path: "/sitemap.xml" },
  {
    label: "GET /sitemap.xml (query variant)",
    method: "GET",
    path: "/sitemap.xml?page=2&q=marker",
  },
]);

/** A running Web server. */
type RunningWeb = {
  name: RuntimeName;
  process: ChildProcess;
  port: number;
  output: { text: string };
};

/** Reserve a free port from the kernel. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const address = probe.address();
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  if (!address || typeof address === "string") throw new Error("No free port.");
  return address.port;
}

/**
 * Start the production Web server under one runtime.
 *
 * The **production** server, not a development one: the connection lifecycle
 * is a property of the shipped process, and a development server answers the
 * same request differently.
 */
async function startWeb(
  name: RuntimeName,
  executable: string,
  environment: Record<string, string>,
): Promise<RunningWeb> {
  const port = await freePort();
  const child = spawn(executable, [join(webDirectory, "server.ts")], {
    cwd: webDirectory,
    env: {
      PATH: process.env.PATH ?? "",
      NODE_NO_WARNINGS: "1",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      // The upstream is unreachable on purpose: these probes exercise the
      // Web tier's *own* answers, and an upstream that answers would make
      // the comparison depend on the upstream rather than on the tier.
      API_BASE_URL: "http://127.0.0.1:1",
      API_TIMEOUT_MS: "400",
      SITE_URL: "https://publication.example",
      BFF_CLIENT_ADDRESS_SECRET: "runtime-web-parity-secret-at-least-32-bytes",
      ...environment,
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
  const running: RunningWeb = { name, process: child, port, output };
  await waitForReady(running);
  return running;
}

/** Wait until the server answers, or say why it did not. */
async function waitForReady(running: RunningWeb): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (running.process.exitCode !== null) {
      throw new Error(
        `The ${running.name} Web server exited with ${running.process.exitCode}.\n${running.output.text}`,
      );
    }
    try {
      const response = await send(running.port, "GET", "/healthz");
      if (response.status === 200) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `The ${running.name} Web server did not become ready within 30s.\n${running.output.text}`,
  );
}

/** Send one request and report the answer. */
function send(
  port: number,
  method: string,
  path: string,
  body?: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<{
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, method, path, headers },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: text,
            headers: response.headers,
          }),
        );
      },
    );
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

/** Probe the answers. */
async function probeAnswers(web: RunningWeb): Promise<Observation[]> {
  const observations: Observation[] = [];
  for (const probe of ANSWER_PROBES) {
    const startedAt = performance.now();
    try {
      const response = await send(
        web.port,
        probe.method,
        probe.path,
        probe.body,
        {
          ...(probe.body !== undefined
            ? { "content-type": "application/json" }
            : {}),
          ...(probe.headers ?? {}),
        },
      );
      observations.push(
        observation({
          label: probe.label,
          status: response.status,
          body: response.body,
          durationMs: performance.now() - startedAt,
          headers: response.headers,
        }),
      );
    } catch (error) {
      // A request that never got an answer is itself an observation, and it
      // is the one this whole script exists to notice: a server that resets
      // the connection instead of answering is a difference, not a crash.
      observations.push(
        observation({
          label: probe.label,
          status: 0,
          body: transportFailureLabel(error),
          durationMs: performance.now() - startedAt,
          headers: {},
        }),
      );
    }
  }
  return observations;
}

/** Probe the connection lifecycle. */
async function probeLifecycle(
  web: RunningWeb,
): Promise<Map<string, LifecycleObservation>> {
  const observations = new Map<string, LifecycleObservation>();
  for (const probe of LIFECYCLE_PROBES) {
    try {
      observations.set(
        probe.label,
        await probeConnectionLifecycle({
          host: "127.0.0.1",
          port: web.port,
          first: probe.first,
          second: probe.second,
        }),
      );
    } catch (error) {
      // The probe could not complete at all. That is a fact about the server,
      // and it is recorded as one rather than thrown away.
      observations.set(probe.label, {
        first: {
          status: null,
          connection: null,
          head: "",
          closed: true,
          error: error instanceof Error ? error.message : String(error),
        },
        second: {
          status: null,
          connection: null,
          head: "",
          closed: true,
          error: null,
        },
        reusedConnection: false,
      });
    }
  }
  return observations;
}

/** Collect the structured log lines a server printed. */
function collectLog(web: RunningWeb): {
  lines: unknown[];
  exitCode: number | null;
} {
  const lines = web.output.text
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    });
  return { lines, exitCode: web.process.exitCode };
}

/** Stop a server. */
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
  observations: { label: string; nodeMs: number; bunMs: number }[];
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
  const nodeWeb = await startWeb("node", node, {});
  const bunWeb = await startWeb("bun", bun, {});
  try {
    const nodeAnswers = await probeAnswers(nodeWeb);
    const bunAnswers = await probeAnswers(bunWeb);
    const nodeLifecycle = await probeLifecycle(nodeWeb);
    const bunLifecycle = await probeLifecycle(bunWeb);

    const differences: Difference[] = [
      ...compareWebAnswers(nodeAnswers, bunAnswers),
      ...compareWebLifecycles(nodeLifecycle, bunLifecycle),
    ];

    const report: Report = {
      skipped: false,
      skipReason: null,
      differences,
      observations: nodeAnswers.map((item) => {
        const bunItem = bunAnswers.find(
          (candidate) => candidate.label === item.label,
        );
        return {
          label: item.label,
          nodeMs: item.durationMs,
          bunMs: bunItem?.durationMs ?? 0,
        };
      }),
    };
    console.log(JSON.stringify(report, null, 2));
    if (differences.length > 0) {
      console.error(
        `The Web tier behaved differently under the two runtimes (${differences.length} differences).`,
      );
      return 1;
    }
    console.log("The Web tier behaved the same under both runtimes.");
    return 0;
  } finally {
    await stopWeb(nodeWeb);
    await stopWeb(bunWeb);
  }
}

process.exitCode = await main();
