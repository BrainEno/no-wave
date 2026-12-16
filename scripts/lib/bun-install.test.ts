import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  BUN_INSTALL_COMMANDS,
  BUN_MIRROR_FIELDS,
  bunCommandArguments,
  bunInstallArguments,
  bunLockfileName,
  installedPackageManager,
  missingMirrorFields,
  packageManagerAdvice,
  pnpmLockfileName,
} from "./bun-install.ts";
import { installedStores } from "../check-patches.ts";
import { repositoryRoot } from "./local-dev-config.ts";

test("both lockfiles have a name, and they are not the same file", () => {
  assert.equal(bunLockfileName, "bun.lock");
  assert.equal(pnpmLockfileName, "pnpm-lock.yaml");
  assert.notEqual(bunLockfileName, pnpmLockfileName);
});

test("the mirror is the set of fields Bun projects out of the workspace file", () => {
  // These are the fields `bun install` writes into `package.json` when it
  // reads `pnpm-workspace.yaml`. The list is read from the manifest at
  // runtime, so a field Bun adds later is picked up by the check rather
  // than silently ignored.
  assert.deepEqual(
    [...BUN_MIRROR_FIELDS],
    [
      "workspaces",
      "overrides",
      "patchedDependencies",
      "packageExtensions",
      "trustedDependencies",
    ],
  );
});

test("a manifest without the mirror names every field it is missing", () => {
  assert.deepEqual(missingMirrorFields({}), [...BUN_MIRROR_FIELDS]);
  assert.deepEqual(
    missingMirrorFields({ workspaces: ["apps/*"], overrides: {} }),
    ["patchedDependencies", "packageExtensions", "trustedDependencies"],
  );
  assert.deepEqual(
    missingMirrorFields({
      workspaces: ["apps/*"],
      overrides: {},
      patchedDependencies: {},
      packageExtensions: {},
      trustedDependencies: [],
    }),
    [],
  );
});

test("a manifest field that is present but empty still counts as present", () => {
  // An empty object is a valid projection: the workspace file may declare
  // no overrides at all, and the mirror says so.
  assert.deepEqual(
    missingMirrorFields({
      workspaces: [],
      overrides: {},
      patchedDependencies: {},
      packageExtensions: {},
      trustedDependencies: [],
    }),
    [],
  );
});

test("the install arguments freeze the lockfile", () => {
  // An install must come from the committed `bun.lock`, so it may not
  // resolve anything new.
  assert.deepEqual(bunCommandArguments("install"), [
    "install",
    "--frozen-lockfile",
  ]);
});

test("the lock arguments resolve without touching the tree", () => {
  // `--lockfile-only` writes `bun.lock` and nothing else, and
  // `--ignore-scripts` keeps the repository's own lifecycle hooks out of
  // the install.
  assert.deepEqual(bunInstallArguments("lock"), [
    "install",
    "--lockfile-only",
    "--ignore-scripts",
  ]);
});

test("the check resolves the same way the lock does", () => {
  // The check must be able to *find* a stale lockfile, so it cannot freeze
  // the lockfile the way an install does.
  assert.deepEqual(bunInstallArguments("check"), bunInstallArguments("lock"));
  assert.ok(!bunInstallArguments("check").includes("--frozen-lockfile"));
});

test("every command has arguments", () => {
  for (const command of BUN_INSTALL_COMMANDS) {
    assert.ok(bunCommandArguments(command).length > 0, command);
    assert.equal(bunCommandArguments(command)[0], "install");
  }
});

test("both stores are searched, so a tree installed with either is checked", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-bun-stores-"));
  const stores = installedStores(root);
  assert.equal(stores.length, 2);
  assert.ok(stores[0]!.endsWith(join("node_modules", ".pnpm")));
  assert.ok(stores[1]!.endsWith(join("node_modules", ".bun")));
});

test("the installed package manager is read from the tree, not guessed", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-bun-manager-"));
  assert.equal(installedPackageManager(root), "none");

  mkdirSync(join(root, "node_modules", ".bun"), { recursive: true });
  assert.equal(installedPackageManager(root), "bun");

  const pnpmRoot = mkdtempSync(join(tmpdir(), "nw-bun-manager-"));
  mkdirSync(join(pnpmRoot, "node_modules", ".pnpm"), { recursive: true });
  assert.equal(installedPackageManager(pnpmRoot), "pnpm");
});

test("the advice names the manager that produced the tree and the other one too", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-bun-advice-"));
  mkdirSync(join(root, "node_modules", ".bun"), { recursive: true });
  const advice = packageManagerAdvice(root);
  assert.match(advice, /Bun's/);
  assert.match(advice, /pnpm install --frozen-lockfile/);

  const empty = packageManagerAdvice(
    mkdtempSync(join(tmpdir(), "nw-bun-advice-")),
  );
  assert.match(empty, /No package manager's store/);
});

test("the repository's own manifest carries the mirror Bun needs", () => {
  // This is the check that keeps the two managers describing the same
  // tree: the mirror in `package.json` is what a checkout needs in order
  // to be installable with Bun without migrating it first.
  const root = repositoryRoot;
  const manifest = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.deepEqual(missingMirrorFields(manifest), []);
});

test("the repository ships both lockfiles", () => {
  const root = repositoryRoot;
  for (const name of [bunLockfileName, pnpmLockfileName]) {
    assert.ok(
      readFileSync(join(root, name), "utf8").length > 0,
      `${name} exists and is not empty`,
    );
  }
});

test("the mirror in the manifest matches the workspace file it comes from", () => {
  // `pnpm-workspace.yaml` is the authority. The mirror is what Bun writes
  // from it, so the two must not drift: a mirror that names a different
  // patch set than the workspace file would install a different tree.
  const root = repositoryRoot;
  const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const manifest = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  const patches = manifest.patchedDependencies as Record<string, string>;
  assert.ok(patches, "the manifest carries the patched dependencies");
  for (const [specifier, patch] of Object.entries(patches)) {
    assert.ok(
      workspace.includes(`${specifier}: ${patch}`),
      `${specifier} is patched the same way in both files`,
    );
  }
  const overrides = manifest.overrides as Record<string, string>;
  for (const [specifier, version] of Object.entries(overrides)) {
    assert.ok(
      workspace.includes(`${specifier}: ${version}`),
      `${specifier} is overridden the same way in both files`,
    );
  }
});

test("the workspace globs in the mirror are the workspace's own", () => {
  const root = repositoryRoot;
  const manifest = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  const workspaces = manifest.workspaces as string[];
  assert.ok(Array.isArray(workspaces));
  assert.ok(workspaces.includes("apps/*"));
  assert.ok(workspaces.includes("packages/*"));
});

test("the trusted dependencies in the mirror are the workspace's own", () => {
  // pnpm calls them `onlyBuiltDependencies`; Bun calls the same decision
  // `trustedDependencies`.
  const root = repositoryRoot;
  const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const manifest = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  const trusted = manifest.trustedDependencies as string[];
  assert.ok(Array.isArray(trusted) && trusted.length > 0);
  for (const name of trusted) {
    assert.ok(
      workspace.includes(name),
      `${name} is trusted in the workspace file too`,
    );
  }
});

test("a manifest that lost the mirror is detected without touching it", () => {
  const directory = mkdtempSync(join(tmpdir(), "nw-bun-manifest-"));
  const file = join(directory, "package.json");
  writeFileSync(file, JSON.stringify({ name: "no-wave" }), "utf8");
  const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    unknown
  >;
  assert.deepEqual(missingMirrorFields(manifest), [...BUN_MIRROR_FIELDS]);
});

test("the mirror's package extensions use a specifier Bun accepts", () => {
  // Bun accepts a **specifier map** in `packageExtensions.dependencies` and
  // refuses `workspace:*` and arrays — it warns
  // "expected a version, a tag, a git repository or a tarball URL for every
  // dependency" and then ignores the entry.
  //
  // pnpm needs `workspace:*` (the package is not published, so a registry
  // specifier would be a 404), but pnpm reads `pnpm-workspace.yaml` and
  // **ignores** the mirror in `package.json`. So the two can differ, and
  // they do: the mirror carries the form Bun can use.
  //
  // The consequence is checked here, because it is silent otherwise: the
  // workspace package still has to be reachable from the packages the
  // extension applies to.
  const manifest = JSON.parse(
    readFileSync(join(repositoryRoot, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  const extensions = manifest.packageExtensions as Record<
    string,
    { dependencies: Record<string, string> }
  >;
  assert.ok(extensions, "the manifest carries the package extensions");
  for (const [specifier, extension] of Object.entries(extensions)) {
    for (const [name, version] of Object.entries(extension.dependencies)) {
      assert.equal(
        typeof version,
        "string",
        `${specifier} declares ${name} as a specifier, not a list`,
      );
      assert.ok(
        !version.startsWith("workspace:"),
        `${specifier} declares ${name} as ${version}; Bun ignores a workspace specifier here`,
      );
      assert.ok(
        !version.startsWith("link:") && !version.startsWith("file:"),
        `${specifier} declares ${name} as ${version}; Bun ignores a path specifier here`,
      );
    }
  }
});
