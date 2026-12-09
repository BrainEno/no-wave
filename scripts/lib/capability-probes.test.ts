/**
 * The probe framework: the contract every capability probe is held to.
 *
 * The gate is only worth running if a probe can be **wrong**: the point of
 * a probe is to produce a value that can disagree with what the
 * repository expects. So the framework is checked for the two properties
 * that make a disagreement possible at all — that a probe's answer is the
 * program's own output rather than the framework's opinion, and that a
 * runtime which hangs on a flag is reported instead of waited on.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  mentionsBadOption,
  mentionsMissingFile,
  probeDirectory,
  spawnProbeRunner,
  spawnProbeSession,
  valueProgram,
  waitFor,
  type ProbeRun,
} from "./capability-probes.ts";

const nodeBinary = process.execPath;

test("a probe's answer is the program's own output", async () => {
  const directory = probeDirectory();
  const program = valueProgram(
    directory,
    "answer.mjs",
    "console.log('the answer is 42');\n",
  );
  const result = await spawnProbeRunner({
    binary: nodeBinary,
    args: [program],
    cwd: directory,
    timeoutMs: 20_000,
  });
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
    binary: nodeBinary,
    args: [program],
    cwd: directory,
    timeoutMs: 1_000,
  });
  const elapsed = Date.now() - started;
  // A killed process has no exit code of its own, and the gate must not
  // mistake "we stopped it" for "it finished".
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
  assert.equal(result.code, null);
  assert.ok(result.stderr.length > 0);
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

test("each probe gets a directory of its own", () => {
  const first = probeDirectory();
  const second = probeDirectory();
  assert.notEqual(first, second);
});

test("a value program is written where it was asked for", () => {
  const directory = probeDirectory();
  const program = valueProgram(directory, "written.mjs", "console.log('x');\n");
  assert.equal(program, join(directory, "written.mjs"));
  assert.match(readFileSync(program, "utf8"), /console\.log/);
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
    binary: nodeBinary,
    args: [program],
    cwd: directory,
  });
  try {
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
    binary: nodeBinary,
    args: [program],
    cwd: directory,
  });
  await session.stop();
  // Stopping twice must not throw: a probe stops its session in a
  // `finally`, and a throw there would hide the probe's own failure.
  await session.stop();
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

test("the probe run carries everything a probe may look at", () => {
  const run: ProbeRun = { code: 0, stdout: "out", stderr: "err" };
  assert.deepEqual(Object.keys(run).sort(), ["code", "stderr", "stdout"]);
});

function directoryThatDoesNotExist(): string {
  const directory = mkdtempSync(join(tmpdir(), "no-wave-absent-"));
  writeFileSync(join(directory, "a-file"), "x");
  return join(directory, "nowhere");
}
