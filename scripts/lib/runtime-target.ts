/**
 * Which runtime executes a command: Node.js or Bun.
 *
 * The repository has two runtimes that execute the same TypeScript sources.
 * Which one runs is a **deployment decision**, so it belongs to configuration
 * the user states, not to a constant buried in a script. This module is the
 * single place that answers three questions:
 *
 *   1. *Which runtime is this process running under?* (`currentRuntimeId`)
 *   2. *Which runtime did the user ask for?* (`parseRuntimeRequest`)
 *   3. *Which binary shall run it, and where did that binary come from?*
 *      (`resolveRuntime`)
 *
 * The third question is the one that used to be answered implicitly. Before
 * this module the launcher started the target script with `process.execPath`,
 * so "the runtime that ran the launcher" decided the runtime of everything it
 * started. That is a reasonable default and a poor configuration surface:
 * a deployment that ships one image cannot choose its runtime, and a developer
 * cannot try the other runtime without reaching for a different command line.
 *
 * **Resolution order** (first match wins), for an explicit request:
 *
 *   1. `NW_NODE_BINARY` / `NW_BUN_BINARY` — an explicit path, used verbatim.
 *      It must exist, or the request fails loudly.
 *   2. The current process, when it already *is* the requested runtime. The
 *      binary the user just typed is the one they mean; swapping it for a
 *      different copy of the same runtime from `PATH` would be a surprise.
 *   3. `PATH` — the first directory that holds an executable of that name.
 *   4. Failure, with the remedy in the message.
 *
 * For the `auto` request the current process is always the answer, and no
 * lookup happens at all: `auto` must never fail because of a missing binary.
 *
 * Nothing here starts a process. The module answers questions; the callers
 * (`scripts/run.ts`, `scripts/dev.ts`) do the starting.
 */
import { accessSync, constants, existsSync } from "node:fs";
import { delimiter, extname, join } from "node:path";

/** The runtimes this repository knows how to start. */
export type RuntimeId = "node" | "bun";

/**
 * What the user asked for.
 *
 * `auto` means "whatever runs this process" — the historical behaviour, kept
 * as the default so that every existing command keeps its meaning.
 */
export type RuntimeRequest = RuntimeId | "auto";

/** Where the resolved binary came from. */
export type RuntimeSource =
  /** An explicit `NW_NODE_BINARY` / `NW_BUN_BINARY` path. */
  | "explicit"
  /** The process that asked, when it already was the requested runtime. */
  | "current"
  /** The first match on `PATH`. */
  | "path";

/** The runtime ids, in a stable order for messages. */
export const RUNTIME_IDS: readonly RuntimeId[] = ["node", "bun"];

/** The launcher's own runtime option. No runtime claims this spelling. */
export const RUNTIME_OPTION = "--nw-runtime";

/** The environment variable that names the runtime when no option is given. */
export const RUNTIME_VARIABLE = "NW_RUNTIME";

/** The environment variable that points at each runtime's binary. */
export const RUNTIME_BINARY_VARIABLES: Readonly<Record<RuntimeId, string>> =
  Object.freeze({
    node: "NW_NODE_BINARY",
    bun: "NW_BUN_BINARY",
  });

/**
 * The runtime this process is running under.
 *
 * Bun sets `process.versions.bun`; Node does not define the property at all.
 * The check is therefore "is `versions.bun` a string", not a truthiness test:
 * an empty string is not a version.
 */
export function currentRuntimeId(
  versions: Readonly<Record<string, string | undefined>> = process.versions,
): RuntimeId {
  return typeof versions.bun === "string" && versions.bun.length > 0
    ? "bun"
    : "node";
}

/**
 * Read a runtime request from a string.
 *
 * An unset value is `auto`. Anything else must name a runtime this repository
 * knows, because a typo that silently fell back to the current runtime would
 * run the wrong one without saying so.
 */
export function parseRuntimeRequest(
  value: string | undefined | null,
): RuntimeRequest {
  if (value === undefined || value === null || value.trim() === "")
    return "auto";
  const normalized = value.trim().toLowerCase();
  if (normalized === "auto") return "auto";
  if ((RUNTIME_IDS as readonly string[]).includes(normalized)) {
    return normalized as RuntimeId;
  }
  throw new Error(`Unknown runtime "${value}". Use auto, node or bun.`);
}

/** The runtime's display name, for messages that a user reads. */
export function runtimeDisplayName(id: RuntimeId): string {
  return id === "bun" ? "Bun" : "Node.js";
}

/** The runtime settings this repository reads out of the environment. */
export type RuntimeEnvironment = {
  /** The raw value of the runtime setting, before it is validated. */
  readonly request?: string | undefined;
  /** An explicit path to the Node.js binary. */
  readonly nodeBinary?: string | undefined;
  /** An explicit path to the Bun binary. */
  readonly bunBinary?: string | undefined;
};

/**
 * Read the runtime settings out of the environment.
 *
 * The names are written out **literally** on purpose. The configuration scan
 * reads this file to learn which settings exist, and a computed lookup
 * (`environment[name]`) would be invisible to it — a setting nobody can find
 * in the inventory is a setting nobody can find in the documentation either.
 *
 * The values are read raw here and validated where they are used, so that
 * reading the environment never throws on its own: a typo in `NW_RUNTIME`
 * must not quietly mean "the runtime that happens to be here", but it must
 * also not break a caller that never asked for a runtime.
 */
export function readRuntimeEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): RuntimeEnvironment {
  return {
    request: env["NW_RUNTIME"],
    nodeBinary: env["NW_NODE_BINARY"],
    bunBinary: env["NW_BUN_BINARY"],
  };
}

/**
 * The names this module reads, spelled out.
 *
 * The literals in `readRuntimeEnvironment` and these constants must agree;
 * `scripts/lib/runtime-target.test.ts` checks that they do, because the
 * configuration scan reads the literals and the documentation reads the
 * constants.
 */
export const RUNTIME_SETTING_NAMES = Object.freeze({
  request: "NW_RUNTIME",
  node: "NW_NODE_BINARY",
  bun: "NW_BUN_BINARY",
});

/** The binary name a runtime is looked up under. */
export function runtimeBinaryName(id: RuntimeId): string {
  return id;
}

/**
 * The candidate file names for a runtime on this platform.
 *
 * Windows installs `bun.exe` and `node.exe`; a `bun.cmd` shim also exists in
 * some package managers. The plain name is always tried last so that a
 * Unix-like executable is preferred when both exist.
 */
export function runtimeBinaryCandidates(
  id: RuntimeId,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const name = runtimeBinaryName(id);
  if (platform !== "win32") return [name];
  return [`${name}.exe`, `${name}.cmd`, name];
}

/**
 * The extensions Windows treats as runnable.
 *
 * Windows has no executable bit: what makes a file a program is what it
 * is **named**. These are the names the operating system will run.
 */
const WINDOWS_EXECUTABLE_EXTENSIONS: readonly string[] = Object.freeze([
  ".exe",
  ".cmd",
  ".bat",
  ".com",
  ".ps1",
]);

/**
 * Whether a path names a file this process may execute.
 *
 * The answer is the platform's, because the platforms disagree about
 * what "may be run" means: on POSIX it is the executable bit, and on
 * Windows it is the extension. A check that only understood one of them
 * would either accept files that cannot be run or reject files that can
 * — and the same repository must not answer this question two ways.
 *
 * The platform is a parameter so that the rule can be **tested** for
 * both: a test that ran only on the platform it was written on would
 * never notice that the other platform answers differently.
 */
export function isExecutableFile(
  path: string,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
  accessible: (path: string) => boolean = (candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
): boolean {
  if (platform === "win32") {
    const extension = extname(path).toLowerCase();
    if (!WINDOWS_EXECUTABLE_EXTENSIONS.includes(extension)) return false;
    return exists(path);
  }
  if (!exists(path)) return false;
  return accessible(path);
}

/** The resolved runtime: what runs, and why. */
export type RuntimeResolution = {
  /** The runtime that shall run the command. */
  readonly id: RuntimeId;
  /** The binary that starts it. */
  readonly binary: string;
  /** Where that binary came from. */
  readonly source: RuntimeSource;
  /** What was asked for, before resolution. */
  readonly requested: RuntimeRequest;
};

/** The inputs of a resolution. Every one of them is injectable for tests. */
export type RuntimeResolutionInput = {
  /** What the user asked for. */
  readonly request?: RuntimeRequest;
  /** The environment the request came from. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** The binary of the current process. */
  readonly execPath?: string;
  /** The `PATH` to search. */
  readonly searchPath?: string;
  /** The runtime the current process is. */
  readonly currentRuntime?: RuntimeId;
  /** The platform whose executable names apply. */
  readonly platform?: NodeJS.Platform;
  /** Whether a path names an executable file. */
  readonly isExecutable?: (path: string) => boolean;
};

/**
 * Resolve the runtime and the binary that starts it.
 *
 * Throws when an explicitly requested runtime cannot be found: a deployment
 * that asks for Bun and silently gets Node is worse than a deployment that
 * refuses to start.
 */
export function resolveRuntime({
  request = "auto",
  environment = process.env,
  execPath = process.execPath,
  searchPath = environment["PATH"] ?? "",
  currentRuntime = currentRuntimeId(),
  platform = process.platform,
  isExecutable = (candidate: string) => isExecutableFile(candidate, platform),
}: RuntimeResolutionInput = {}): RuntimeResolution {
  if (request === "auto") {
    return {
      id: currentRuntime,
      binary: execPath,
      source: "current",
      requested: request,
    };
  }

  const settings = readRuntimeEnvironment(environment);
  const variable = RUNTIME_BINARY_VARIABLES[request];
  const explicit =
    request === "node" ? settings.nodeBinary : settings.bunBinary;
  if (explicit) {
    if (!isExecutable(explicit)) {
      throw new Error(
        `${variable} points at ${explicit}, which is not an executable file. It must name the ${runtimeDisplayName(request)} binary.`,
      );
    }
    return {
      id: request,
      binary: explicit,
      source: "explicit",
      requested: request,
    };
  }

  // The process that asks is already the runtime it asks for: its own binary
  // is the one the user typed, and no lookup can improve on it.
  if (currentRuntime === request) {
    return {
      id: request,
      binary: execPath,
      source: "current",
      requested: request,
    };
  }

  for (const directory of searchPath.split(delimiter)) {
    if (!directory) continue;
    for (const candidate of runtimeBinaryCandidates(request, platform)) {
      const path = join(directory, candidate);
      if (isExecutable(path)) {
        return {
          id: request,
          binary: path,
          source: "path",
          requested: request,
        };
      }
    }
  }

  throw new Error(
    `${runtimeDisplayName(request)} is not available. Put ${runtimeBinaryName(request)} on PATH, or point ${variable} at the binary.`,
  );
}

/**
 * The request the user stated, from the command line first and the
 * environment second.
 *
 * The command line wins: an option that names the runtime is more specific
 * than an environment variable that a deployment may set for every process.
 */
export function runtimeRequestFrom({
  optionValue,
  environment = process.env,
}: {
  readonly optionValue?: string | undefined;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}): RuntimeRequest {
  if (optionValue !== undefined) return parseRuntimeRequest(optionValue);
  return parseRuntimeRequest(readRuntimeEnvironment(environment).request);
}

/**
 * A one-line description of a resolution, for a banner or a log line.
 *
 * The source is part of the line because "Bun" and "Bun, from /usr/bin/bun"
 * are different claims: the second says which copy will actually run.
 */
export function describeRuntime(resolution: RuntimeResolution): string {
  const name = runtimeDisplayName(resolution.id);
  if (resolution.source === "current") return `${name} (this process)`;
  return `${name} (${resolution.binary})`;
}

/**
 * The command line that starts `command` with the resolved runtime.
 *
 * `command` is the runtime's own argument list — the env files, then the
 * runtime's flags, then the script and its arguments — so the binary is the
 * only thing this function adds.
 */
export function runtimeCommandLine({
  resolution,
  command,
}: {
  readonly resolution: RuntimeResolution;
  readonly command: readonly string[];
}): string[] {
  return [resolution.binary, ...command];
}
