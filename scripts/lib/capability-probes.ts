/**
 * The probes that measure what the two runtimes actually do.
 *
 * **Why this module exists.** The repository keeps a table of the ways the
 * two runtimes differ (`scripts/lib/runtime-capabilities.ts`), and the
 * doctor prints it to whoever wants to know what the runtime switch will do
 * before they flip it. Every entry in that table was, until now, supported
 * by **prose**: "measured under Node.js 24.23.0 and Bun 1.4.5 on the same
 * machine". Prose does not go stale loudly. When Bun accepted a flag the
 * table said it refused, nothing noticed — the table simply became a lie
 * that everyone read and nobody checked.
 *
 * So each capability gets a **probe**: a small program that is run under
 * each runtime and answers one question with a value that can be compared
 * to another value. The comparison is what `pnpm runtime:capabilities` does;
 * this module only measures.
 *
 * **What a probe may do.** A probe runs a child process under the runtime
 * under test. It must be:
 *
 *   - **fast**, because the gate runs in CI and a probe that takes seconds
 *     is a probe that gets skipped;
 *   - **deterministic**, because a probe that answers differently on a
 *     busy machine is a probe that trains people to ignore it;
 *   - **observable**, because the answer has to be a value, not a feeling.
 *
 * **What a probe may not do.** A probe may not depend on the repository's
 * own code, on the network, or on the wall clock. A probe that needs a
 * platform it is not running on reports that it cannot be measured here —
 * it does not guess.
 *
 * **A measurement that did not happen is not a measurement.** The three
 * ways a child process can end — it exited, it was killed because it took
 * too long, or it never started — are three different facts, and a probe
 * that cannot tell them apart turns "the runtime hung" into "the runtime
 * answered `null`". So `ProbeRun` carries an **outcome**, and a probe that
 * did not get a clean exit raises `ProbeExecutionError` instead of
 * returning a value that would be compared against an expectation.
 */
import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

import type { RuntimeId } from "./runtime-target.ts";

/**
 * How a child process ended.
 *
 * - `exited` — the program ran and ended on its own. The exit code says
 *   whether it succeeded, and a non-zero code can be the *expected*
 *   answer (a runtime that refuses a flag exits non-zero on purpose).
 * - `timeout` — the program was still running when the probe's limit ran
 *   out, and was killed. **Nothing was measured.**
 * - `spawn-failed` — the program never started. **Nothing was measured.**
 *
 * The last two are errors, not answers. A probe that turns either of them
 * into a value has turned a broken measurement into a passing one.
 */
export type ProbeOutcome = "exited" | "timeout" | "spawn-failed";

/**
 * What running a program under a runtime produced.
 *
 * The fields are the whole of what a probe may look at. Anything else a
 * probe wants to know has to be put into the program's **output**, so
 * that the answer is a value rather than a rendering of one.
 */
export type ProbeRun = {
  /** How the program ended. */
  readonly outcome: ProbeOutcome;
  /** The exit code, or null when the program did not exit on its own. */
  readonly code: number | null;
  /** Everything the program wrote to stdout. */
  readonly stdout: string;
  /** Everything the program wrote to stderr. */
  readonly stderr: string;
  /** Why the program did not exit, when it did not. */
  readonly failure: string | null;
};

/**
 * A measurement that could not be made.
 *
 * The gate turns this into an **error**, which is neither a pass nor a
 * fail: the question was not answered, and a question that was not
 * answered must never look like one that was.
 */
export class ProbeExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProbeExecutionError";
  }
}

/**
 * Run a program under a runtime.
 *
 * The default implementation spawns the runtime's binary. Tests inject
 * their own, so the probes' *logic* can be checked without a runtime.
 */
export type ProbeRunner = (input: {
  readonly binary: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
}) => Promise<ProbeRun>;

/** One measurement, in a form two runtimes can be compared in. */
export type ProbeObservation = {
  /** The capability this observation belongs to. */
  readonly capability: string;
  /** Which runtime produced it. */
  readonly runtime: RuntimeId;
  /**
   * The comparable values.
   *
   * Every value here is compared against an expectation, so every value
   * here has to be **comparable between the two runtimes**. A value that
   * is inherently per-runtime (a process id, say) belongs in
   * `diagnostics` instead: comparing two process ids would report a
   * difference on every single run.
   */
  readonly values: Readonly<Record<string, ProbeValue>>;
  /**
   * Facts that are worth recording but must not be compared.
   *
   * They are shown to whoever reads the report and are never part of a
   * pass or a fail.
   */
  readonly diagnostics?: Readonly<Record<string, ProbeValue>>;
};

/** A value a probe can report. */
export type ProbeValue = string | number | boolean | null;

/** One probe: a capability, and how to measure it. */
export type CapabilityProbe = {
  /** The capability this probe measures. */
  readonly capability: string;
  /** A sentence saying what the probe asks. */
  readonly question: string;
  /**
   * Whether the probe can run on this platform.
   *
   * A probe that cannot run reports that it could not be measured, and the
   * gate says so rather than pretending the two runtimes agree.
   */
  readonly measurable: (platform: NodeJS.Platform) => boolean;
  /** Measure the capability under one runtime. */
  measure: (input: {
    readonly runtime: RuntimeId;
    readonly binary: string;
    readonly directory: string;
    readonly run: ProbeRunner;
    readonly session: ProbeSessionRunner;
    /**
     * How long a probe may wait for a runtime to do something slow.
     *
     * Most probes finish in well under a second; the ones that wait for a
     * runtime to notice a change need longer. The default is generous and
     * the tests shorten it, so a test does not spend half a minute
     * watching a runtime that was never going to behave.
     */
    readonly waitMs?: number;
  }) => Promise<{
    readonly values: Readonly<Record<string, ProbeValue>>;
    readonly diagnostics?: Readonly<Record<string, ProbeValue>>;
  }>;
};

/**
 * How long a probe may take before it is treated as a failure.
 *
 * The limit is generous for what the probes do (they all finish in well
 * under a second) and short enough that a hung runtime is reported rather
 * than waited on.
 */
export const PROBE_TIMEOUT_MS = 20_000;

/**
 * How long a probe waits for a runtime to notice a change.
 *
 * A watcher does not answer the instant a file changes: it polls, and
 * under a busy machine it can take a while. The limit is generous on
 * purpose — a probe that gives up too early reports a difference that is
 * not there, and a gate that cries wolf is a gate people stop reading.
 */
export const PROBE_WAIT_MS = 15_000;

/**
 * The environment a probe's child process gets.
 *
 * The probes spawn the runtimes themselves, and a runtime that starts
 * without `HOME` or (on Windows) without `SystemRoot` behaves differently
 * from one that starts with them — so the environment a probe runs under
 * has to be a real one, not an empty one. `NODE_OPTIONS` is deliberately
 * **not** passed through: the probes ask what the runtime does with a flag
 * on the command line, and an inherited `NODE_OPTIONS` would answer a
 * different question.
 */
export function probeEnvironment(
  extra?: Readonly<Record<string, string>>,
): Record<string, string> {
  const source = process.env;
  const environment: Record<string, string> = {};
  const kept = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "BUN_INSTALL",
  ];
  for (const name of kept) {
    const value = source[name];
    if (value !== undefined) environment[name] = value;
  }
  return { ...environment, ...(extra ?? {}) };
}

/**
 * Spawn a program and collect what it produced.
 *
 * The three outcomes are kept apart: a program that exits, a program that
 * is killed for taking too long, and a program that never started are
 * three different facts about the run.
 */
export const spawnProbeRunner: ProbeRunner = async ({
  binary,
  args,
  cwd,
  timeoutMs,
}) => {
  return await new Promise<ProbeRun>((resolve) => {
    const child = spawn(binary, [...args], {
      cwd,
      env: probeEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let outcome: ProbeOutcome = "exited";
    let failure: string | null = null;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ outcome, code, stdout, stderr, failure });
    };
    const timer = setTimeout(() => {
      outcome = "timeout";
      failure = `the program was still running after ${timeoutMs}ms and was stopped`;
      child.kill("SIGKILL");
      // The kill is not waited for: a program that ignores it would
      // otherwise hold the gate open for as long as it liked.
      finish(null);
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (failure_: Error) => {
      outcome = "spawn-failed";
      failure = failure_.message;
      stderr += failure_.message;
      finish(null);
    });
    child.once("close", (code) => finish(code));
  });
};

/**
 * A running program that keeps going until it is stopped.
 *
 * A watcher is exactly this: it starts, waits for a change, and runs
 * again. A probe that only ever sees the end of a process cannot tell
 * "restarted" from "never started", so the framework carries a second
 * kind of runner for the programs that do not end on their own.
 */
export type ProbeSession = {
  /** Whether the program started at all. */
  readonly started: boolean;
  /** Why it did not start, when it did not. */
  readonly failure: string | null;
  /** Everything the program has written to stdout so far. */
  readonly stdout: () => string;
  /** Everything the program has written to stderr so far. */
  readonly stderr: () => string;
  /** Stop the program and wait for it to be gone. */
  readonly stop: () => Promise<void>;
};

/**
 * Start a program that keeps running.
 *
 * The runner is given a program that prints a line each time it runs, so
 * the probe can count the runs and read the values they printed.
 */
export type ProbeSessionRunner = (input: {
  readonly binary: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
}) => Promise<ProbeSession>;

/**
 * Start a long-running program and collect what it produces.
 *
 * The process is killed when the session is stopped, and the session is
 * stopped even if the probe throws — a probe that leaves a watcher running
 * would keep a directory watched after the gate has moved on.
 *
 * A program that cannot be started is **not** an exception here: the
 * session says it never started, and the probe decides what that means.
 * Letting the `error` event go unhandled would take the whole gate down
 * with an uncaught exception, which is the opposite of reporting.
 */
export const spawnProbeSession: ProbeSessionRunner = async ({
  binary,
  args,
  cwd,
  env,
}) => {
  const child = spawn(binary, [...args], {
    cwd,
    env: probeEnvironment(env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let failure: string | null = null;
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const stopped = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
  child.once("error", (failure_: Error) => {
    failure = failure_.message;
    stderr += failure_.message;
  });
  // The session is not handed back until the operating system has said
  // whether the program started. Node emits `spawn` when the process is
  // running and `error` when it never was, and the answer arrives on the
  // next turn of the event loop — so a session that returned immediately
  // would report "started" for a program that never ran, which is the
  // failure this whole mechanism exists to prevent.
  const started = await new Promise<boolean>((resolve) => {
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
  return {
    started,
    failure,
    stdout: () => stdout,
    stderr: () => stderr,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
      await stopped;
    },
  };
};

/**
 * The temporary directories the probes have created.
 *
 * A probe writes a program, an environment file and a marker file into a
 * directory of its own, so that two probes — or two runtimes — cannot see
 * each other's files. Those directories are removed when the gate is done
 * with them; without that, every run of the gate would leave a directory
 * behind in the system's temporary directory, forever.
 */
const probeDirectories = new Set<string>();

/**
 * The temporary directory, spelled the way the platform spells it.
 *
 * **A Windows path has two spellings.** The long one
 * (`C:\Users\runneradmin\AppData\Local\Temp`) and the short 8.3 one
 * (`C:\Users\RUNNER~1\AppData\Local\Temp`). The runner's `TEMP` is the
 * short one, and a runtime that resolves a path to its canonical form
 * — Bun does, when it decides which files it may watch — then compares
 * the two spellings **as strings** and concludes that a file inside its
 * own working directory is outside it. The watcher then never sees the
 * change, and the probe answers "the runtime did not restart" for a
 * runtime that restarts perfectly well.
 *
 * The probe's files therefore live in the **canonical** spelling of the
 * temporary directory: one spelling, everywhere.
 */
export function canonicalTempRoot(): string {
  const root = tmpdir();
  try {
    // `realpathSync.native` is the one that asks the operating system for
    // the canonical form. On Windows that is the long spelling
    // (`C:\Users\runneradmin\...`), where the environment's `TEMP` may
    // be the short one (`C:\Users\RUNNER~1\...`). Not every runtime
    // implements the `native` variant, so the portable one is the
    // fallback — both answer the same question.
    const native = (
      realpathSync as unknown as {
        native?: (path: string) => string;
      }
    ).native;
    return native ? native(root) : realpathSync(root);
  } catch {
    // A temporary directory that cannot be resolved is still a
    // temporary directory; the probes do not depend on the spelling.
    return root;
  }
}

/**
 * A fresh directory for a probe's files.
 *
 * The directory is remembered so that `removeProbeDirectories` can clean
 * it up.
 */
export function probeDirectory(): string {
  const directory = mkdtempSync(
    join(canonicalTempRoot(), "no-wave-capability-"),
  );
  probeDirectories.add(directory);
  return directory;
}

/**
 * Remove every directory the probes created.
 *
 * A directory that cannot be removed is left alone rather than turned into
 * an error: the operating system owns the temporary directory, and a
 * failure to tidy up must not turn a passing gate into a failing one.
 * What it must not do is hide the leftovers, so the names are returned.
 */
export function removeProbeDirectories(): readonly string[] {
  const removed: string[] = [];
  for (const directory of probeDirectories) {
    try {
      rmSync(directory, { recursive: true, force: true });
      removed.push(directory);
    } catch {
      // Left behind on purpose; the caller is told about it below.
    }
  }
  probeDirectories.clear();
  return removed;
}

/**
 * The name of a runtime's binary, without the platform's suffixes.
 *
 * `C:\Program Files\nodejs\node.exe` and `/usr/local/bin/node` both name
 * the same runtime, and a check that only understood one of them would
 * miss a Bun binary installed under the other.
 */
export function runtimeBinaryName(
  binary: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const base = basename(binary.replace(/\\/g, "/")).toLowerCase();
  const withoutExtension = base.replace(/\.(exe|cmd|bat|ps1)$/, "");
  // The npm shims on Windows are `bun.cmd` next to `bun.exe`; both are
  // reduced to the same name here.
  return platform === "win32" ? withoutExtension : withoutExtension;
}

/**
 * The names a runtime's binary may have.
 *
 * They are deliberately few. A check that accepts too many names is a
 * check that cannot catch the mistake it exists for.
 */
const RUNTIME_BINARY_NAMES: Readonly<Record<RuntimeId, readonly string[]>> =
  Object.freeze({
    // Debian and Ubuntu ship the interpreter as `nodejs`.
    node: Object.freeze(["node", "nodejs"]),
    bun: Object.freeze(["bun"]),
  });

/**
 * Whether a binary path names the runtime it is supposed to name.
 *
 * This is a **cross-check**, not the primary identification: the runtime
 * under test is named by the gate, which knows it. The cross-check exists
 * to catch the case where the two disagree — a gate that measured "Bun"
 * by running Node would report Node's behaviour as Bun's, and nothing
 * else would notice.
 */
export function binaryMatchesRuntime(
  binary: string,
  runtime: RuntimeId,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const name = runtimeBinaryName(binary, platform);
  return RUNTIME_BINARY_NAMES[runtime].includes(name);
}

/**
 * Whether the output says the program could not find a file.
 *
 * The two runtimes word that differently, so the check is on the shape of
 * the sentence rather than on the exact text: "not found", "no such file",
 * "module not found" and "cannot find" all mean the same thing here.
 */
export function mentionsMissingFile(output: string): boolean {
  const text = output.toLowerCase();
  return (
    text.includes("not found") ||
    text.includes("no such file") ||
    text.includes("cannot find") ||
    text.includes("module not found")
  );
}

/**
 * Whether the output says the runtime refused an option.
 *
 * Node says "bad option"; Bun does not refuse options at all, which is
 * exactly the difference several probes measure.
 */
export function mentionsBadOption(output: string): boolean {
  return output.toLowerCase().includes("bad option");
}

/**
 * A program that prints one line and exits.
 *
 * The probes use it to ask a runtime a question about a **value** rather
 * than about a flag: the program's output is the observation.
 */
export function valueProgram(
  directory: string,
  name: string,
  source: string,
): string {
  const file = join(directory, name);
  writeFileSync(file, source, "utf8");
  return file;
}

/**
 * The outcome of a run, in words.
 *
 * The gate's messages are read by people, and "the program was still
 * running after 20000ms" says far more than "exit code null".
 */
export function describeOutcome(run: ProbeRun): string {
  if (run.outcome === "exited") {
    return run.code === null
      ? "the program was stopped by a signal"
      : `the program exited with code ${run.code}`;
  }
  if (run.outcome === "timeout") {
    return run.failure ?? "the program did not finish in time";
  }
  return run.failure ?? "the program could not be started";
}

/**
 * Demand a run that finished on its own.
 *
 * A probe that needs the program to have run says so here. The demand
 * raises rather than returning a value, because a probe that measured
 * nothing must not go on to report "nothing happened" as if it had.
 */
export function requireCompletedRun(run: ProbeRun, what: string): ProbeRun {
  if (run.outcome === "exited") return run;
  throw new ProbeExecutionError(
    `${what} could not be measured: ${describeOutcome(run)}.`,
  );
}

/**
 * Wait until a condition holds, or until the wait is over.
 *
 * The probes that watch for a restart cannot know how long a runtime
 * takes to notice a change, so they wait for the thing they expect and
 * report what they saw — including "it never happened".
 */
export async function waitFor(
  condition: () => boolean,
  timeoutMs: number,
  stepMs = 50,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return condition();
}

/**
 * The extensions a file may be run under on Windows.
 *
 * Windows has no executable bit at all. `access(path, X_OK)` is an
 * existence check there, so asking the operating system would answer
 * "yes" for every file that exists — including a text file that cannot
 * be run by anything. What makes a file runnable on Windows is its
 * **extension**, and that is what is checked there.
 */
const WINDOWS_EXECUTABLE_EXTENSIONS: readonly string[] = Object.freeze([
  ".exe",
  ".cmd",
  ".bat",
  ".com",
  ".ps1",
]);

/**
 * Whether a file may be run as a program.
 *
 * The answer is the platform's, because the platforms disagree about
 * what "may be run" means: on POSIX it is the executable bit, and on
 * Windows it is the extension. A check that only understood one of them
 * would either pass files that cannot be run or reject files that can.
 *
 * The platform is a parameter so that the rule can be **tested** for
 * both: a test that ran only on the platform it was written on would
 * never notice that the other platform answers differently.
 */
export function isExecutableFile(
  path: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32") {
    const extension = extname(path).toLowerCase();
    if (!WINDOWS_EXECUTABLE_EXTENSIONS.includes(extension)) return false;
    try {
      accessSync(path, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
