/**
 * The Bun side of the package manager.
 *
 * This repository keeps **pnpm** as its package manager: `pnpm-lock.yaml` is
 * the lockfile the repository is built and released with, and CI installs
 * with `pnpm install --frozen-lockfile`. The requirement is that the
 * repository must also be installable with **Bun**, without giving up
 * pnpm — so the two are kept side by side rather than one replacing the
 * other.
 *
 * Since Bun 1.4.5 this is possible without a second source of truth:
 *
 * - Bun reads `pnpm-workspace.yaml` itself. It takes the workspace globs,
 *   the `overrides`, the `patchedDependencies` and the `onlyBuiltDependencies`
 *   from it, and writes the result into `package.json` as the fields Bun
 *   understands (`workspaces`, `overrides`, `patchedDependencies`,
 *   `packageExtensions`, `trustedDependencies`).
 * - Bun applies the patches. `bun install` writes the patched file into its
 *   store, so a tree installed with Bun carries the same four patches a
 *   tree installed with pnpm carries.
 * - Bun keeps its own lockfile, `bun.lock`, next to `pnpm-lock.yaml`.
 *
 * So the mirror in `package.json` is **Bun's projection** of
 * `pnpm-workspace.yaml`, and `bun.lock` is Bun's projection of the same
 * manifests. Both are committed, and both are checked: this module answers
 * *what Bun would do*, and `scripts/bun-install.ts` runs it.
 *
 * The two managers never fight over the lockfile. pnpm reads
 * `pnpm-workspace.yaml` and ignores the mirror in `package.json`; Bun reads
 * `pnpm-workspace.yaml` and rewrites the mirror in `package.json` from it.
 * pnpm's lockfile is unchanged by either, which is checked by the same
 * command that checks Bun's side.
 */
import { statSync } from "node:fs";
import { join, resolve } from "node:path";

import { repositoryRoot } from "./local-dev-config.ts";

/** The lockfile Bun writes, next to pnpm's. */
export const bunLockfileName = "bun.lock";

/** The lockfile pnpm writes. */
export const pnpmLockfileName = "pnpm-lock.yaml";

/** The workspace file both installers read. */
export const workspaceFileName = "pnpm-workspace.yaml";

/** Where Bun's lockfile lives. */
export function bunLockfilePath(root: string = repositoryRoot): string {
  return join(root, bunLockfileName);
}

/** Where pnpm's lockfile lives. */
export function pnpmLockfilePath(root: string = repositoryRoot): string {
  return join(root, pnpmLockfileName);
}

/**
 * The fields Bun projects `pnpm-workspace.yaml` into `package.json`.
 *
 * They are the mirror: a checkout that has them does not need Bun to
 * *migrate* the manifest before it can install, and an install does not
 * rewrite `package.json` behind the developer's back.
 *
 * The names are Bun's, not pnpm's: `onlyBuiltDependencies` becomes
 * `trustedDependencies`, because that is what Bun calls the same decision.
 */
export const BUN_MIRROR_FIELDS = [
  "workspaces",
  "overrides",
  "patchedDependencies",
  "packageExtensions",
  "trustedDependencies",
] as const;

export type BunMirrorField = (typeof BUN_MIRROR_FIELDS)[number];

/**
 * The mirror a manifest carries, or the fields it is missing.
 *
 * The answer is about the **fields**, not their values: whether the mirror
 * is in sync with the workspace file is Bun's question to answer (it is the
 * thing that rewrites `package.json`), and the check asks Bun.
 */
export function missingMirrorFields(
  manifest: Readonly<Record<string, unknown>>,
): BunMirrorField[] {
  return BUN_MIRROR_FIELDS.filter((field) => manifest[field] === undefined);
}

/**
 * The arguments `bun install` is called with.
 *
 * Two modes, because the two jobs are different:
 *
 * - `lock` resolves the manifests and writes `bun.lock` (and the mirror).
 * - `check` resolves them the same way, so the check can ask what Bun would
 *   produce and compare it with what is committed.
 *
 * The check deliberately does **not** pass `--frozen-lockfile`. That flag
 * tells Bun to refuse to change the lockfile, which is exactly what a
 * *check* must not do: a stale lockfile is the failure the check exists to
 * find, and a run that refuses to re-resolve cannot find it. The committed
 * files are restored afterwards, so the check leaves the tree as it found it.
 *
 * `--ignore-scripts` is deliberate: the repository's lifecycle scripts run
 * the repository's own tools, and a package manager that runs them while it
 * is *installing* would run them against a half-installed tree. The scripts
 * that matter (`esbuild`'s binary download) are trusted dependencies, and
 * Bun runs those on a real install.
 */
export function bunInstallArguments(mode: "lock" | "check"): string[] {
  return ["install", "--lockfile-only", "--ignore-scripts"];
}

/**
 * The install command for a real (not lockfile-only) install.
 *
 * `--frozen-lockfile` is the point: the tree must come from the committed
 * `bun.lock`, so an install cannot quietly resolve a different version than
 * the one the repository recorded.
 */
export function bunFrozenInstallArguments(): string[] {
  return ["install", "--frozen-lockfile"];
}

/**
 * The commands `pnpm bun-install` runs.
 *
 * Three, because three different questions are asked:
 *
 * - `install` — install the tree from the committed `bun.lock`.
 * - `lock` — resolve the manifests and write `bun.lock`.
 * - `check` — resolve the manifests and compare the result with what is
 *   committed, without leaving the tree modified.
 */
export const BUN_INSTALL_COMMANDS = ["install", "lock", "check"] as const;

export type BunInstallCommand = (typeof BUN_INSTALL_COMMANDS)[number];

/**
 * The arguments for one command.
 *
 * The install is the only one that writes `node_modules`, and it is the only
 * one that runs lifecycle scripts: the repository's own `postinstall` hooks
 * are the repository's business, and `esbuild`'s binary download is a
 * trusted dependency, so Bun runs it.
 */
export function bunCommandArguments(command: BunInstallCommand): string[] {
  if (command === "install") return bunFrozenInstallArguments();
  return bunInstallArguments(command);
}

/**
 * The package manager a tree was installed with, read from the tree itself.
 *
 * The store directory is the evidence: `node_modules/.pnpm` is pnpm's,
 * `node_modules/.bun` is Bun's. A tree with neither was not installed by
 * either, which is worth saying rather than guessing.
 */
export function installedPackageManager(
  root: string = repositoryRoot,
): "pnpm" | "bun" | "none" {
  if (isDirectory(join(root, "node_modules", ".pnpm"))) return "pnpm";
  if (isDirectory(join(root, "node_modules", ".bun"))) return "bun";
  return "none";
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The sentence that tells a developer which manager to use.
 *
 * The answer is not a preference: each manager has a lockfile, and a tree
 * installed with one of them is the tree that manager's lockfile describes.
 */
export function packageManagerAdvice(root: string = repositoryRoot): string {
  const installed = installedPackageManager(root);
  if (installed === "pnpm")
    return "The installed tree is pnpm's. `pnpm install --frozen-lockfile` reproduces it; `bun install --frozen-lockfile` reproduces Bun's tree from the same manifests.";
  if (installed === "bun")
    return "The installed tree is Bun's. `bun install --frozen-lockfile` reproduces it; `pnpm install --frozen-lockfile` reproduces pnpm's tree from the same manifests.";
  return "No package manager's store is present in node_modules. Run `pnpm install --frozen-lockfile` (or `bun install --frozen-lockfile`) first.";
}

/** The repository root the Bun commands work in. */
export function bunWorkingDirectory(root: string = repositoryRoot): string {
  return resolve(root);
}
