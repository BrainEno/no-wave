/**
 * The Windows defects this gate's Windows job found.
 *
 * Every case below was a **real failure** on the Windows runner, and
 * every one of them was invisible on Linux. That is what makes them
 * worth a test: a defect that only shows up on one platform is a
 * defect that a Linux-only suite will never catch.
 *
 * The three of them share a shape — a path is spelled differently on
 * Windows, and something in the code assumed a POSIX spelling:
 *
 *   1. **`BUN_PATH` names a directory**, and the lookup was handed it
 *      as the binary. The directory exists, so the lookup was happy,
 *      and the caller went on to run a **directory** as a runtime.
 *      `oven-sh/setup-bun` sets `BUN_PATH` on Windows and does not on
 *      Linux, so the same code took a different path on the two
 *      platforms.
 *   2. **The test runner's arguments are filters**, not files. Bun's
 *      `bun test` matches its arguments against the paths it walks,
 *      and a Windows path is spelled with backslashes, which match
 *      nothing. The runner then ran no file at all.
 *   3. **A Windows path is not case-sensitive**, and the comparison
 *      that decides whether a command was started or imported was a
 *      case-sensitive string comparison. The command then believed it
 *      had been imported, and did nothing at all.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { findBun } from "./runtime-parity.ts";
import {
  binaryMatchesRuntime,
  runtimeBinaryName,
} from "./capability-probes.ts";

/** A directory a test can write into. */
function directory(): string {
  return mkdtempSync(join(tmpdir(), "no-wave-windows-"));
}

// ---------------------------------------------------------------------------
// 1. `BUN_PATH` names a directory.
// ---------------------------------------------------------------------------

test("BUN_PATH names a directory, and the Bun inside it is found", () => {
  const root = directory();
  const executable = join(root, "bun");
  writeFileSync(executable, "");
  assert.equal(
    findBun(undefined, { BUN_PATH: root, PATH: "" }),
    executable,
    "the lookup answered with the directory instead of the binary",
  );
});

test("the Windows binary inside a directory is found by its Windows name", () => {
  const root = directory();
  const executable = join(root, "bun.exe");
  writeFileSync(executable, "");
  assert.equal(
    findBun(undefined, { BUN_PATH: root, PATH: "" }, "win32"),
    executable,
  );
});

test("a directory without a Bun inside it is not a Bun", () => {
  const root = directory();
  assert.equal(findBun(undefined, { BUN_PATH: root, PATH: "" }), null);
});

test("an explicit path that names a directory finds the Bun inside it", () => {
  const root = directory();
  const executable = join(root, "bun");
  writeFileSync(executable, "");
  assert.equal(findBun(root, { PATH: "" }), executable);
});

// ---------------------------------------------------------------------------
// 2. The test runner's arguments are filters, not files.
// ---------------------------------------------------------------------------

test("the runner is given file names, not paths", () => {
  // Bun's `bun test` treats its arguments as **filters**: patterns
  // matched against the paths it walks. A pattern that contains
  // backslashes matches nothing on any platform, and on Windows the
  // backslashes are in every path. The runner would then run no file,
  // and the probe would answer "the global did not leak into the next
  // file" — the same answer Node is expected to give.
  //
  // The probe therefore names the files by their **base name** and
  // starts the runner in the directory that holds them. This test
  // checks that the runner is asked that way.
  const source = readSource("scripts/lib/capability-measurements.ts");
  assert.match(source, /basename\(first\), basename\(second\)/);
  assert.doesNotMatch(
    source,
    /\["test", first, second\]/,
    "the runner is still given absolute paths",
  );
  assert.doesNotMatch(
    source,
    /\["--test", first, second\]/,
    "the runner is still given absolute paths",
  );
});

// ---------------------------------------------------------------------------
// 3. A Windows path is not case-sensitive.
// ---------------------------------------------------------------------------

test("a runtime is recognised on a Windows path", () => {
  // The path is spelled the way Windows spells it: a drive letter, a
  // backslash between every segment, and the executable's suffix.
  for (const [binary, runtime] of [
    ["C:\\Program Files\\nodejs\\node.exe", "node"],
    ["D:\\tools\\bun\\bun.exe", "bun"],
    ["C:\\Users\\someone\\.bun\\bin\\bun.exe", "bun"],
  ] as const) {
    assert.equal(
      binaryMatchesRuntime(binary, runtime, "win32"),
      true,
      `${binary} was not recognised as ${runtime}`,
    );
  }
});

test("a runtime is not recognised as the other one on a Windows path", () => {
  for (const [binary, runtime] of [
    ["C:\\Program Files\\nodejs\\node.exe", "bun"],
    ["D:\\tools\\bun\\bun.exe", "node"],
  ] as const) {
    assert.equal(
      binaryMatchesRuntime(binary, runtime, "win32"),
      false,
      `${binary} was mistaken for ${runtime}`,
    );
  }
});

test("the binary's name is read without the platform's suffix", () => {
  assert.equal(
    runtimeBinaryName("C:\\Program Files\\nodejs\\node.exe"),
    "node",
  );
  assert.equal(
    runtimeBinaryName("C:\\Program Files\\nodejs\\node.cmd"),
    "node",
  );
  assert.equal(runtimeBinaryName("D:\\tools\\bun\\bun.exe"), "bun");
  // The same binary on a POSIX path reads the same way: the answer is
  // about the **path**, not about the platform the check runs on.
  assert.equal(runtimeBinaryName("/usr/local/bin/node"), "node");
  assert.equal(runtimeBinaryName("/usr/local/bin/bun"), "bun");
});

test("the command decides whether it was started, not a string comparison", () => {
  // The check that decides whether a command runs at all used to
  // compare two strings. A Windows path is not case-sensitive, so the
  // comparison could answer "these are different paths" for the very
  // file that was started, and the command would do nothing.
  const source = readSource("scripts/runtime-capabilities.ts");
  assert.match(source, /import\.meta\.main/);
  assert.doesNotMatch(
    source,
    /process\.argv\[1\][\s\S]{0,80}fileURLToPath\(import\.meta\.url\)/,
    "the command still compares two paths as strings",
  );
});

// ---------------------------------------------------------------------------
// The Windows job itself.
// ---------------------------------------------------------------------------

test("the Windows job measures the capabilities and publishes the report", () => {
  // The job is what makes the Windows-only probe run at all. Without
  // it, the capability that only Windows can measure is measured only
  // by the person who reported it.
  const workflow = readSource(".github/workflows/ci.yml");
  assert.match(workflow, /windows-capabilities:/);
  assert.match(workflow, /runs-on: windows-latest/);
  assert.match(workflow, /runtime-capabilities\.ts --json/);
});

test("the Windows job runs the gate's own tests", () => {
  const workflow = readSource(".github/workflows/ci.yml");
  assert.match(workflow, /capability-injection\.test\.ts/);
  assert.match(workflow, /capability-gate\.test\.ts/);
});

/**
 * The text of a file in the repository.
 *
 * The path is resolved against the repository's root rather than
 * against the working directory, so the test does not depend on where
 * it was started from.
 */
function readSource(path: string): string {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  return readFileSync(join(root, path), "utf8");
}
