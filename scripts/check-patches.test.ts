import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  checkPatches,
  findInstalledPackage,
  packageNameOf,
  storeNameOf,
  readPatchExpectation,
  readPatchExpectations,
  readWorkspacePatches,
  unpatchedRemedy,
  unreferencedPatches,
} from "./check-patches.ts";

/** A patch file that adds one distinctive line to one file. */
const PATCH = `diff --git a/dist/node/chunks/node.js b/dist/node/chunks/node.js
index aaa..bbb 100644
--- a/dist/node/chunks/node.js
+++ b/dist/node/chunks/node.js
@@ -1,2 +1,3 @@
 context
-removed
+// The workspace glob engine is used here.
+added
`;

test("a package name keeps its scope and loses its version", () => {
  assert.equal(packageNameOf("vite@8.3.6"), "vite");
  assert.equal(packageNameOf("@scope/name@1.0.0"), "@scope/name");
  assert.equal(packageNameOf("vite"), "vite");
});

test("a patch is read into the file it changes and a line it adds", () => {
  const directory = mkdtempSync(join(tmpdir(), "nw-patch-"));
  const file = join(directory, "vite@1.0.0.patch");
  writeFileSync(file, PATCH);
  const expectation = readPatchExpectation(file, "vite@1.0.0");
  assert.ok(expectation);
  assert.equal(expectation.file, "dist/node/chunks/node.js");
  assert.equal(
    expectation.marker,
    "// The workspace glob engine is used here.",
  );
});

test("the repository's patches are all read, and each names a file and a marker", () => {
  const expectations = readPatchExpectations();
  assert.ok(expectations.length >= 3, "the repository carries three patches");
  for (const expectation of expectations) {
    assert.ok(
      expectation.file.length > 0,
      `${expectation.package} has no file`,
    );
    assert.ok(
      expectation.marker.length > 0,
      `${expectation.package} has no marker`,
    );
  }
});

test("the workspace references exactly the patches the repository carries", () => {
  const problems = unreferencedPatches();
  assert.deepEqual(problems, []);
  // The references are read from the workspace file, not hard-coded.
  const referenced = readWorkspacePatches();
  assert.ok(referenced.length >= 3);
  assert.ok(
    referenced.some((reference) => reference.package.includes("vite")),
    "the vite patch is referenced",
  );
  assert.ok(
    referenced.every((reference) => reference.patch.endsWith(".patch")),
    "every reference names a patch file",
  );
});

test("a scoped package is found under the name pnpm gives it in the store", () => {
  // pnpm flattens the scope into the directory name, because a directory
  // cannot hold two `@` separators.
  assert.equal(storeNameOf("vite@8.3.6"), "vite");
  assert.equal(storeNameOf("@scope/name@1.0.0"), "@scope+name");
  assert.equal(packageNameOf("@scope/name@1.0.0"), "@scope/name");

  const root = mkdtempSync(join(tmpdir(), "nw-patch-store-"));
  const store = join(root, "node_modules", ".pnpm");
  const packageDirectory = join(
    store,
    "@scope+name@1.0.0_patch_hash=abc__def",
    "node_modules",
    "@scope",
    "name",
  );
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(join(packageDirectory, "index.js"), "// patched\n");
  assert.equal(
    findInstalledPackage("@scope/name@1.0.0", root),
    packageDirectory,
  );
});

test("a package installed by Bun is found in Bun's store", () => {
  // Bun keeps its store in `node_modules/.bun` rather than
  // `node_modules/.pnpm`, so a tree installed with Bun has to be verifiable
  // by the same command.
  const root = mkdtempSync(join(tmpdir(), "nw-bun-store-"));
  const packageDirectory = join(
    root,
    "node_modules",
    ".bun",
    "vite@1.0.0",
    "node_modules",
    "vite",
  );
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(join(packageDirectory, "index.js"), "// patched\n");
  assert.equal(findInstalledPackage("vite@1.0.0", root), packageDirectory);
});

test("a scoped package installed by Bun is found in Bun's store", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-bun-store-"));
  const packageDirectory = join(
    root,
    "node_modules",
    ".bun",
    "@scope+name@1.0.0",
    "node_modules",
    "@scope",
    "name",
  );
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(join(packageDirectory, "index.js"), "// patched\n");
  assert.equal(
    findInstalledPackage("@scope/name@1.0.0", root),
    packageDirectory,
  );
});

test("a Bun-installed tree is reported as patched when it carries the patch", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-bun-tree-"));
  const packageDirectory = join(
    root,
    "node_modules",
    ".bun",
    "vite@1.0.0",
    "node_modules",
    "vite",
  );
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(
    join(packageDirectory, "dist.js"),
    "// The workspace glob engine is used here.\n",
  );
  const reports = checkPatches({
    expectations: [
      {
        package: "vite@1.0.0",
        file: "dist.js",
        marker: "// The workspace glob engine is used here.",
      },
    ],
    root,
  });
  assert.equal(reports[0]!.applied, true);
  assert.ok(reports[0]!.location?.includes(".bun"));
});

test("a patch that changes more than one file is checked on its first file", () => {
  // The repository's patches each touch one file. The check reads the first
  // `+++ b/` header, so a multi-file patch would be checked on its first
  // file only — the check says so rather than silently ignoring the rest.
  const directory = mkdtempSync(join(tmpdir(), "nw-patch-"));
  const file = join(directory, "multi@1.0.0.patch");
  writeFileSync(
    file,
    `diff --git a/one.js b/one.js
--- a/one.js
+++ b/one.js
@@ -1 +1,2 @@
+// The first file carries a distinctive marker line.
diff --git a/two.js b/two.js
--- a/two.js
+++ b/two.js
@@ -1 +1,2 @@
+// The second file carries another distinctive marker line.
`,
  );
  const expectation = readPatchExpectation(file, "multi@1.0.0");
  assert.ok(expectation);
  assert.equal(expectation.file, "one.js");
  assert.match(expectation.marker, /first file/);
});

test("an installed package is found by prefix, patch hash and all", () => {
  const location = findInstalledPackage("vite@8.3.6");
  assert.ok(location, "vite is installed");
  assert.ok(location.includes("vite"));
  assert.ok(
    findInstalledPackage("this-package-does-not-exist@1.0.0") === null,
    "a package that is not installed is not found",
  );
});

test("an unpatched tree is detected, and the remedy names the cause", () => {
  // A tree that holds the package but not the patch: this is what an
  // install that did not come from the committed manifests leaves behind.
  const root = mkdtempSync(join(tmpdir(), "nw-patch-tree-"));
  const store = join(root, "node_modules", ".pnpm");
  const packageDirectory = join(
    store,
    "vite@1.0.0_patch_hash=abc__def",
    "node_modules",
    "vite",
  );
  mkdirSync(join(packageDirectory, "dist", "node", "chunks"), {
    recursive: true,
  });
  writeFileSync(
    join(packageDirectory, "dist", "node", "chunks", "node.js"),
    "// the original, unpatched file\n",
  );
  const expectations = [
    {
      package: "vite@1.0.0",
      file: "dist/node/chunks/node.js",
      marker: "// The workspace glob engine is used here.",
    },
  ];
  const reports = checkPatches({ expectations, root });
  assert.equal(reports.length, 1);
  assert.equal(reports[0]!.applied, false);
  assert.ok(reports[0]!.location);
  const remedy = unpatchedRemedy(reports[0]!.package);
  assert.match(remedy, /Bun since 1\.4\.5/);
  assert.match(remedy, /pnpm install --frozen-lockfile/);
  assert.match(remedy, /bun install --frozen-lockfile/);
});

test("a patched tree is recognised", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-patch-tree-"));
  const packageDirectory = join(
    root,
    "node_modules",
    ".pnpm",
    "vite@1.0.0_patch_hash=abc__def",
    "node_modules",
    "vite",
  );
  mkdirSync(join(packageDirectory, "dist"), { recursive: true });
  writeFileSync(
    join(packageDirectory, "dist", "node.js"),
    "// The workspace glob engine is used here.\n",
  );
  const reports = checkPatches({
    expectations: [
      {
        package: "vite@1.0.0",
        file: "dist/node.js",
        marker: "// The workspace glob engine is used here.",
      },
    ],
    root,
  });
  assert.equal(reports[0]!.applied, true);
});

test("a package that is not installed at all is reported, not skipped", () => {
  const root = mkdtempSync(join(tmpdir(), "nw-patch-tree-"));
  const reports = checkPatches({
    expectations: [
      {
        package: "absent@1.0.0",
        file: "index.js",
        marker: "marker",
      },
    ],
    root,
  });
  assert.equal(reports[0]!.applied, false);
  assert.equal(reports[0]!.location, null);
});
