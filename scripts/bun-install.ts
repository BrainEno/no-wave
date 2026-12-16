/**
 * `pnpm bun:lock` and `pnpm bun:check` — the Bun side of the package manager.
 *
 * This repository keeps **pnpm** as its package manager and, next to it, a
 * **Bun** version of the same install: `bun.lock` is committed beside
 * `pnpm-lock.yaml`, and `package.json` carries the fields Bun needs (Bun
 * projects `pnpm-workspace.yaml` into them). Neither manager replaces the
 * other, and neither lockfile is derived from the other by this repository —
 * Bun reads the same workspace file pnpm reads, so both describe the same
 * manifests.
 *
 * Two commands:
 *
 *   bun:lock    Resolve the manifests with Bun and write `bun.lock` (and the
 *                mirror in `package.json`, if it is missing).
 *   bun:check   Ask Bun what it would produce and compare it with what is
 *                committed. It never leaves the working tree modified.
 *
 * The check is the gate. A `bun.lock` that no longer matches the manifests
 * is a lockfile that installs something other than what the repository
 * recorded — and the failure would show up as a strange dependency version
 * much later than it was caused.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BUN_INSTALL_COMMANDS,
  bunCommandArguments,
  bunInstallArguments,
  bunLockfilePath,
  missingMirrorFields,
  packageManagerAdvice,
  pnpmLockfilePath,
} from "./lib/bun-install.ts";
import { repositoryRoot } from "./lib/local-dev-config.ts";
import { resolveRuntime, runtimeDisplayName } from "./lib/runtime-target.ts";

const root = repositoryRoot;

/** The Bun binary, or the sentence that says why there is none. */
function bunBinary(): string {
  try {
    return resolveRuntime({ request: "bun" }).binary;
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : "Bun is not available."} The Bun lockfile is committed, but regenerating or checking it needs Bun 1.4.5 (npm install --global bun@1.4.5). pnpm remains the package manager this repository installs with.`,
    );
  }
}

function runBun(args: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(bunBinary(), args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once("error", reject);
    child.once("exit", (code) => resolveExit({ code: code ?? 1, output }));
  });
}

/** The bytes of a file, or null when it does not exist. */
function read(file: string): string | null {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

async function lock(): Promise<number> {
  const result = await runBun(bunInstallArguments("lock"));
  if (result.code !== 0) {
    process.stderr.write(result.output);
    return result.code;
  }
  const lockfile = bunLockfilePath(root);
  if (!existsSync(lockfile)) {
    process.stderr.write(
      `Bun reported success but wrote no ${relative(root, lockfile)}.\n`,
    );
    return 1;
  }
  process.stdout.write(
    [
      `Wrote ${relative(root, lockfile)} with ${runtimeDisplayName("bun")}.`,
      "pnpm keeps pnpm-lock.yaml; the two lockfiles describe the same manifests.",
      packageManagerAdvice(root),
      "",
    ].join("\n"),
  );
  return 0;
}

async function check(): Promise<number> {
  const manifestPath = resolve(root, "package.json");
  const before = {
    manifest: read(manifestPath),
    lockfile: read(bunLockfilePath(root)),
    pnpmLockfile: read(pnpmLockfilePath(root)),
  };

  const result = await runBun(bunInstallArguments("check"));
  if (result.code !== 0) {
    process.stderr.write(result.output);
    return result.code;
  }

  const after = {
    manifest: read(manifestPath),
    lockfile: read(bunLockfilePath(root)),
    pnpmLockfile: read(pnpmLockfilePath(root)),
  };

  const problems: string[] = [];
  if (before.manifest !== after.manifest) {
    problems.push(
      "package.json does not carry Bun's projection of pnpm-workspace.yaml.",
    );
  }
  if (before.lockfile === null) {
    problems.push("bun.lock is missing.");
  } else if (before.lockfile !== after.lockfile) {
    problems.push("bun.lock does not match the manifests.");
  }
  if (before.pnpmLockfile !== after.pnpmLockfile) {
    problems.push(
      "pnpm-lock.yaml changed while Bun resolved the manifests; the two managers must describe the same tree.",
    );
  }

  // The check must not leave the tree modified: the committed files are what
  // the repository ships, so they are put back before the failure is
  // reported.
  if (before.manifest !== null && before.manifest !== after.manifest)
    writeFileSync(manifestPath, before.manifest, "utf8");
  if (before.lockfile !== null && before.lockfile !== after.lockfile)
    writeFileSync(bunLockfilePath(root), before.lockfile, "utf8");

  if (problems.length > 0) {
    process.stderr.write(
      [
        "The Bun lockfile is not in sync with the manifests:",
        ...problems.map((problem) => `  - ${problem}`),
        "",
        "Run `pnpm bun:lock` to regenerate it, and commit the result.",
        packageManagerAdvice(root),
        "",
      ].join("\n"),
    );
    return 1;
  }

  const manifest = JSON.parse(after.manifest ?? "{}") as Record<
    string,
    unknown
  >;
  const missing = missingMirrorFields(manifest);
  if (missing.length > 0) {
    process.stderr.write(
      [
        `package.json is missing the fields Bun projects from ${"pnpm-workspace.yaml"}: ${missing.join(", ")}.`,
        "Run `pnpm bun:lock` once to write them, and commit the result.",
        "",
      ].join("\n"),
    );
    return 1;
  }

  process.stdout.write(
    [
      "bun.lock matches the manifests, and pnpm-lock.yaml is unchanged by them.",
      packageManagerAdvice(root),
      "",
    ].join("\n"),
  );
  return 0;
}

async function install(): Promise<number> {
  const result = await runBun(bunCommandArguments("install"));
  if (result.code !== 0) {
    process.stderr.write(result.output);
    return result.code;
  }
  process.stdout.write(
    [
      `Installed the tree with ${runtimeDisplayName("bun")} from bun.lock.`,
      "Run `pnpm patches:check` to confirm the repository's four patches are in it.",
      packageManagerAdvice(root),
      "",
    ].join("\n"),
  );
  return 0;
}

async function main(): Promise<void> {
  const [command] = process.argv.slice(2);
  try {
    if (command === "install") {
      process.exitCode = await install();
      return;
    }
    if (command === "lock") {
      process.exitCode = await lock();
      return;
    }
    if (command === "check") {
      process.exitCode = await check();
      return;
    }
    process.stderr.write(
      `Usage: node scripts/bun-install.ts <${BUN_INSTALL_COMMANDS.join("|")}>\n`,
    );
    process.exitCode = 2;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  await main();
}
