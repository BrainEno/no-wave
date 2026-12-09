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
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RuntimeId } from "./runtime-target.ts";

/**
 * What running a program under a runtime produced.
 *
 * The three fields are the whole of what a probe may look at. Anything else
 * a probe wants to know has to be put into the program's **output**, so
 * that the answer is a value rather than a rendering of one.
 */
export type ProbeRun = {
  /** The exit code, or null when the process was killed by a signal. */
  readonly code: number | null;
  /** Everything the program wrote to stdout. */
  readonly stdout: string;
  /** Everything the program wrote to stderr. */
  readonly stderr: string;
};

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
  /** The measured values, as a flat map of names to scalars. */
  readonly values: Readonly<Record<string, string | number | boolean | null>>;
};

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
  readonly measure: (input: {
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
  }) => Promise<Readonly<Record<string, string | number | boolean | null>>>;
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
 * Spawn a program and collect what it produced.
 *
 * The timeout is the important part: a runtime that hangs on one of the
 * flags would otherwise hang the gate.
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
      env: { PATH: process.env["PATH"] ?? "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (failure: Error) => {
      stderr += failure.message;
      finish(null);
    });
    child.once("close", (code) => finish(code));
  });
};

/**
 * A fresh directory for a probe's files.
 *
 * The probes write an environment file, a script and a small program; each
 * run gets its own directory so that two probes — or two runtimes — cannot
 * see each other's files.
 */
export function probeDirectory(): string {
  return mkdtempSync(join(tmpdir(), "no-wave-capability-"));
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
 * A running program that keeps going until it is stopped.
 *
 * A watcher is exactly this: it starts, waits for a change, and runs
 * again. A probe that only ever sees the end of a process cannot tell
 * "restarted" from "never started", so the framework carries a second
 * kind of runner for the programs that do not end on their own.
 */
export type ProbeSession = {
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
 */
export const spawnProbeSession: ProbeSessionRunner = async ({
  binary,
  args,
  cwd,
  env,
}) => {
  const child = spawn(binary, [...args], {
    cwd,
    env: { PATH: process.env["PATH"] ?? "", ...(env ?? {}) },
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
  const stopped = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  return {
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
