/**
 * The measurements behind the capability table.
 *
 * Each entry here is one capability of the two runtimes, measured rather
 * than remembered. The module answers the question "what does this runtime
 * actually do?", and `scripts/lib/capability-expectations.ts` answers "what
 * did we say it does?" — the gate compares the two.
 *
 * **The measurements are deliberately about values, not about flags alone.**
 * A flag that a runtime refuses is easy to see; a flag it accepts and
 * ignores is the kind of difference that hides, so the probes ask what the
 * flag *did* whenever that is observable.
 *
 * **A measurement that did not happen is not a measurement.** Every probe
 * that needs its program to have run says so with
 * `requireCompletedRun`, which turns a program that hung or never started
 * into an **error** instead of a value. Without that, a runtime that
 * crashed before answering would be recorded as "the thing did not
 * happen" — and where the expectation is `false`, that is a **pass**.
 *
 * **A probe that did not run its program is not a negative result.** Where
 * the question is "did the runner reach the second file?", the answer has
 * to carry "yes it did" as well, because "it never got there" and "it got
 * there and found nothing" are different answers.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import {
  binaryMatchesRuntime,
  mentionsBadOption,
  mentionsMissingFile,
  PROBE_EXIT_WAIT_MS,
  PROBE_WAIT_MS,
  requireCompletedRun,
  spawnProbeSession,
  valueProgram,
  waitFor,
  type CapabilityProbe,
  type ProbeObservation,
  type ProbeRunner,
  type ProbeSessionRunner,
  type ProbeValue,
} from "./capability-probes.ts";
import type { RuntimeId } from "./runtime-target.ts";

/**
 * The marker an environment file carries in the probe.
 *
 * It is what tells "the file was loaded" apart from "the file was run":
 * when the file is taken for the program to run, the marker is part of
 * the source the runtime quotes back in its error.
 */
const ENV_FILE_MARKER = "no-wave-capability-env-file";

/**
 * The variable the environment file sets.
 *
 * It is named apart from the marker because it is what a runtime says
 * when it takes the file for the program to run: the file sets a
 * variable that does not exist, and the error names the variable. That
 * is an answer that does not depend on how the runtime spells the
 * path — and a Windows path is spelled differently.
 */
const ENV_FILE_VARIABLE = "NO_WAVE_CAPABILITY_PROBE";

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
 * The object a program printed, or null when it printed nothing usable.
 *
 * A program that crashed, or that printed something else entirely, has
 * not answered the question. The probes report that as `null` so that the
 * answer cannot be mistaken for a negative one.
 */
function parseJsonObject(output: string): Record<string, unknown> | null {
  const text = output.trim();
  if (text.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: the program did not answer.
  }
  return null;
}

/**
 * Read one boolean out of a program's answer.
 *
 * A field that is absent, or that is not a boolean, is `null` — "the
 * program did not say" — and not `false`.
 */
function readBoolean(
  values: Record<string, unknown> | null,
  name: string,
): boolean | null {
  const value = values?.[name];
  return typeof value === "boolean" ? value : null;
}

/**
 * How the release of a database's file ended.
 *
 * The four outcomes are kept apart because they mean four different
 * things:
 *
 * - `released` — the file was released: the directory could be removed
 *   after the database was closed.
 * - `busy` — the file was still locked: the removal failed with
 *   `EBUSY`, which is the reported Bun defect on Windows and means a
 *   statement was still alive.
 * - `failed` — the removal failed for some **other** reason. This is not
 *   a known defect; it is something nobody has looked at yet.
 * - `unknown` — the program did not say. Nothing was measured.
 */
export type DatabaseReleaseKind = "released" | "busy" | "failed" | "unknown";

/**
 * Classify what the removal of a database's directory reported.
 *
 * The classification is a pure function so that it can be tested without
 * a database, and so that the four outcomes are decided in **one** place
 * rather than in every probe that touches a close.
 */
export function classifyDatabaseRelease(
  raw: string | undefined,
): DatabaseReleaseKind {
  if (raw === undefined) return "unknown";
  if (raw === "released") return "released";
  if (raw === "EBUSY") return "busy";
  return "failed";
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
      const result = requireCompletedRun(
        await run({
          binary,
          args: ["--env-file", missing, "-e", "console.log('started')"],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "whether a missing environment file stops the runtime",
      );
      return {
        values: {
          exitCode: result.code,
          started: result.stdout.includes("started"),
          reportedMissingFile: mentionsMissingFile(
            `${result.stdout}\n${result.stderr}`,
          ),
        },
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
        `# ${ENV_FILE_MARKER}\n${ENV_FILE_VARIABLE}=loaded\n`,
        "utf8",
      );
      const result = requireCompletedRun(
        await run({
          binary,
          args: [
            "--env-file-if-exists",
            file,
            "-e",
            `console.log(process.env.${ENV_FILE_VARIABLE} ?? 'absent')`,
          ],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "whether the optional environment file flag loads the file",
      );
      const output = `${result.stdout}\n${result.stderr}`;
      return {
        values: {
          exitCode: result.code,
          loaded: result.stdout.trim() === "loaded",
          // A runtime that does not know the flag may skip it and then
          // take the file it names for the program to run. An environment
          // file is not a program, so that ends the process with an error
          // that quotes the file — which is how the difference is told
          // apart from "the file was simply not loaded".
          //
          // The file's **whole path** is matched, not just its name: the
          // path belongs to this probe's own directory, so nothing else
          // can produce it by accident.
          //
          // Two more names are matched as well, because a path is spelled
          // differently on Windows and a runtime that quotes it may spell
          // it with escaped separators: the file's **name**, which is in
          // the quoted path either way, and the **variable** the file
          // sets, which is what the error names when the file is run as
          // the program.
          ranTheFileAsTheProgram:
            output.includes(ENV_FILE_MARKER) ||
            output.includes(file) ||
            output.includes(basename(file)) ||
            output.includes(ENV_FILE_VARIABLE),
        },
      };
    },
  },
  {
    capability: "unknown-flag",
    question: "Does the runtime refuse a flag it does not know?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      const result = requireCompletedRun(
        await run({
          binary,
          args: [
            "--no-wave-capability-unknown-flag",
            "-e",
            "console.log('started')",
          ],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "whether the runtime refuses a flag it does not know",
      );
      return {
        values: {
          exitCode: result.code,
          started: result.stdout.includes("started"),
          reportedBadOption: mentionsBadOption(
            `${result.stdout}\n${result.stderr}`,
          ),
        },
      };
    },
  },
  {
    capability: "watch",
    question:
      "When a watched program's source changes, does the runtime run it again — and in which process?",
    measurable: () => true,
    measure: async ({
      binary,
      directory,
      session: startSession,
      waitMs,
    }): Promise<{
      readonly values: Readonly<Record<string, ProbeValue>>;
      readonly diagnostics?: Readonly<Record<string, ProbeValue>>;
    }> => {
      // The program appends its own process id to a file every time it
      // runs, so the probe can answer three questions at once: did it run
      // again at all, did the second run see the **new** source, and did
      // the second run happen in a **new** process or in the one that was
      // already running?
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
        if (!session.started) {
          // The watcher never started. That is not "the runtime did not
          // restart the program": it is that nothing was measured.
          throw new Error(
            `the watcher could not be started: ${session.failure ?? "unknown reason"}.`,
          );
        }
        const started = await waitFor(
          () => readIfPresent(marker).length > 0,
          waitMs ?? PROBE_WAIT_MS,
        );
        if (!started) {
          // The runtime started but never ran the program. Whether that
          // is a refusal of `--watch` or something else is in its output.
          return {
            values: {
              ranAgain: false,
              restartedInANewProcess: false,
              restartedWithTheNewValue: false,
            },
            diagnostics: {
              watcherOutput: session.stderr().trim().slice(0, 400),
              watcherStdout: session.stdout().trim().slice(0, 400),
              runCount: 0,
            },
          };
        }
        writeFileSync(dependency, "export const value = 2;\n", "utf8");
        // The second run is detected by the **number** of runs, not by the
        // value it saw: a runtime that restarts but serves the old source
        // has restarted, and reporting that as "it did not restart" would
        // hide a real difference behind a wrong one.
        const restarted = await waitFor(
          () => runLines(marker).length >= 2,
          waitMs ?? PROBE_WAIT_MS,
        );
        const lines = runLines(marker);
        const first = lines[0] ?? null;
        const second = lines[1] ?? null;
        const firstPid = first?.split(":")[0] ?? null;
        const secondPid = second?.split(":")[0] ?? null;
        return {
          values: {
            ranAgain: restarted && lines.length >= 2,
            // Node runs the program again in a **new** process; Bun runs it
            // again in the process that was already running, so everything
            // that process holds survives the restart.
            restartedInANewProcess:
              firstPid !== null && secondPid !== null && firstPid !== secondPid,
            // Both runtimes are expected to pick the new source up. A
            // runtime that restarted with the old source would be a
            // difference nobody wrote down.
            restartedWithTheNewValue: second?.endsWith(":2") ?? false,
          },
          diagnostics: {
            // The process ids are inherently per-runtime, so they are
            // recorded rather than compared: two runs of the **same**
            // runtime have different ids too.
            firstProcessId: firstPid,
            secondProcessId: secondPid,
            runCount: lines.length,
            // What the watcher said. A watcher that did not restart is
            // a question the report has to answer, and the answer is in
            // the watcher's own output — how many files it watches, and
            // whether it said anything at all.
            watcherOutput: session.stderr().trim().slice(0, 400),
            watcherStdout: session.stdout().trim().slice(0, 400),
          },
        };
      } finally {
        await session.stop();
      }
    },
  },
  {
    capability: "watch-exit",
    question:
      "When a watched program has finished its work, does its own process end — and does the watcher still reload it afterwards?",
    measurable: () => true,
    measure: async ({
      binary,
      directory,
      session: startSession,
      waitMs,
    }): Promise<{
      readonly values: Readonly<Record<string, ProbeValue>>;
      readonly diagnostics?: Readonly<Record<string, ProbeValue>>;
    }> => {
      // Two programs, because the two questions need two programs.
      //
      // The first one has finished its work: it keeps nothing alive, so
      // its event loop drains and the process ends — unless the watcher's
      // own file handle keeps it alive. Its `exit` handler is what says
      // which of the two happened.
      //
      // The second one is **still running** when the watcher restarts it,
      // because a watcher that does not wait for a program to finish its
      // shutdown cannot be observed on a program that has already gone.
      // Its shutdown is asynchronous, because a real one is: a role
      // releases a database and closes a listener, and neither happens in
      // one turn.
      const endingMarker = join(directory, "ending.log");
      const stoppingMarker = join(directory, "stopping.log");
      const endingEntry = join(directory, "ending.mjs");
      const stoppingEntry = join(directory, "stopping.mjs");
      writeFileSync(
        endingEntry,
        [
          "import { appendFileSync } from 'node:fs';",
          `const marker = ${JSON.stringify(endingMarker)};`,
          "appendFileSync(marker, 'run:' + process.pid + '\\n');",
          "process.on('exit', () => { appendFileSync(marker, 'exit\\n'); });",
          "",
        ].join("\n"),
        "utf8",
      );
      const stoppingSource = [
        "import { appendFileSync } from 'node:fs';",
        `const marker = ${JSON.stringify(stoppingMarker)};`,
        "appendFileSync(marker, 'run:' + process.pid + '\\n');",
        // The program says when it **ended**. The marker is written from
        // the `exit` handler, so it is the runtime's own word for "this
        // process is over" — and the order of the markers is what
        // answers the question: a watcher that waits for the program puts
        // this marker **before** the next run, and a watcher that replaces
        // the program never gets to write it.
        //
        // The order is the measurement, rather than the marker's
        // presence, because a signal cannot be delivered to another
        // process on Windows: there, `SIGTERM` terminates the process
        // outright, so no cleanup of any kind runs there. A measurement
        // that needed the signal handler would report "the program never
        // finished" for a watcher that did everything it could.
        "process.on('exit', () => { appendFileSync(marker, 'ended\\n'); });",
        // The program stays alive until it is asked to stop. A signal
        // handler on its own does **not** keep an event loop running —
        // measured on both runtimes — so the program needs a handle of
        // its own, the way a real role holds a database connection and a
        // listener.
        "setInterval(() => {}, 1000);",
        // A program that is asked to stop ends itself. This is what the
        // repository's roles do, and it is what has to keep working: the
        // watcher has to reload a program that ends its own process.
        "process.on('SIGTERM', async () => {",
        "  appendFileSync(marker, 'stopping\\n');",
        // The shutdown takes a moment, because a real one does: a role
        // releases a database and closes a listener, and neither happens
        // in one turn. The wait is long enough that a watcher which
        // **replaces** the running process is unmistakably different
        // from one which waits for it.
        "  await new Promise((resolve) => setTimeout(resolve, 1000));",
        "  appendFileSync(marker, 'closed\\n');",
        "  process.exit(0);",
        "});",
        "",
      ].join("\n");
      writeFileSync(stoppingEntry, stoppingSource, "utf8");
      const ending = await startSession({
        binary,
        args: ["--watch", endingEntry],
        cwd: directory,
      });
      let ranTheProgram = false;
      let endedOnItsOwn = false;
      try {
        if (!ending.started) {
          throw new Error(
            `the watcher could not be started: ${ending.failure ?? "unknown reason"}.`,
          );
        }
        ranTheProgram = await waitFor(
          () => runLines(endingMarker).some((line) => line.startsWith("run:")),
          waitMs ?? PROBE_WAIT_MS,
        );
        // The program ends by itself when its event loop drains — under
        // Node.js, which runs it in a process of its own. Under Bun the
        // watcher's file handle keeps that process alive, so the program
        // does not end unless it says so itself.
        endedOnItsOwn = await waitFor(
          () => runLines(endingMarker).includes("exit"),
          PROBE_EXIT_WAIT_MS,
        );
      } finally {
        // The programs are killed by **name** — by the process ids they
        // wrote down — and not by a timer inside the program. A program
        // that ends by itself after a fixed number of milliseconds is a
        // program whose cleanup races the measurement: on a slow machine
        // the timer can fire before the watcher has noticed the change,
        // and the probe then reports a difference that is not there.
        //
        // A program that is left behind is a different problem: it holds
        // the watcher's output pipe open, so the session's own stop would
        // wait for it. So the ids are the cleanup.
        killRecordedProcesses(endingMarker);
        await ending.stop();
      }
      const stopping = await startSession({
        binary,
        args: ["--watch", stoppingEntry],
        cwd: directory,
      });
      try {
        if (!stopping.started) {
          throw new Error(
            `the watcher could not be started: ${stopping.failure ?? "unknown reason"}.`,
          );
        }
        const started = await waitFor(
          () =>
            runLines(stoppingMarker).some((line) => line.startsWith("run:")),
          waitMs ?? PROBE_WAIT_MS,
        );
        // The source changes, and the watcher has to run the program
        // again. The program that is asked to stop ends its own process
        // here, so this also proves that ending itself does not cost the
        // program its reload.
        writeFileSync(
          stoppingEntry,
          `${stoppingSource}// the source changed\n`,
          "utf8",
        );
        const reloadedAfterTheChange = await waitFor(
          () =>
            runLines(stoppingMarker).filter((line) => line.startsWith("run:"))
              .length >= 2,
          waitMs ?? PROBE_WAIT_MS,
        );
        const lines = runLines(stoppingMarker);
        const runs = lines.filter((line) => line.startsWith("run:"));
        // The order of the markers is the answer. The first run's `ended`
        // marker means the program finished; the second run's `run`
        // marker means the watcher started it again. A watcher that waits
        // for the program puts the first before the second, and a watcher
        // that replaces the program never gets to write the first at all.
        const firstEnd = lines.indexOf("ended");
        const secondRun = lines.findIndex(
          (line, index) => index > 0 && line.startsWith("run:"),
        );
        return {
          values: {
            ranTheProgram: ranTheProgram && started,
            endedOnItsOwn,
            reloadedAfterTheChange,
            // The watcher gave the program the time to finish its shutdown
            // — or it did not, and the program's own end never happened.
            // A role's cleanup is asynchronous, so a watcher that does not
            // wait cuts it short.
            waitedForTheProgramToEnd:
              firstEnd >= 0 && secondRun >= 0 && firstEnd < secondRun,
          },
          diagnostics: {
            // The process ids are per-runtime facts, so they are recorded
            // rather than compared: the same runtime gives two runs
            // different ids under Node.js and the **same** id under Bun.
            firstProcessId: runs[0]?.split(":")[1] ?? null,
            secondProcessId: runs[1]?.split(":")[1] ?? null,
            runCount: runs.length,
            watcherOutput: stopping.stderr().trim().slice(0, 400),
            watcherStdout: stopping.stdout().trim().slice(0, 400),
          },
        };
      } finally {
        // The same cleanup as above: the programs are killed by the ids
        // they wrote down, so nothing is left holding the watcher's pipe.
        killRecordedProcesses(stoppingMarker);
        await stopping.stop();
      }
    },
  },
  {
    capability: "test-runner",
    question:
      "Does the test runner give every file its own process, and does a global one file sets reach the next?",
    measurable: () => true,
    measure: async ({ binary, directory, run, runtime }) => {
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
      const result = requireCompletedRun(
        await run({
          binary,
          // The two runners are spelled differently. Which one to use is
          // decided by the **runtime under test**, which the gate knows,
          // and not by the shape of the binary's path: a path is not an
          // identity, and `bun.exe` on Windows is not `bun` on Linux.
          //
          // The files are named by their **base name**, not by their
          // absolute path, and the runner is started **in** the
          // directory that holds them. The reason is Bun's: `bun test`
          // treats its arguments as **filters** — patterns matched
          // against the paths it walks — so an absolute path is a
          // pattern, not a file. On Windows that path is spelled with
          // backslashes, which match nothing, and the runner then runs
          // **no file at all**. The probe would answer "the global did
          // not leak", which is the same answer Node is expected to
          // give, and the gate would pass on a runner that had not run.
          args:
            runtime === "bun"
              ? ["test", basename(first), basename(second)]
              : ["--test", basename(first), basename(second)],
          cwd: directory,
          timeoutMs: 60_000,
        }),
        "whether the test runner reaches the second file",
      );
      const leaked = readIfPresent(marker).trim();
      return {
        values: {
          exitCode: result.code,
          // Whether the runner **reached** the second file at all. Without
          // it, a runner that ran neither file would report "no leak",
          // which is the same answer the Node expectation wants — and the
          // gate would pass on a runner that does not work.
          reachedTheSecondFile: leaked.length > 0,
          globalLeakedIntoTheNextFile: leaked === "leaked",
        },
      };
    },
  },
  {
    capability: "watch-preserve-output",
    question:
      "Does the runtime accept the flag that keeps a watched program's output?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      // A missing file is used on purpose: the run fails either way, and
      // the question is whether it failed because of the **flag** or
      // because of the **file**. A runtime that refuses the flag says so
      // instead.
      const missing = join(directory, "definitely-absent-watched.js");
      const result = requireCompletedRun(
        await run({
          binary,
          args: ["--watch-preserve-output", missing],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "whether the runtime accepts the flag that preserves watch output",
      );
      const output = `${result.stdout}\n${result.stderr}`;
      return {
        values: {
          exitCode: result.code,
          refusedTheFlag: mentionsBadOption(output),
          failedOnTheFile: mentionsMissingFile(output),
        },
      };
    },
  },
  {
    capability: "use-system-ca",
    question:
      "Does the runtime accept the flag that trusts the system certificate store?",
    measurable: () => true,
    measure: async ({ binary, directory, run }) => {
      const result = requireCompletedRun(
        await run({
          binary,
          args: ["--use-system-ca", "-e", "console.log('started')"],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "whether the runtime accepts the system certificate flag",
      );
      return {
        values: {
          exitCode: result.code,
          started: result.stdout.includes("started"),
          refusedTheFlag: mentionsBadOption(
            `${result.stdout}\n${result.stderr}`,
          ),
        },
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
      const result = requireCompletedRun(
        await run({
          binary,
          args: [program],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "what `String.raw` does with non-ASCII text",
      );
      const parsed = parseJsonObject(result.stdout);
      const raw = typeof parsed?.["raw"] === "string" ? parsed["raw"] : "";
      const plain =
        typeof parsed?.["plain"] === "string" ? parsed["plain"] : "";
      return {
        values: {
          exitCode: result.code,
          // Whether the program answered at all. Without it, a program
          // that printed nothing would report "the characters were not
          // kept" — and for Bun that happens to be the expected answer.
          answered: parsed !== null,
          rawKeepsTheCharacters: parsed !== null && raw === "中文",
          rawBecomesEscapeText: parsed !== null && raw === "\\u4E2D\\u6587",
          plainKeepsTheCharacters: parsed !== null && plain === "中文",
        },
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
      const result = requireCompletedRun(
        await run({
          binary,
          args: [program],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "which parts of the SQLite driver's surface the runtime offers",
      );
      const parsed = parseJsonObject(result.stdout);
      return {
        values: {
          exitCode: result.code,
          // Whether the driver answered at all. A driver that could not be
          // opened reports nothing, and "the driver offers nothing" is
          // what the measurement would otherwise say.
          surfaceRead: parsed !== null,
          statementClose: readBoolean(parsed, "statementClose"),
          statementRun: readBoolean(parsed, "statementRun"),
          databaseExec: readBoolean(parsed, "databaseExec"),
        },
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
      const result = requireCompletedRun(
        await run({
          binary,
          args: [program],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "what happens when a pooled connection is used again",
      );
      const parsed = parseJsonObject(result.stdout);
      const second =
        typeof parsed?.["second"] === "string" ? parsed["second"] : null;
      return {
        values: {
          exitCode: result.code,
          // Whether the client answered at all. A client that printed
          // nothing has not said whether it recovered.
          answered: second !== null,
          secondRequestAnswered: second === "answered",
          // `null` means "the second request was answered"; a string
          // names the failure. The two are different values and the gate
          // compares them as such.
          secondRequestFailedWith:
            second === null ? "unknown" : second === "answered" ? null : second,
        },
      };
    },
  },
  {
    capability: "sqlite-close-under-windows",
    question:
      "Does closing a database with a prepared statement still alive release the file?",
    // The defect is reported for Windows only. On any other platform the
    // question has no answer to give, and a probe that guessed one would be
    // worse than a probe that says it could not be measured.
    //
    // On POSIX an open file can be removed, so the file is released
    // whether the runtime kept the statement or not — the question only
    // has an answer where an open file **locks** it.
    measurable: (platform) => platform === "win32",
    measure: async ({ binary, directory, run }) => {
      const program = valueProgram(
        directory,
        "sqlite-release.mjs",
        [
          "import { DatabaseSync } from 'node:sqlite';",
          "import { mkdtempSync, rmSync } from 'node:fs';",
          "import { join } from 'node:path';",
          // A **file** database in a directory of its own. The defect is
          // about the file staying locked, and an in-memory database has
          // no file to lock.
          "const directory = mkdtempSync(join(process.cwd(), 'database-'));",
          "const database = new DatabaseSync(join(directory, 'data.db'));",
          "database.exec('CREATE TABLE t (value INTEGER)');",
          // The statement is **held** in a variable on purpose. A
          // statement that is prepared and immediately dropped may be
          // collected before the close is attempted, and then there is
          // nothing left to keep the file locked — and the question
          // would be answered by a runtime that had nothing to release.
          "const statement = database.prepare('INSERT INTO t VALUES (?)');",
          // Whether the close itself failed is recorded, but it is not
          // the question: Node.js closes through `sqlite3_close_v2`,
          // which never reports a busy connection, and the defect was
          // never "the close throws". What the defect was is that the
          // **file** stayed locked afterwards.
          "let closeError = null;",
          "try { database.close(); } catch (failure) { closeError = failure.code ?? 'failed'; }",
          // The question: is the file released? On Windows an open file
          // cannot be removed, so the directory cannot be removed either
          // — and that is the symptom the defect was reported with.
          "let released = 'unknown';",
          "try {",
          "  rmSync(directory, { recursive: true, force: true });",
          "  released = 'released';",
          "} catch (failure) {",
          "  released = failure.code ?? 'failed';",
          "}",
          // The statement is used after the removal so that it cannot be
          // collected before the close.
          "console.log(JSON.stringify({ released, closeError, heldAStatement: statement !== undefined }));",
          "",
        ].join("\n"),
      );
      const result = requireCompletedRun(
        await run({
          binary,
          args: [program],
          cwd: directory,
          timeoutMs: 20_000,
        }),
        "whether closing a database with a live statement releases the file",
      );
      const parsed = parseJsonObject(result.stdout);
      const raw =
        typeof parsed?.["released"] === "string"
          ? parsed["released"]
          : undefined;
      const closeError =
        parsed && "closeError" in parsed
          ? ((parsed["closeError"] ?? null) as string | null)
          : undefined;
      return {
        values: {
          exitCode: result.code,
          // **What** happened to the file, not merely that the program
          // ended. The exit code is 0 whether the file was released or
          // not, so on its own it says nothing about the release at all.
          releasedKind: classifyDatabaseRelease(raw),
          // Whether the close itself threw. Both runtimes are expected
          // to close without an error: the defect is the file that stays
          // locked, not an error the close reports.
          closeError: closeError ?? null,
        },
        diagnostics: {
          releaseDetail: raw ?? null,
        },
      };
    },
  },
]);

/**
 * The lines a watched program wrote, one per run.
 */
function runLines(marker: string): string[] {
  return readIfPresent(marker)
    .split("\n")
    .filter((line) => line.length > 0);
}

/**
 * Kill the processes a watched program recorded, by their ids.
 *
 * A watched program can leave a process behind: under Node.js the watcher
 * starts the program in a process of its own, and killing the watcher does
 * not kill that program. The orphan then holds the watcher's output pipe
 * open, so the session's own stop waits for it.
 *
 * The ids are the cleanup, and they are safe to use: they were written by
 * the program a few seconds ago, and a process id that has just been used
 * is not reused while the system still has it in its table.
 */
function killRecordedProcesses(marker: string): void {
  for (const line of runLines(marker)) {
    if (!line.startsWith("run:")) continue;
    const pid = Number(line.slice("run:".length));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process is already gone, or it is not ours to kill. Either
      // way there is nothing left to clean up.
    }
  }
}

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
  // Every capability, under every runtime, gets a directory of its own
  // inside the directory it was given. Two probes that share a directory
  // share their marker files: the watcher's list of runs ends up with the
  // test runner's runs in it, and the second probe reads the first one's
  // answer. The symptom is a difference that appears and disappears
  // depending on the order the probes ran in — the kind of defect that
  // trains people to ignore a red light.
  //
  // The runtime is part of the path as well as the capability, because
  // the same marker file means different things to the two runtimes: the
  // watcher appends its process ids to `runs.log`, and the test runner
  // writes what it saw into `seen.txt`. A caller that hands the same
  // directory to both runtimes would otherwise have the second runtime
  // read the first one's answer.
  const directory = join(input.directory, input.capability, input.runtime);
  mkdirSync(directory, { recursive: true });
  const measured = await probe.measure({
    runtime: input.runtime,
    binary: input.binary,
    directory,
    run: input.run,
    session: input.session ?? spawnProbeSession,
    waitMs: input.waitMs,
  });
  return {
    capability: input.capability,
    runtime: input.runtime,
    values: measured.values,
    ...(measured.diagnostics ? { diagnostics: measured.diagnostics } : {}),
  };
}

/** Every capability the probes cover. */
export function probedCapabilities(): readonly string[] {
  return CAPABILITY_PROBES.map((probe) => probe.capability);
}

/**
 * The capabilities a probe can measure on a platform.
 *
 * The gate reports the ones it cannot measure as **skipped** rather than
 * as passed, so this list is what a reader checks to see what a run on a
 * given platform actually covered.
 */
export function measurableCapabilities(
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  return CAPABILITY_PROBES.filter((probe) => probe.measurable(platform)).map(
    (probe) => probe.capability,
  );
}

/**
 * Whether a binary is the runtime it is supposed to be.
 *
 * Re-exported here so that the measurement layer and the command agree on
 * one definition of "the same runtime".
 */
export { binaryMatchesRuntime };

/** The values a probe may report. */
export type { ProbeValue };
