/**
 * Run a workspace script with the env files that exist.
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
 * The grammar lives in `scripts/lib/run-launcher.ts`, so the tools that read
 * the package scripts parse exactly what the launcher parses.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  existingEnvFiles,
  parseRunArguments,
  runCommand,
  type RunPlan,
} from "./lib/run-launcher.ts";

export {
  existingEnvFiles,
  parseRunArguments,
  runCommand,
  type RunPlan,
} from "./lib/run-launcher.ts";

/**
 * Start the script and wait for it.
 *
 * The exit code and the signals are the script's own: a caller that runs the
 * launcher must not see a different answer than the script gave.
 */
export async function runPlan(
  plan: RunPlan,
  cwd: string = process.cwd(),
): Promise<number> {
  const envFiles = existingEnvFiles(plan.envFiles, cwd);
  const child = spawn(process.execPath, runCommand(plan, envFiles), {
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

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = await runPlan(parseRunArguments(process.argv.slice(2)));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Unable to run the script.",
    );
    process.exitCode = 1;
  }
}
