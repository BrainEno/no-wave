/**
 * The grammar of the workspace launcher (`scripts/run.ts`).
 *
 * The launcher exists because the two runtimes disagree about env files:
 *
 * - Bun accepts `--env-file-if-exists` and ignores it *silently*, so every Bun
 *   run of the API started without its local configuration (audit F.2.4).
 * - Node's plain `--env-file` refuses a file that is not there and exits 9,
 *   while Bun's tolerates it.
 * - Node also *validates* `--env-file` wherever it appears in the command
 *   line, including after the script path, so the launcher itself could not
 *   use that spelling: a missing file would kill the launcher before it could
 *   decide to skip it.
 *
 * Deciding which env files exist is therefore a job for code, not for a
 * command-line flag (ADR 0060). The launcher's own option is `--nw-env-file`,
 * a name no runtime claims, so the launcher sees the whole request before it
 * decides anything.
 *
 * The grammar is kept here, apart from the process handling, so that the
 * tools which read the package scripts — the destructive local suite and the
 * test inventory — parse exactly what the launcher parses.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export type RunPlan = {
  /** Env files to load, in order; the later file wins over the earlier one. */
  readonly envFiles: readonly string[];
  /** Flags for the runtime itself, such as `--watch`. */
  readonly runtimeFlags: readonly string[];
  /** The script to run and the arguments it receives. */
  readonly command: readonly string[];
};

/** The paths the launcher is invoked by, relative to the repository root. */
export const LAUNCHER_PATHS = [
  "scripts/run.ts",
  "../../scripts/run.ts",
] as const;

/** The launcher's own env-file option; no runtime interprets this name. */
export const ENV_FILE_OPTION = "--nw-env-file";

/** Whether a token names the launcher rather than a script. */
export function isLauncherPath(token: string): boolean {
  return (LAUNCHER_PATHS as readonly string[]).includes(token);
}

/**
 * Parse the launcher's own arguments.
 *
 * Pure, so the grammar can be unit tested without starting a process. Every
 * leading option belongs to the launcher: `--nw-env-file` names an env file
 * (in either the `--nw-env-file path` or the `--nw-env-file=path` spelling),
 * any other leading flag belongs to the runtime. The first token that is not
 * an option starts the command, and everything after it belongs to the
 * command.
 */
export function parseRunArguments(argv: readonly string[]): RunPlan {
  const envFiles: string[] = [];
  const runtimeFlags: string[] = [];
  let index = 0;
  while (index < argv.length) {
    const token = argv[index]!;
    if (token === ENV_FILE_OPTION) {
      const value = argv[index + 1];
      if (value === undefined)
        throw new Error(`${ENV_FILE_OPTION} needs a value.`);
      envFiles.push(value);
      index += 2;
      continue;
    }
    if (token.startsWith(`${ENV_FILE_OPTION}=`)) {
      envFiles.push(token.slice(ENV_FILE_OPTION.length + 1));
      index += 1;
      continue;
    }
    if (token.startsWith("--")) {
      runtimeFlags.push(token);
      index += 1;
      continue;
    }
    break;
  }
  const command = argv.slice(index);
  if (command.length === 0) throw new Error("No script to run.");
  return { envFiles, runtimeFlags, command };
}

/**
 * The candidate env files that are really there.
 *
 * A missing file is the normal case in CI and in container builds, so it is
 * skipped rather than reported. Paths are resolved against the working
 * directory, which is the directory the script itself starts in.
 */
export function existingEnvFiles(
  candidates: readonly string[],
  cwd: string = process.cwd(),
): string[] {
  return candidates
    .map((candidate) => resolve(cwd, candidate))
    .filter((candidate) => existsSync(candidate));
}

/** The command line the runtime is started with. */
export function runCommand(
  plan: RunPlan,
  envFiles: readonly string[],
): string[] {
  return [
    ...envFiles.map((file) => `--env-file=${file}`),
    ...plan.runtimeFlags,
    ...plan.command,
  ];
}
