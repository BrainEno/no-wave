/**
 * Run a workspace script with the env files that exist, under the runtime the
 * user asked for.
 *
 * Why this exists: the API used to start with
 * `node --env-file-if-exists=../../.env --env-file-if-exists=../../.env.local`.
 * Bun accepts `--env-file-if-exists` and ignores it *silently* — the flag
 * loads nothing and raises nothing — so every Bun run of the API started
 * without its local configuration (audit F.2.4, ADR 0060).
 *
 * The replacement keeps the semantics the Node scripts already had:
 *
 * - a file that is not there is not an error (Node's `--env-file` refuses a
 *   missing file, Bun's tolerates it, so the check has to happen here);
 * - the shell environment wins over the files;
 * - the later file wins over the earlier one.
 *
 * Both runtimes agree on those rules for plain `--env-file`, so the launcher
 * only has to decide *which* files exist and then hand them to the runtime.
 * The script is started with `process.execPath`, which is the runtime that
 * started the launcher: `node scripts/run.ts …` runs Node, `bun scripts/run.ts
 * …` runs Bun.
 *
 * The launcher's own option is `--nw-env-file`, not `--env-file`: Node
 * validates `--env-file` wherever it appears in the command line, including
 * after the script path, so a launcher that used that spelling would die on a
 * missing file before it could skip it.
 *
 * **The runtime is selectable.** The launcher used to have exactly one
 * answer for "which runtime runs the script": the one that started it. That
 * is now the default (`auto`) rather than the only option: `--nw-runtime
 * node|bun` names the runtime on the command line and `NW_RUNTIME` names it in
 * the environment, which is how a deployment states it. The binary is
 * resolved by `scripts/lib/runtime-target.ts`, which knows the explicit
 * override, the current process and `PATH` — in that order — and fails loudly
 * when the requested runtime is not installed.
 *
 * The grammar lives in `scripts/lib/run-launcher.ts`, so the tools that read
 * the package scripts parse exactly what the launcher parses.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  existingEnvFiles,
  parseRunArguments,
  resolveRunRuntime,
  runCommand,
  type RunPlan,
} from "./lib/run-launcher.ts";
import {
  describeRuntime,
  resolveRuntime,
  runtimeCommandLine,
  type RuntimeResolution,
} from "./lib/runtime-target.ts";

export {
  existingEnvFiles,
  parseRunArguments,
  resolveRunRuntime,
  runCommand,
  type RunPlan,
} from "./lib/run-launcher.ts";

export {
  describeRuntime,
  parseRuntimeRequest,
  resolveRuntime,
  runtimeCommandLine,
  type RuntimeId,
  type RuntimeRequest,
  type RuntimeResolution,
} from "./lib/runtime-target.ts";

/**
 * Start the script and wait for it.
 *
 * The exit code and the signals are the script's own: a caller that runs the
 * launcher must not see a different answer than the script gave.
 *
 * The runtime is resolved *before* the child starts, so a missing runtime is
 * a message from the launcher rather than a failed spawn of a script that
 * would have failed for a different reason.
 */
export async function runPlan(
  plan: RunPlan,
  cwd: string = process.cwd(),
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  const envFiles = existingEnvFiles(plan.envFiles, cwd);
  const resolution: RuntimeResolution = resolveRuntime({
    request: resolveRunRuntime(plan, environment),
    environment,
  });
  const [executable, ...arguments_] = runtimeCommandLine({
    resolution,
    command: runCommand(plan, envFiles),
  });
  const child = spawn(executable!, arguments_, {
    cwd,
    stdio: "inherit",
    windowsHide: true,
  });
  const forward = (signal: NodeJS.Signals): void => {
    if (!child.killed) child.kill(signal);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => forward(signal));
  }
  return await new Promise<number>((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      resolvePromise(code ?? (signal === "SIGINT" ? 130 : 143));
    });
  });
}

/**
 * Run a plan and report a runtime that cannot be found.
 *
 * The launcher is used by package scripts, so its failure has to be a
 * sentence a developer can act on: which runtime was asked for, and how to
 * make it available.
 */
export async function runPlanOrReport(
  plan: RunPlan,
  cwd: string = process.cwd(),
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  try {
    return await runPlan(plan, cwd, environment);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    process.stderr.write(`error   ${message}\n`);
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = await runPlanOrReport(
      parseRunArguments(process.argv.slice(2)),
    );
  } catch (cause) {
    process.stderr.write(
      `error   ${cause instanceof Error ? cause.message : "Unable to run the script."}\n`,
    );
    process.exitCode = 1;
  }
}
