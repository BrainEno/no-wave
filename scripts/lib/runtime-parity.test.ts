/**
 * 两个运行时的行为对照：比较逻辑的测试。
 *
 * 这些测试断言的是**具体的差异**，不是「没有差异」。一份只会说「两个运行时一样」
 * 的测试在比较逻辑写错时同样会变绿——它无法区分「真的没有差异」与「比较逻辑把
 * 所有东西都当成一样」。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  compareLogs,
  compareObservations,
  compareRuntimes,
  findBun,
  logEventCounts,
  normalizeBody,
  normalizeJson,
  normalizeText,
  observation,
  type RuntimeLog,
} from "./runtime-parity.ts";

test("a generated id is not a behavioural difference, but its type is", () => {
  const left = normalizeJson({
    id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    title: "Same",
  });
  const right = normalizeJson({
    id: "9c8b725d-8b31-4e3d-a6f2-6e4f0a1b2c3d",
    title: "Same",
  });
  assert.deepEqual(left, right);
  // A number id and a string id are not the same contract.
  assert.notDeepEqual(normalizeJson({ id: 42 }), normalizeJson({ id: "42" }));
});

test("timestamps, durations and tokens are normalised away", () => {
  const left = normalizeText(
    "created 2026-12-04T09:30:00.123Z took 12ms with Bearer abc.def-ghi_jkl=",
  );
  const right = normalizeText(
    "created 2026-12-04T11:45:59.999Z took 3ms with Bearer zyx.wvu-tsr_qpo=",
  );
  assert.equal(left, right);
  assert.ok(left.includes("<timestamp>"));
  assert.ok(left.includes("<duration>"));
  assert.ok(left.includes("<token>"));
});

test("a body that differs in content is still a difference", () => {
  assert.notEqual(
    normalizeBody('{"status":"ok"}'),
    normalizeBody('{"status":"error"}'),
  );
});

test("a non-JSON body is compared as text", () => {
  assert.equal(normalizeBody("plain text"), normalizeBody("plain text"));
  assert.notEqual(normalizeBody("plain text"), normalizeBody("other text"));
});

test("key order does not make a difference, but content does", () => {
  assert.equal(normalizeBody('{"a":1,"b":2}'), normalizeBody('{"b":2,"a":1}'));
  assert.notEqual(
    normalizeBody('{"a":1,"b":2}'),
    normalizeBody('{"a":1,"b":3}'),
  );
});

test("an empty body stays empty instead of becoming a placeholder", () => {
  assert.equal(normalizeBody(""), "");
  assert.equal(normalizeBody("   "), "");
});

test("a status difference is reported", () => {
  const left = observation({
    label: "GET /health",
    status: 200,
    body: "{}",
    durationMs: 1,
  });
  const right = observation({
    label: "GET /health",
    status: 503,
    body: "{}",
    durationMs: 1,
  });
  const differences = compareObservations(left, right);
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "status");
  assert.equal(differences[0]?.left, "200");
  assert.equal(differences[0]?.right, "503");
});

test("a body difference is reported and shown", () => {
  const left = observation({
    label: "GET /x",
    status: 200,
    body: '{"value":1}',
    durationMs: 1,
  });
  const right = observation({
    label: "GET /x",
    status: 200,
    body: '{"value":2}',
    durationMs: 1,
  });
  const differences = compareObservations(left, right);
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "body");
});

test("a latency difference is not a behavioural difference", () => {
  const left = observation({
    label: "GET /x",
    status: 200,
    body: "{}",
    durationMs: 1,
  });
  const right = observation({
    label: "GET /x",
    status: 200,
    body: "{}",
    durationMs: 900,
  });
  assert.deepEqual(compareObservations(left, right), []);
});

test("a compared header difference is reported, and a missing one is not", () => {
  const left = observation({
    label: "GET /x",
    status: 200,
    body: "{}",
    durationMs: 1,
    headers: { "content-type": "application/json", "x-request-id": "abc" },
  });
  const right = observation({
    label: "GET /x",
    status: 200,
    body: "{}",
    durationMs: 1,
    headers: { "content-type": "text/plain" },
  });
  const differences = compareObservations(left, right);
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "header");
  assert.ok(differences[0]?.left.includes("content-type"));
});

test("log events are compared by name and by count", () => {
  const log: RuntimeLog = {
    lines: [
      { event: "api.runtime_compatibility", port: 1 },
      { event: "api.request_completed", port: 1 },
      { event: "api.request_completed", port: 1 },
      { notAnEvent: true },
    ],
    exitCode: 0,
  };
  const counts = logEventCounts(log);
  assert.equal(counts.get("api.request_completed"), 2);
  assert.equal(counts.get("api.runtime_compatibility"), 1);
  assert.equal(counts.get("notAnEvent"), undefined);
});

test("a log event that only one runtime emitted is a difference", () => {
  const left: RuntimeLog = {
    lines: [{ event: "a" }, { event: "b" }],
    exitCode: 0,
  };
  const right: RuntimeLog = {
    lines: [{ event: "a" }, { event: "c" }],
    exitCode: 0,
  };
  const differences = compareLogs(left, right);
  assert.equal(differences.length, 2);
  assert.ok(differences.some((difference) => difference.label === "log:b"));
  assert.ok(differences.some((difference) => difference.label === "log:c"));
});

test("a differing exit code is a difference", () => {
  const differences = compareLogs(
    { lines: [], exitCode: 0 },
    { lines: [], exitCode: 1 },
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.kind, "exit");
});

test("observations are paired by label, not by position", () => {
  const left = {
    observations: [
      observation({ label: "a", status: 200, body: "{}", durationMs: 1 }),
      observation({ label: "b", status: 200, body: "{}", durationMs: 1 }),
    ],
    log: { lines: [], exitCode: 0 } as RuntimeLog,
  };
  const right = {
    observations: [
      observation({ label: "b", status: 200, body: "{}", durationMs: 1 }),
      observation({ label: "a", status: 200, body: "{}", durationMs: 1 }),
    ],
    log: { lines: [], exitCode: 0 } as RuntimeLog,
  };
  assert.deepEqual(compareRuntimes(left, right), []);
});

test("an observation only one runtime made is a difference", () => {
  const differences = compareRuntimes(
    {
      observations: [
        observation({ label: "a", status: 200, body: "{}", durationMs: 1 }),
      ],
      log: { lines: [], exitCode: 0 },
    },
    { observations: [], log: { lines: [], exitCode: 0 } },
  );
  assert.equal(differences.length, 1);
  assert.equal(differences[0]?.left, "<present>");
  assert.equal(differences[0]?.right, "<missing>");
});

test("two runtimes that answer identically report no difference", () => {
  const build = () => ({
    observations: [
      observation({
        label: "GET /health",
        status: 200,
        body: '{"status":"ok","service":"api"}',
        durationMs: 1,
        headers: { "content-type": "application/json" },
      }),
    ],
    log: {
      lines: [{ event: "api.runtime_compatibility", nodeVersion: "v24.23.0" }],
      exitCode: 0,
    } as RuntimeLog,
  });
  assert.deepEqual(compareRuntimes(build(), build()), []);
});

test("Bun is looked for on PATH, not only in the usual install locations", () => {
  // CI's setup-bun installs into a temporary directory and puts it on PATH.
  // A search that misses PATH would skip the comparison silently.
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const executable = join(directory, "bun");
    writeFileSync(executable, "");
    const found = findBun(undefined, { PATH: directory });
    assert.equal(found, executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an explicit Bun path wins over the search", () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const onPath = join(directory, "bun");
    writeFileSync(onPath, "");
    const explicit = join(directory, "bun-explicit");
    writeFileSync(explicit, "");
    assert.equal(findBun(explicit, { PATH: directory }), explicit);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an explicit Bun path that does not exist is not silently replaced", () => {
  assert.equal(findBun("/nonexistent/bun", { PATH: "" }), null);
});

test("an explicit path that names a directory finds the Bun inside it", () => {
  // `BUN_PATH` names a **directory**. A lookup that answered with the
  // directory would have the caller try to run a directory as a
  // runtime, and the failure would read as "the runtime could not be
  // started" rather than as "the path was a directory".
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const executable = join(directory, "bun");
    writeFileSync(executable, "");
    assert.equal(findBun(directory, { PATH: "" }), executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a directory without a Bun inside it is not a Bun", () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    assert.equal(findBun(directory, { PATH: "" }), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the Windows binary inside a directory is found by its Windows name", () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const executable = join(directory, "bun.exe");
    writeFileSync(executable, "");
    assert.equal(findBun(directory, { PATH: "" }, "win32"), executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("BUN_PATH names a directory, and the Bun inside it is found", () => {
  // The environment variable points at a directory. A lookup that
  // answered with the directory would have the caller run a directory.
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const executable = join(directory, "bun");
    writeFileSync(executable, "");
    assert.equal(
      findBun(undefined, { BUN_PATH: directory, PATH: "" }),
      executable,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("no Bun anywhere is reported as none, not as a guess", () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    assert.equal(findBun(undefined, { PATH: directory }), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Bun is looked for under its Windows name on Windows", () => {
  // On Windows the binary is `bun.exe`, and some package managers add a
  // `bun.cmd` shim next to it. A lookup that only asks for `bun` finds
  // neither, and the caller then reports "Bun is not installed" on a
  // machine where it plainly is.
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const executable = join(directory, "bun.exe");
    writeFileSync(executable, "");
    assert.equal(findBun(undefined, { PATH: directory }, "win32"), executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the Windows shim is found when there is no .exe", () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const executable = join(directory, "bun.cmd");
    writeFileSync(executable, "");
    assert.equal(findBun(undefined, { PATH: directory }, "win32"), executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the .exe is preferred over the shim on Windows", () => {
  // Both are installed on a machine with npm's Bun package: the `.exe`
  // is the runtime and the `.cmd` is a wrapper around it. The runtime is
  // the one to run.
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    const executable = join(directory, "bun.exe");
    const shim = join(directory, "bun.cmd");
    writeFileSync(executable, "");
    writeFileSync(shim, "");
    assert.equal(findBun(undefined, { PATH: directory }, "win32"), executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a Unix machine does not look for the Windows name", () => {
  // The reverse mistake matters too: on Linux a file called `bun.exe` is
  // not the runtime, and running it would fail in a confusing way.
  const directory = mkdtempSync(join(tmpdir(), "bun-lookup-"));
  try {
    writeFileSync(join(directory, "bun.exe"), "");
    assert.equal(findBun(undefined, { PATH: directory }, "linux"), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
