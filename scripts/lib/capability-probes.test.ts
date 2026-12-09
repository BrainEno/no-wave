/**
 * The probe framework: the contract every capability probe is held to.
 *
 * The gate is only worth running if a probe can be **wrong**: the point of
 * a probe is to produce a value that can disagree with what the
 * repository expects. So the framework is checked for the properties that
 * make a disagreement possible at all — that a probe's answer is the
 * program's own output rather than the framework's opinion, that a
 * runtime which hangs on a flag is reported rather than waited on, and
 * that a runtime which **never started** is not mistaken for one that
 * answered.
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { nodeBinary } from "./node-binary.ts";
import {
  binaryMatchesRuntime,
  canonicalTempRoot,
  describeOutcome,
  mentionsBadOption,
  mentionsMissingFile,
  probeDirectory,
  removeProbeDirectories,
  requireCompletedRun,
  runtimeBinaryName,
  spawnProbeRunner,
  spawnProbeSession,
  valueProgram,
  waitFor,
  type ProbeRun,
} from "./capability-probes.ts";
import { isExecutableFile } from "./runtime-target.ts";

// The tests below assert **Node's** behaviour, so they need Node. Under
// Bun, `process.execPath` is Bun — asking Bun to behave like Node would
// turn a test into a question nobody meant to ask.
const node = nodeBinary();

/**
 * A path in the form the operating system spells it.
 *
 * The `native` variant asks the operating system; the portable one walks
 * the path itself, and on Windows that leaves the short spelling
 * (`C:\\Users\\RUNNER~1\\...`) alone — which is exactly the difference this
 * module exists to remove.
 */
function canonical(path: string): string {
  const native = (
    realpathSync as unknown as { native?: (candidate: string) => string }
  ).native;
  return native ? native(path) : realpathSync(path);
}

test("the probes live in the canonical spelling of the temporary directory", () => {
  // **Why this matters.** On the Windows runner the environment's `TEMP`
  // is the short spelling (`C:\\Users\\RUNNER~1\\...`) while a path the
  // operating system resolves comes back long (`C:\\Users\\runneradmin\\...`).
  // Bun's watcher decides whether a file is inside its working directory
  // by comparing the two **as strings**, so a file in the short spelling
  // is "not in the project directory" to a watcher that resolves paths to
  // the long one — and the probe then reports that Bun does not restart,
  // which is not what Bun does.
  //
  // The fix is not to relax the expectation. It is to give the probe one
  // spelling, the canonical one, so that the comparison Bun makes is
  // between two paths that really do name the same directory.
  const root = canonicalTempRoot();
  assert.ok(root.length > 0);
  // The canonical root is the **canonical** form of the temporary
  // directory — not the form the environment happens to spell it in.
  // The `native` variant is the one that asks the operating system; the
  // portable one leaves the short spelling alone on Windows, which is
  // the whole point of this module.
  assert.equal(canonical(root), root);
  // A probe directory is inside it, and is canonical itself.
  const directory = probeDirectory();
  assert.ok(directory.startsWith(root));
  assert.equal(canonical(directory), directory);
});

test("a probe's answer is the program's own output", async () => {
  const directory = probeDirectory();
  const program = valueProgram(
    directory,
    "answer.mjs",
    "console.log('the answer is 42');\n",
  );
  const result = await spawnProbeRunner({
    binary: node,
    args: [program],
    cwd: directory,
    timeoutMs: 20_000,
  });
  assert.equal(result.outcome, "exited");
  assert.equal(result.code, 0);
  assert.match(result.stdout, /the answer is 42/);
});

test("a program that cannot finish is reported, not waited on", async () => {
  const directory = probeDirectory();
  const program = valueProgram(
    directory,
    "endless.mjs",
    "setInterval(() => {}, 1000);\n",
  );
  const started = Date.now();
  const result = await spawnProbeRunner({
    binary: node,
    args: [program],
    cwd: directory,
    timeoutMs: 1_000,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.outcome, "timeout");
  assert.equal(result.code, null);
  assert.ok(
    elapsed < 15_000,
    `the timeout did not take effect (waited ${elapsed}ms)`,
  );
});

test("a runtime that cannot be started is reported, not thrown", async () => {
  const result = await spawnProbeRunner({
    binary: join(directoryThatDoesNotExist(), "no-such-runtime"),
    args: ["--version"],
    cwd: probeDirectory(),
    timeoutMs: 5_000,
  });
  assert.equal(result.outcome, "spawn-failed");
  assert.equal(result.code, null);
  assert.ok(result.stderr.length > 0);
  assert.ok(result.failure);
});

test("a timeout and a program that never started are told apart", async () => {
  // Both end with a null exit code. If the gate cannot tell them apart,
  // "the runtime hung" is reported as "the runtime answered nothing",
  // and a runtime that answers nothing looks exactly like a runtime that
  // answered `null`.
  const directory = probeDirectory();
  const endless = valueProgram(
    directory,
    "endless.mjs",
    "setInterval(() => {}, 1000);\n",
  );
  const timedOut = await spawnProbeRunner({
    binary: node,
    args: [endless],
    cwd: directory,
    timeoutMs: 700,
  });
  const neverStarted = await spawnProbeRunner({
    binary: join(directory, "not-here"),
    args: [],
    cwd: directory,
    timeoutMs: 5_000,
  });
  assert.equal(timedOut.outcome, "timeout");
  assert.equal(neverStarted.outcome, "spawn-failed");
  assert.notEqual(timedOut.outcome, neverStarted.outcome);
});

test("a run that did not finish cannot be compared against an expectation", () => {
  // The demand raises rather than returning a value: a probe that
  // measured nothing must not go on to report "nothing happened" as if
  // it had.
  assert.throws(
    () =>
      requireCompletedRun(
        {
          outcome: "timeout",
          code: null,
          stdout: "",
          stderr: "",
          failure: "the program was still running",
        },
        "whether the runtime answers",
      ),
    /could not be measured/,
  );
});

test("a run that finished is handed back untouched", () => {
  const run: ProbeRun = {
    outcome: "exited",
    code: 0,
    stdout: "out",
    stderr: "",
    failure: null,
  };
  assert.equal(requireCompletedRun(run, "anything"), run);
});

test("the outcome of a run is said in words, not in numbers", () => {
  assert.match(
    describeOutcome({
      outcome: "exited",
      code: 9,
      stdout: "",
      stderr: "",
      failure: null,
    }),
    /exited with code 9/,
  );
  assert.match(
    describeOutcome({
      outcome: "timeout",
      code: null,
      stdout: "",
      stderr: "",
      failure: "the program was still running after 20000ms",
    }),
    /still running/,
  );
  assert.match(
    describeOutcome({
      outcome: "spawn-failed",
      code: null,
      stdout: "",
      stderr: "",
      failure: "spawn ENOENT",
    }),
    /spawn ENOENT/,
  );
});

test("a session that cannot be started says so instead of throwing", async () => {
  // An unhandled `error` event on a ChildProcess takes the whole process
  // down with it. The gate must report a runtime it could not start, not
  // die on it.
  const session = await spawnProbeSession({
    binary: join(directoryThatDoesNotExist(), "no-such-runtime"),
    args: ["--watch"],
    cwd: probeDirectory(),
  });
  assert.equal(session.started, false);
  assert.ok(session.failure);
  await session.stop();
});

test("a session collects what a long-running program says and can be stopped", async () => {
  const directory = probeDirectory();
  const marker = join(directory, "said.txt");
  const program = valueProgram(
    directory,
    "talking.mjs",
    [
      "import { appendFileSync } from 'node:fs';",
      `appendFileSync(${JSON.stringify(marker)}, 'first\\n');`,
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  const session = await spawnProbeSession({
    binary: node,
    args: [program],
    cwd: directory,
  });
  try {
    assert.equal(session.started, true);
    const appeared = await waitFor(() => {
      try {
        return readFileSync(marker, "utf8").includes("first");
      } catch {
        return false;
      }
    }, 10_000);
    assert.equal(appeared, true, "the session never saw the program's output");
  } finally {
    await session.stop();
  }
});

test("a session that is stopped is stopped for good", async () => {
  const directory = probeDirectory();
  const program = valueProgram(
    directory,
    "endless.mjs",
    "setInterval(() => {}, 1000);\n",
  );
  const session = await spawnProbeSession({
    binary: node,
    args: [program],
    cwd: directory,
  });
  await session.stop();
  // Stopping twice must not throw: a probe stops its session in a
  // `finally`, and a throw there would hide the probe's own failure.
  await session.stop();
});

test("the probe's temporary directories are removed", () => {
  const directory = probeDirectory();
  assert.ok(directory.length > 0);
  const removed = removeProbeDirectories();
  assert.ok(removed.includes(directory), "the directory was not removed");
  assert.throws(() => readFileSync(join(directory, "anything")));
});

test("waiting for something that never happens says so, and gives up", async () => {
  const started = Date.now();
  const arrived = await waitFor(() => false, 300);
  assert.equal(arrived, false);
  assert.ok(Date.now() - started >= 250, "the wait gave up too early");
});

test("waiting for something that has already happened returns at once", async () => {
  const started = Date.now();
  const arrived = await waitFor(() => true, 10_000);
  assert.equal(arrived, true);
  assert.ok(Date.now() - started < 1_000, "the wait did not return at once");
});

test("the two runtimes word a missing file differently, and both are recognised", () => {
  for (const wording of [
    "env file not found",
    "ENOENT: no such file or directory",
    "Cannot find module",
    "module not found",
  ]) {
    assert.equal(
      mentionsMissingFile(wording),
      true,
      `"${wording}" was not recognised as a missing file`,
    );
  }
  assert.equal(mentionsMissingFile("everything is fine"), false);
});

test("a refused option is recognised by its shape, not by its exact wording", () => {
  assert.equal(mentionsBadOption("node: bad option: --nope"), true);
  assert.equal(mentionsBadOption("Bad Option"), true);
  assert.equal(mentionsBadOption("everything is fine"), false);
});

// ---------------------------------------------------------------------------
// The runtime's identity.
// ---------------------------------------------------------------------------

test("a runtime's binary is recognised on every platform's path shape", () => {
  // The paths below are the ones the two runtimes are actually installed
  // at: a POSIX path, a Windows path with a drive letter, a Windows path
  // with backslashes, and the `.exe` and `.cmd` suffixes Windows uses.
  assert.equal(runtimeBinaryName("/usr/local/bin/node"), "node");
  assert.equal(runtimeBinaryName("/usr/local/bin/bun"), "bun");
  assert.equal(
    runtimeBinaryName("C:\\Program Files\\nodejs\\node.exe"),
    "node",
  );
  assert.equal(
    runtimeBinaryName("C:\\Program Files\\nodejs\\node.cmd"),
    "node",
  );
  assert.equal(runtimeBinaryName("D:\\tools\\bun\\bun.exe"), "bun");
  assert.equal(runtimeBinaryName("/home/someone/.bun/bin/bun"), "bun");
  assert.equal(runtimeBinaryName("/usr/bin/nodejs"), "nodejs");
});

test("a Bun binary is never mistaken for a Node binary", () => {
  // The check that used to read the path's suffix is the one that let
  // `bun.exe` on Windows fall through to Node's command.
  for (const binary of [
    "/usr/local/bin/bun",
    "/home/someone/.bun/bin/bun",
    "C:\\Program Files\\bun\\bun.exe",
    "D:\\tools\\bun\\bun.cmd",
  ]) {
    assert.equal(
      binaryMatchesRuntime(binary, "bun", "win32"),
      true,
      `${binary} was not recognised as Bun`,
    );
    assert.equal(
      binaryMatchesRuntime(binary, "node", "win32"),
      false,
      `${binary} was mistaken for Node`,
    );
  }
});

test("a Node binary is never mistaken for a Bun binary", () => {
  for (const binary of [
    "/usr/local/bin/node",
    "/usr/bin/nodejs",
    "C:\\Program Files\\nodejs\\node.exe",
  ]) {
    assert.equal(
      binaryMatchesRuntime(binary, "node", "win32"),
      true,
      `${binary} was not recognised as Node`,
    );
    assert.equal(
      binaryMatchesRuntime(binary, "bun", "win32"),
      false,
      `${binary} was mistaken for Bun`,
    );
  }
});

test("the runtime is recognised on Linux and on Windows alike", () => {
  // The same binary has to be recognised whatever platform the check
  // thinks it is running on: the answer is about the **path**, not about
  // where the gate happens to be running.
  for (const platform of ["linux", "darwin", "win32"] as const) {
    assert.equal(binaryMatchesRuntime("/usr/bin/node", "node", platform), true);
    assert.equal(binaryMatchesRuntime("/usr/bin/bun", "bun", platform), true);
    assert.equal(binaryMatchesRuntime("/usr/bin/bun", "node", platform), false);
    assert.equal(binaryMatchesRuntime("/usr/bin/node", "bun", platform), false);
  }
});

test("a file that may be executed is recognised", () => {
  const directory = mkdtempSync(join(tmpdir(), "no-wave-executable-"));
  // The file is named the way the platform names a runnable file:
  // Windows has no executable bit, and what makes a file runnable there
  // is its extension.
  const windows = process.platform === "win32";
  const path = join(directory, windows ? "runnable.cmd" : "runnable");
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  if (!windows) {
    // Without the executable bit the file cannot be run, and the
    // operating system says so.
    assert.equal(isExecutableFile(path), false);
    chmodSync(path, 0o755);
  }
  assert.equal(isExecutableFile(path), true);
  assert.equal(isExecutableFile(join(directory, "absent")), false);
});

test("a file Windows cannot run is not executable there", () => {
  // The rule is asked about **both** platforms, whichever one the test
  // runs on: a file with no executable extension is not a program on
  // Windows, whatever the operating system's existence check says.
  const directory = mkdtempSync(join(tmpdir(), "no-wave-not-executable-"));
  const path = join(directory, "notes.txt");
  writeFileSync(path, "just words\n");
  assert.equal(isExecutableFile(path, "win32"), false);
  assert.equal(isExecutableFile(join(directory, "absent"), "win32"), false);
});

function directoryThatDoesNotExist(): string {
  const directory = mkdtempSync(join(tmpdir(), "no-wave-absent-"));
  writeFileSync(join(directory, "a-file"), "x");
  return join(directory, "nowhere");
}
