/**
 * Are the repository's patches actually applied to the installed tree?
 *
 * The repository carries four patches (globster, playwright, prettier, vite).
 * They are not cosmetic: each one replaces a bundled glob implementation with
 * the workspace's own `@no-wave/glob-match` engine, so the tooling behaves
 * the same way as the application does.
 *
 * **Both** supported installers apply them. pnpm has always read
 * `patchedDependencies` from `pnpm-workspace.yaml`; Bun learned to read the
 * same file — workspaces, overrides, patched dependencies and trusted
 * dependencies — in 1.4.5, which is the version this repository pins. An
 * earlier Bun left the *unpatched* packages in place: nothing failed, and
 * the tooling simply behaved differently from what the lockfile described,
 * which is exactly the kind of difference that is discovered much later than
 * it is caused.
 *
 * So this check asks a simple question of the tree that is actually
 * installed: does each patched file contain what the patch adds? A missing
 * patch is reported with the reason and the remedy — install from the
 * committed manifests, with either package manager.
 *
 * The check reads the **installed** tree rather than the lockfile on
 * purpose: the lockfile records what was requested, the tree records what
 * was used. It looks in both stores (`node_modules/.pnpm` for pnpm,
 * `node_modules/.bun` for Bun), so a tree installed with either manager is
 * verified by the same command.
 *
 * The expectations are **derived from the patch files**, not written down
 * here: a patch that is added, removed or changed is picked up without
 * touching this script, and a patch file that the workspace does not
 * reference is reported as the defect it is.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** One patch and what it is supposed to change. */
export type PatchExpectation = {
  /** The package the patch belongs to, as `name@version`. */
  readonly package: string;
  /** The file inside the package the patch changes. */
  readonly file: string;
  /** A line the patch adds; its presence proves the patch was applied. */
  readonly marker: string;
};

/** What the check found for one patch. */
export type PatchReport = {
  /** The package the patch belongs to. */
  readonly package: string;
  /** The file the patch changes. */
  readonly file: string;
  /** Whether the patch is applied in the installed tree. */
  readonly applied: boolean;
  /** Where the package was looked for, when it was not found. */
  readonly location: string | null;
  /** The line that proves or disproves the patch. */
  readonly marker: string;
};

/**
 * The package name of a `name@version` pair.
 *
 * A scoped package keeps its leading `@`: `@scope/name@1.0.0` is the name
 * `@scope/name` and the version `1.0.0`, so the version is the part after
 * the **last** `@`.
 */
export function packageNameOf(specifier: string): string {
  const at = specifier.lastIndexOf("@");
  if (at <= 0) return specifier;
  return specifier.slice(0, at);
}

/**
 * Read one patch file: which file it changes and a line it adds.
 *
 * A unified diff names the changed file after `+++ b/<path>` and marks the
 * lines it adds with a leading `+`. The marker is the longest line the
 * patch adds **to that file** — the shortest one is often a closing brace,
 * which would match almost anything, and a line taken from a *different*
 * file of the same patch would never be found in this one.
 *
 * A patch that changes several files is checked on its first file. The
 * repository's four patches each change exactly one file, and the check
 * says so rather than pretending to cover the rest.
 */
export function readPatchExpectation(
  patchPath: string,
  packageSpecifier: string,
): PatchExpectation | null {
  const contents = readFileSync(patchPath, "utf8");
  const lines = contents.split("\n");
  // One section per changed file: the file's path and the lines the patch
  // adds to it. The sections are kept apart so that a marker is never
  // taken from one file and looked for in another.
  const sections: { file: string; added: string[] }[] = [];
  let current: { file: string; added: string[] } | null = null;
  for (const line of lines) {
    if (line.startsWith("+++ b/")) {
      current = { file: line.slice("+++ b/".length).trim(), added: [] };
      sections.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const text = line.slice(1).trim();
      if (text.length > 0) current.added.push(text);
    }
  }
  const section = sections.find((entry) => entry.added.length > 0);
  if (!section) return null;
  // The marker is the longest added line: the shortest one is often a
  // closing brace, which would match almost anything.
  const marker = section.added.sort(
    (left, right) => right.length - left.length,
  )[0];
  if (marker === undefined) return null;
  return { package: packageSpecifier, file: section.file, marker };
}

/**
 * The patches the repository carries, read from `patches/`.
 */
export function readPatchExpectations(
  root: string = repositoryRoot,
): readonly PatchExpectation[] {
  const directory = join(root, "patches");
  if (!existsSync(directory)) return [];
  const expectations: PatchExpectation[] = [];
  for (const entry of readdirSync(directory).sort()) {
    if (!entry.endsWith(".patch")) continue;
    const expectation = readPatchExpectation(
      join(directory, entry),
      entry.slice(0, -".patch".length),
    );
    if (expectation) expectations.push(expectation);
  }
  return expectations;
}

/** One reference to a patch, as the workspace states it. */
export type WorkspacePatchReference = {
  /** The package the reference names, as `name@version`. */
  readonly package: string;
  /** The patch file the reference points at. */
  readonly patch: string;
};

/**
 * The patches the workspace references, read from `pnpm-workspace.yaml`.
 *
 * The file has a known shape — a `patchedDependencies:` block of
 * `name@version: patches/name@version.patch` lines — so the entries are
 * read with a targeted pattern rather than with a YAML parser the
 * repository does not depend on.
 */
export function readWorkspacePatches(
  root: string = repositoryRoot,
): readonly WorkspacePatchReference[] {
  const file = join(root, "pnpm-workspace.yaml");
  if (!existsSync(file)) return [];
  const contents = readFileSync(file, "utf8");
  const references: WorkspacePatchReference[] = [];
  for (const line of contents.split("\n")) {
    const match = /^\s{2}([^:\s]+):\s*(\S+\.patch)\s*$/.exec(line);
    if (!match) continue;
    references.push({ package: match[1]!, patch: match[2]! });
  }
  return references;
}

/**
 * The name a package has in pnpm's store directory.
 *
 * pnpm flattens the scope into the directory name: `@scope/name` is stored
 * as `@scope+name@version`, because a directory cannot hold two `@`
 * separators. The package itself keeps its scoped name on disk.
 */
export function storeNameOf(specifier: string): string {
  const name = packageNameOf(specifier);
  return name.startsWith("@") ? name.replace("/", "+") : name;
}

/**
 * The store directories an installer may have used.
 *
 * Two installers are supported and they put their store in different places:
 *
 * - **pnpm** keeps its store in `node_modules/.pnpm/`.
 * - **Bun** keeps its store in `node_modules/.bun/`.
 *
 * Both name a directory the same way — a scoped package is flattened to
 * `<scope>+<name>@<version>` — so one prefix search finds a package in
 * either store.
 *
 * The check asks the **installed tree** what happened, so it has to look in
 * both places: a tree installed with Bun must be verifiable by the same
 * command, or the gate would only ever speak about one of them.
 */
export function installedStores(root: string = repositoryRoot): string[] {
  return [
    join(root, "node_modules", ".pnpm"),
    join(root, "node_modules", ".bun"),
  ];
}

/**
 * Find the installed directory of a package.
 *
 * pnpm's store keeps patched packages under a directory whose name carries
 * the patch hash, so the directory is found by prefix rather than by an
 * exact name.
 *
 * A patched package can have **two** directories: the one pnpm installed
 * with the patch applied, and the one left behind by `pnpm patch-commit`,
 * which unpacks the package before the patch is written. The patched one is
 * the one the tools actually run from, so it is preferred — otherwise the
 * check would report a patch as missing on a tree that has it, because it
 * looked at the leftover.
 */
export function findInstalledPackage(
  specifier: string,
  root: string = repositoryRoot,
): string | null {
  const packageName = packageNameOf(specifier);
  const prefix = `${storeNameOf(specifier)}@`;
  const candidates: string[] = [];
  for (const store of installedStores(root)) {
    if (!existsSync(store)) continue;
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith(prefix)) continue;
      const candidate = join(store, entry, "node_modules", packageName);
      if (existsSync(candidate)) candidates.push(candidate);
    }
  }
  // The patched directory is the one whose store name carries the patch
  // hash; the plain one is what `pnpm patch-commit` leaves behind.
  const patched = candidates.find((candidate) =>
    candidate.includes("_patch_hash="),
  );
  return patched ?? candidates[0] ?? null;
}

/**
 * Check every patch against the installed tree.
 */
export function checkPatches({
  expectations = readPatchExpectations(),
  root = repositoryRoot,
}: {
  readonly expectations?: readonly PatchExpectation[];
  readonly root?: string;
} = {}): readonly PatchReport[] {
  return expectations.map((expectation) => {
    const location = findInstalledPackage(expectation.package, root);
    if (!location) {
      return {
        package: expectation.package,
        file: expectation.file,
        applied: false,
        location: null,
        marker: expectation.marker,
      };
    }
    const target = join(location, expectation.file);
    if (!existsSync(target)) {
      return {
        package: expectation.package,
        file: expectation.file,
        applied: false,
        location,
        marker: expectation.marker,
      };
    }
    const contents = readFileSync(target, "utf8");
    return {
      package: expectation.package,
      file: expectation.file,
      applied: contents.includes(expectation.marker),
      location,
      marker: expectation.marker,
    };
  });
}

/**
 * The sentence an unpatched install gets.
 *
 * It names the cause, because the cause is not obvious: the install
 * succeeded and the tree looks complete. The remedy is a reinstall with the
 * package manager whose lockfile the tree was meant to come from.
 */
export function unpatchedRemedy(packageName: string): string {
  return `${packageName} is installed without the repository's patch. Both supported installers apply it (Bun since 1.4.5, which reads pnpm-workspace.yaml), so an unpatched tree means the install did not come from the committed manifests. Run "pnpm install --frozen-lockfile" (or "bun install --frozen-lockfile") to get the patched tree.`;
}

/**
 * The patches the workspace references but the `patches/` directory does not
 * hold, and the other way round.
 *
 * Either direction is a defect: a patch file nobody applies is dead weight,
 * and a referenced patch that does not exist would fail the install.
 */
export function unreferencedPatches({
  expectations = readPatchExpectations(),
  root = repositoryRoot,
}: {
  readonly expectations?: readonly PatchExpectation[];
  readonly root?: string;
} = {}): readonly string[] {
  const referenced = readWorkspacePatches(root);
  const problems: string[] = [];
  for (const expectation of expectations) {
    const known = referenced.some(
      (reference) => reference.package === expectation.package,
    );
    if (!known) {
      problems.push(
        `patches/${expectation.package}.patch is not referenced by pnpm-workspace.yaml.`,
      );
    }
  }
  for (const reference of referenced) {
    const known = expectations.some(
      (expectation) => expectation.package === reference.package,
    );
    if (!known) {
      problems.push(
        `pnpm-workspace.yaml references ${reference.patch}, which does not exist.`,
      );
    }
  }
  return problems;
}

function main(): void {
  const expectations = readPatchExpectations();
  const problems = unreferencedPatches({ expectations });
  for (const problem of problems) {
    process.stderr.write(`error   ${problem}\n`);
  }
  const reports = checkPatches({ expectations });
  const missing = reports.filter((report) => !report.applied);
  for (const report of reports) {
    process.stdout.write(
      `${report.applied ? "patched  " : "MISSING  "}${report.package} (${report.file})\n`,
    );
  }
  if (missing.length > 0) {
    process.stderr.write("\n");
    for (const report of missing) {
      process.stderr.write(`error   ${unpatchedRemedy(report.package)}\n`);
    }
  }
  if (missing.length > 0 || problems.length > 0) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `\nAll ${reports.length} repository patches are applied to the installed tree.\n`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
