/**
 * The measurements behind the capability table.
 *
 * Each entry here is one capability of the two runtimes, measured rather
 * than remembered. The module answers the question "what does this runtime
 * actually do?", and `scripts/lib/capability-expectations.ts` answers "what
 * did we say it does?" — the gate compares the two.
 *
 * The measurements are deliberately **about values, not about flags alone**.
 * A flag that a runtime refuses is easy to see; a flag it accepts and
 * ignores is the kind of difference that hides, so the probes ask what the
 * flag *did* whenever that is observable.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  mentionsBadOption,
  mentionsMissingFile,
  PROBE_WAIT_MS,
  spawnProbeSession,
  valueProgram,
  waitFor,
  type CapabilityProbe,
  type ProbeObservation,
  type ProbeRunner,
  type ProbeSessionRunner,
} from "./capability-probes.ts";
import type { RuntimeId } from "./runtime-target.ts";

/**
 * The marker an environment file carries in the probe.
 *
 * It is what tells "the file was loaded" apart from "the file was run":
 * when the file is run as a program, the marker is part of the source
 * that the runtime quotes back in its error.
 */
const ENV_FILE_MARKER = "no-wave-capability-env-file";

/**
 * Read a file a program may not have written yet.
 *
 * A program that is still starting has not written anything, and a probe
 * that treats "the file is not there" as an error cannot tell "the program
 * never ran" from "the program has not run **yet**" — which is the
 * difference between a broken runtime and a slow one.
 */
function readIfPresent(file: string): string {
  if (!existsSync(file)) return "";
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * The probes, in the order a reader meets the differences in: configuration
 * first, then process supervision, then trust, then the code that runs.
 */
export const CAPABILITY_PROBES: readonly CapabilityProbe[] = Object.freeze([
  {
    capability: "env-file",
    question:
      "Does a missing environment file stop the runtime, and with which exit code?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      const missing = join(directory, "definitely-absent.env");
      const result = await run({
        binary,
        args: ["--env-file", missing, "-e", "console.log('started')"],
        cwd: directory,
        timeoutMs: 20_000,
      });
      return {
        exitCode: result.code,
        started: result.stdout.includes("started"),
        reportedMissingFile: mentionsMissingFile(
          `${result.stdout}\n${result.stderr}`,
        ),
      };
    },
  },
  {
    capability: "env-file-if-exists",
    question: "Does the optional environment file flag load the file it names?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      const file = join(directory, "present.env");
      // The file carries a marker comment. Both runtimes accept comments
      // in an environment file, so the file loads normally where the flag
      // is understood — and where the flag is *not* understood and the
      // file is taken for the program to run, the marker is in the output
      // of the error that says so.
      writeFileSync(
        file,
        `# ${ENV_FILE_MARKER}\nNO_WAVE_CAPABILITY_PROBE=loaded\n`,
        "utf8",
      );
      const result = await run({
        binary,
        args: [
          "--env-file-if-exists",
          file,
          "-e",
          "console.log(process.env.NO_WAVE_CAPABILITY_PROBE ?? 'absent')",
        ],
        cwd: directory,
        timeoutMs: 20_000,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      return {
        exitCode: result.code,
        loaded: result.stdout.trim() === "loaded",
        // A runtime that does not know the flag may skip it and then take
        // the file it names for the program to run. An environment file is
        // not a program, so that ends the process with an error that names
        // the file — which is how the difference is told apart from "the
        // file was simply not loaded".
        ranTheFileAsTheProgram:
          output.includes(ENV_FILE_MARKER) || output.includes("present.env"),
      };
    },
  },
  {
    capability: "unknown-flag",
    question: "Does the runtime refuse a flag it does not know?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      const result = await run({
        binary,
        args: [
          "--no-wave-capability-unknown-flag",
          "-e",
          "console.log('started')",
        ],
        cwd: directory,
        timeoutMs: 20_000,
      });
      return {
        exitCode: result.code,
        started: result.stdout.includes("started"),
        reportedBadOption: mentionsBadOption(
          `${result.stdout}\n${result.stderr}`,
        ),
      };
    },
  },
  {
    capability: "watch",
    question:
      "When a watched program's source changes, does the runtime run it again — and in which process?",
    measurable: () => true,
    measure: async ({ binary, directory, session: startSession, waitMs }) => {
      // The program appends its own process id to a file every time it
      // runs, so the probe can answer two questions at once: did it run
      // again at all, and did the second run happen in a **new** process
      // or in the one that was already running?
      const marker = join(directory, "runs.log");
      const dependency = join(directory, "dependency.mjs");
      const entry = join(directory, "entry.mjs");
      writeFileSync(dependency, "export const value = 1;\n", "utf8");
      writeFileSync(
        entry,
        [
          "import { appendFileSync } from 'node:fs';",
          "import { value } from './dependency.mjs';",
          `appendFileSync(${JSON.stringify(marker)}, String(process.pid) + ':' + value + '\\n');`,
          "",
        ].join("\n"),
        "utf8",
      );
      const session = await startSession({
        binary,
        args: ["--watch", entry],
        cwd: directory,
      });
      try {
        const started = await waitFor(
          () => readIfPresent(marker).includes(":1"),
          waitMs ?? PROBE_WAIT_MS,
        );
        if (!started) {
          return {
            ranAgain: false,
            restartedInANewProcess: false,
            firstProcessId: null,
            secondProcessId: null,
          };
        }
        writeFileSync(dependency, "export const value = 2;\n", "utf8");
        const restarted = await waitFor(
          () => readIfPresent(marker).includes(":2"),
          waitMs ?? PROBE_WAIT_MS,
        );
        const pids = readIfPresent(marker)
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => line.split(":")[0] ?? "");
        const first = pids[0] ?? null;
        const second = pids[1] ?? null;
        return {
          ranAgain: restarted,
          // Node runs the program again in a **new** process; Bun runs it
          // again in the process that was already running, so everything
          // that process holds survives the restart.
          restartedInANewProcess:
            first !== null && second !== null && first !== second,
          firstProcessId: first,
          secondProcessId: second,
        };
      } finally {
        await session.stop();
      }
    },
  },
  {
    capability: "test-runner",
    question:
      "Does the test runner give every file its own process, and does a global one file sets reach the next?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      // Two files: the first sets a global, the second reports whether it
      // can see it. Node runs every file in its own process, so the global
      // is gone by the second file; Bun runs them all in one process, so
      // the global is still there.
      const marker = join(directory, "seen.txt");
      const first = join(directory, "first.test.mjs");
      const second = join(directory, "second.test.mjs");
      writeFileSync(
        first,
        [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "test('first', () => {",
          "  globalThis.__no_wave_probe = 'leaked';",
          "  assert.ok(true);",
          "});",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        second,
        [
          "import { appendFileSync } from 'node:fs';",
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "test('second', () => {",
          `  appendFileSync(${JSON.stringify(marker)}, String(globalThis.__no_wave_probe ?? 'none') + '\\n');`,
          "  assert.ok(true);",
          "});",
          "",
        ].join("\n"),
        "utf8",
      );
      const result = await run({
        binary,
        // The two runners are spelled differently and are told different
        // things: Node's runner is `node --test`, Bun's is `bun test`.
        args:
          binary.endsWith("bun") || binary.includes("/bun")
            ? ["test", first, second]
            : ["--test", first, second],
        cwd: directory,
        timeoutMs: 60_000,
      });
      // A run that never reached the second file leaked nothing, which is
      // different from a run that reached it and found nothing.
      const leaked = readIfPresent(marker).trim();
      return {
        exitCode: result.code,
        globalLeakedIntoTheNextFile: leaked === "leaked",
      };
    },
  },
  {
    capability: "watch-preserve-output",
    question:
      "Does the runtime accept the flag that keeps a watched program's output?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      // A missing file is used on purpose: the run fails either way, and the
      // question is whether it failed because of the **flag** or because of
      // the **file**. A runtime that refuses the flag says so instead.
      const missing = join(directory, "definitely-absent-watched.js");
      const result = await run({
        binary,
        args: ["--watch-preserve-output", missing],
        cwd: directory,
        timeoutMs: 20_000,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      return {
        exitCode: result.code,
        refusedTheFlag: mentionsBadOption(output),
        failedOnTheFile: mentionsMissingFile(output),
      };
    },
  },
  {
    capability: "use-system-ca",
    question:
      "Does the runtime accept the flag that trusts the system certificate store?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      const result = await run({
        binary,
        args: ["--use-system-ca", "-e", "console.log('started')"],
        cwd: directory,
        timeoutMs: 20_000,
      });
      return {
        exitCode: result.code,
        started: result.stdout.includes("started"),
        refusedTheFlag: mentionsBadOption(`${result.stdout}\n${result.stderr}`),
      };
    },
  },
  {
    capability: "string-raw-non-ascii",
    question:
      "Does `String.raw` keep non-ASCII characters as they were written?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      // The characters are written **as characters**, not as escape
      // sequences: `String.raw` keeps the source text as it was written, so
      // an escape sequence would be kept by both runtimes and would measure
      // nothing. The plain template literal is measured alongside it,
      // because a runtime that mangles one does not necessarily mangle the
      // other.
      const program = valueProgram(
        directory,
        "string-raw.mjs",
        [
          "const raw = String.raw`中文`;",
          "const plain = `中文`;",
          "console.log(JSON.stringify({ raw, plain }));",
          "",
        ].join("\n"),
      );
      const result = await run({
        binary,
        args: [program],
        cwd: directory,
        timeoutMs: 20_000,
      });
      let parsed: { raw?: string; plain?: string } = {};
      try {
        parsed = JSON.parse(result.stdout.trim()) as {
          raw?: string;
          plain?: string;
        };
      } catch {
        // A program that did not answer is an observation too.
      }
      const raw = parsed.raw ?? "";
      const plain = parsed.plain ?? "";
      return {
        exitCode: result.code,
        rawKeepsTheCharacters: raw === "中文",
        rawBecomesEscapeText: raw === "\\u4E2D\\u6587",
        plainKeepsTheCharacters: plain === "中文",
      };
    },
  },
  {
    capability: "sqlite-driver",
    question:
      "Which parts of the SQLite driver's surface does the runtime offer?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      const program = valueProgram(
        directory,
        "sqlite-surface.mjs",
        [
          "import { DatabaseSync, StatementSync } from 'node:sqlite';",
          "const database = new DatabaseSync(':memory:');",
          "database.exec('CREATE TABLE t (value INTEGER)');",
          "const statement = database.prepare('INSERT INTO t VALUES (?)');",
          "const surface = {",
          "  databaseExec: typeof database.exec === 'function',",
          "  statementRun: typeof statement.run === 'function',",
          "  statementClose: typeof statement.close === 'function',",
          "  statementAll: typeof statement.all === 'function',",
          "};",
          "console.log(JSON.stringify(surface));",
          "",
        ].join("\n"),
      );
      const result = await run({
        binary,
        args: [program],
        cwd: directory,
        timeoutMs: 20_000,
      });
      let parsed: Record<string, boolean> = {};
      try {
        parsed = JSON.parse(result.stdout.trim()) as Record<string, boolean>;
      } catch {
        // A driver that could not be opened is an observation too.
      }
      return {
        exitCode: result.code,
        statementClose: parsed["statementClose"] === true,
        statementRun: parsed["statementRun"] === true,
        databaseExec: parsed["databaseExec"] === true,
      };
    },
  },
  {
    capability: "connection-reuse",
    question:
      "What happens when a pooled connection is used again after the server closed it?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      // The probe asks the question from the **client** side, because that
      // is where the difference shows: a server that closes a connection it
      // promised to keep is a server-side fault, and a client that cannot
      // recover from one is a client-side difference.
      // The scenario is the one the table is about: the server answers with
      // a connection it promised to keep, and then **breaks** that
      // connection. The client's pool still holds it, so the second request
      // may reach a dead socket — and what the client does about that is
      // the difference.
      const program = valueProgram(
        directory,
        "connection-reuse.mjs",
        [
          "import { createServer } from 'node:http';",
          "import { setTimeout as delay } from 'node:timers/promises';",
          "const sockets = new Set();",
          "const server = createServer((_request, response) => {",
          "  response.writeHead(200, { 'content-type': 'text/plain', connection: 'keep-alive' });",
          "  response.end('ok');",
          "});",
          "server.on('connection', (socket) => {",
          "  sockets.add(socket);",
          "  socket.on('close', () => sockets.delete(socket));",
          "});",
          "await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));",
          "const port = server.address().port;",
          "const first = await fetch(`http://127.0.0.1:${port}/`);",
          "await first.text();",
          "await delay(120);",
          "for (const socket of sockets) socket.destroy();",
          "await delay(120);",
          "let second = 'answered';",
          "try {",
          "  const response = await fetch(`http://127.0.0.1:${port}/`);",
          "  await response.text();",
          "} catch (failure) {",
          "  second = failure.cause?.code ?? failure.code ?? 'failed';",
          "}",
          "console.log(JSON.stringify({ second }));",
          "server.close();",
          "",
        ].join("\n"),
      );
      const result = await run({
        binary,
        args: [program],
        cwd: directory,
        timeoutMs: 20_000,
      });
      let parsed: { second?: string } = {};
      try {
        parsed = JSON.parse(result.stdout.trim()) as { second?: string };
      } catch {
        // A client that did not answer is an observation too.
      }
      const second = parsed.second ?? "unknown";
      return {
        exitCode: result.code,
        secondRequestAnswered: second === "answered",
        secondRequestFailedWith: second === "answered" ? null : second,
      };
    },
  },
  {
    capability: "sqlite-close-under-windows",
    question:
      "Does closing a database with a prepared statement still alive fail?",
    // The defect is reported for Windows only. On any other platform the
    // question has no answer to give, and a probe that guessed one would be
    // worse than a probe that says it could not be measured.
    measurable: (platform) => platform === "win32",
    measure: async ({ binary, directory, run }) => {
      const program = valueProgram(
        directory,
        "sqlite-close.mjs",
        [
          "import { DatabaseSync } from 'node:sqlite';",
          "const database = new DatabaseSync(':memory:');",
          "database.exec('CREATE TABLE t (value INTEGER)');",
          "database.prepare('INSERT INTO t VALUES (1)');",
          "let closed = 'closed';",
          "try { database.close(); } catch (failure) { closed = failure.code ?? 'failed'; }",
          "console.log(JSON.stringify({ closed }));",
          "",
        ].join("\n"),
      );
      const result = await run({
        binary,
        args: [program],
        cwd: directory,
        timeoutMs: 20_000,
      });
      let parsed: { closed?: string } = {};
      try {
        parsed = JSON.parse(result.stdout.trim()) as { closed?: string };
      } catch {
        // A close that did not report is an observation too.
      }
      return { exitCode: result.code, closed: parsed.closed ?? "unknown" };
    },
  },
]);

/**
 * The probe for one capability.
 *
 * A capability with no probe is a defect in this module rather than a fact
 * about the runtimes, so the lookup raises rather than returning nothing.
 */
export function capabilityProbe(capability: string): CapabilityProbe {
  const probe = CAPABILITY_PROBES.find(
    (entry) => entry.capability === capability,
  );
  if (!probe) {
    throw new Error(`No probe measures the capability "${capability}".`);
  }
  return probe;
}

/**
 * Measure one capability under one runtime.
 *
 * The measurement is a value: the same question asked of two runtimes
 * produces two values, and the gate compares them.
 */
export async function measureCapability(input: {
  readonly capability: string;
  readonly runtime: RuntimeId;
  readonly binary: string;
  readonly directory: string;
  readonly run: ProbeRunner;
  readonly session?: ProbeSessionRunner;
  readonly waitMs?: number;
}): Promise<ProbeObservation> {
  const probe = capabilityProbe(input.capability);
  const values = await probe.measure({
    runtime: input.runtime,
    binary: input.binary,
    directory: input.directory,
    run: input.run,
    session: input.session ?? spawnProbeSession,
    waitMs: input.waitMs,
  });
  return {
    capability: input.capability,
    runtime: input.runtime,
    values,
  };
}

/** Every capability the probes cover. */
export function probedCapabilities(): readonly string[] {
  return CAPABILITY_PROBES.map((probe) => probe.capability);
}
