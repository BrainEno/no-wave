/**
 * The measurements: the values each capability probe produces.
 *
 * The gate is only as good as what it is given, so the measurements are
 * checked for the property that matters most: **a probe that could not
 * find out must not report a negative answer.**
 *
 * The failures this file is about are the ones where a probe measured
 * nothing and the measurement read as a value:
 *
 *   - a program that hung or never started reported as "the thing did
 *     not happen", which is a **pass** wherever the expectation is
 *     `false`;
 *   - a runner that never reached the second file reported "no leak",
 *     which is the same answer Node is expected to give;
 *   - a database close that failed with `EBUSY` reported only through the
 *     exit code, which is 0 whether the close worked or failed.
 *
 * Each of them is checked here against a run that ends in each of the
 * three ways a child process can end.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CAPABILITY_PROBES,
  capabilityProbe,
  classifyDatabaseRelease,
  measurableCapabilities,
  measureCapability,
  probedCapabilities,
  type DatabaseReleaseKind,
} from "./capability-measurements.ts";
import {
  probeDirectory,
  removeProbeDirectories,
  spawnProbeRunner,
  type ProbeRun,
  type ProbeRunner,
} from "./capability-probes.ts";
import { CAPABILITY_EXPECTATIONS } from "./capability-expectations.ts";
import { nodeBinary } from "./node-binary.ts";

/** A run that ended the way the test needs it to. */
function run(
  overrides: Partial<ProbeRun> & Pick<ProbeRun, "outcome">,
): ProbeRun {
  return {
    code: 0,
    stdout: "",
    stderr: "",
    failure: null,
    ...overrides,
  };
}

/** A runner that always answers the same way. */
function runner(answer: ProbeRun): ProbeRunner {
  return async () => answer;
}

/** A directory a test can write into. */
function directory(): string {
  return mkdtempSync(join(tmpdir(), "no-wave-measurement-"));
}

// ---------------------------------------------------------------------------
// The shape of the layer.
// ---------------------------------------------------------------------------

test("every capability has exactly one probe", () => {
  const names = probedCapabilities();
  assert.equal(new Set(names).size, names.length);
});

test("every capability the table expects has a probe", () => {
  for (const expectation of CAPABILITY_EXPECTATIONS) {
    assert.ok(
      probedCapabilities().includes(expectation.capability),
      `no probe measures "${expectation.capability}"`,
    );
  }
});

test("every probe's capability is expected by the table", () => {
  const expected = CAPABILITY_EXPECTATIONS.map(
    (expectation) => expectation.capability,
  );
  for (const capability of probedCapabilities()) {
    assert.ok(
      expected.includes(capability),
      `the probe for "${capability}" is not in the table`,
    );
  }
});

test("a capability nobody expects cannot be looked up", () => {
  assert.throws(
    () => capabilityProbe("no-such-capability"),
    /No probe measures/,
  );
});

test("the Windows-only probe is measurable only on Windows", () => {
  const probe = capabilityProbe("sqlite-close-under-windows");
  assert.equal(probe.measurable("win32"), true);
  assert.equal(probe.measurable("linux"), false);
  assert.equal(probe.measurable("darwin"), false);
});

test("the capabilities a platform can measure are listed for it", () => {
  const windows = measurableCapabilities("win32");
  const linux = measurableCapabilities("linux");
  assert.ok(windows.includes("sqlite-close-under-windows"));
  assert.ok(!linux.includes("sqlite-close-under-windows"));
  // Every other probe runs everywhere, so the two lists differ by one.
  assert.equal(windows.length - linux.length, 1);
});

// ---------------------------------------------------------------------------
// The SQLite release: the defect that the exit code hides.
// ---------------------------------------------------------------------------

test("a file that was released is reported as released", () => {
  assert.equal(classifyDatabaseRelease("released"), "released");
});

test("a file that was still locked is reported as busy", () => {
  // This is the reported Bun defect. It has to be distinguishable from
  // every other outcome, because the repository's remedy is written
  // against exactly this one.
  assert.equal(classifyDatabaseRelease("EBUSY"), "busy");
});

test("a release that failed for another reason is reported as failed", () => {
  // Not a known defect: something nobody has looked at yet. It must not
  // be folded into "busy" and must not be folded into "released".
  assert.equal(classifyDatabaseRelease("EACCES"), "failed");
  assert.equal(classifyDatabaseRelease("SQLITE_BUSY"), "failed");
});

test("a release that was not measured is reported as unknown", () => {
  // Not "released". A parse failure that defaulted to a legal answer was
  // the second half of the Windows defect.
  assert.equal(classifyDatabaseRelease(undefined), "unknown");
});

test("the four release outcomes are four different things", () => {
  const kinds: readonly DatabaseReleaseKind[] = [
    "released",
    "busy",
    "failed",
    "unknown",
  ];
  assert.equal(new Set(kinds).size, 4);
});

test("the release probe reports the release, not only the exit code", async () => {
  // The exit code is 0 whether the file was released or not. A probe
  // that looked only at the exit code would report "the file was
  // released" for a file that stayed locked.
  const probe = capabilityProbe("sqlite-close-under-windows");
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directory(),
    run: runner(
      run({
        outcome: "exited",
        code: 0,
        stdout: JSON.stringify({ released: "EBUSY", closeError: null }),
      }),
    ),
    session: async () => {
      throw new Error("the release probe needs no session");
    },
  });
  assert.equal(measured.values["exitCode"], 0);
  assert.equal(measured.values["releasedKind"], "busy");
  assert.equal(measured.values["closeError"], null);
});

test("a release the program did not report is unknown, not released", async () => {
  const probe = capabilityProbe("sqlite-close-under-windows");
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directory(),
    run: runner(run({ outcome: "exited", code: 0, stdout: "" })),
    session: async () => {
      throw new Error("the release probe needs no session");
    },
  });
  assert.equal(measured.values["releasedKind"], "unknown");
});

test("a release that failed for another reason is not reported as busy", async () => {
  const probe = capabilityProbe("sqlite-close-under-windows");
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directory(),
    run: runner(
      run({
        outcome: "exited",
        code: 0,
        stdout: JSON.stringify({ released: "EACCES", closeError: null }),
      }),
    ),
    session: async () => {
      throw new Error("the release probe needs no session");
    },
  });
  assert.equal(measured.values["releasedKind"], "failed");
});

test("a close that threw is reported, because the defect is not the throw", async () => {
  // Node.js closes through `sqlite3_close_v2`, which never reports a
  // busy connection, so "the close threw" is not the defect. The
  // defect is the file that stays locked — and a runtime whose close
  // threw would be a different thing again, which the report has to
  // say rather than hide.
  const probe = capabilityProbe("sqlite-close-under-windows");
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directory(),
    run: runner(
      run({
        outcome: "exited",
        code: 0,
        stdout: JSON.stringify({ released: "released", closeError: "EBUSY" }),
      }),
    ),
    session: async () => {
      throw new Error("the release probe needs no session");
    },
  });
  assert.equal(measured.values["releasedKind"], "released");
  assert.equal(measured.values["closeError"], "EBUSY");
});

test("the release probe measures a file, not an in-memory database", async () => {
  // The defect is about a file that stays locked. An in-memory
  // database has no file, so a probe that used one could not see the
  // defect at all — and would report "released" every time.
  const probe = capabilityProbe("sqlite-close-under-windows");
  const directoryPath = directory();
  let written = "";
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directoryPath,
    run: runner(
      run({
        outcome: "exited",
        code: 0,
        stdout: JSON.stringify({ released: "released", closeError: null }),
      }),
    ),
    session: async () => {
      throw new Error("the release probe needs no session");
    },
  });
  assert.equal(measured.values["releasedKind"], "released");
  // The program is written into the probe's directory; it is the
  // program that has to use a file, so the program is what is checked.
  const { readFileSync } = await import("node:fs");
  written = readFileSync(`${directoryPath}/sqlite-release.mjs`, "utf8");
  assert.match(written, /data\.db/);
  assert.match(written, /rmSync/);
});

// ---------------------------------------------------------------------------
// A measurement that did not happen.
// ---------------------------------------------------------------------------

test("a program that hung is an error, not an answer", async () => {
  // The failure this guards against: the probe read "the thing did not
  // happen" out of a run that never finished, and that is a **pass**
  // wherever the expectation is `false`.
  await assert.rejects(
    () =>
      measureCapability({
        capability: "env-file",
        runtime: "node",
        binary: "node",
        directory: directory(),
        run: runner(
          run({
            outcome: "timeout",
            code: null,
            failure:
              "the program was still running after 20000ms and was stopped",
          }),
        ),
      }),
    /could not be measured/,
  );
});

test("a program that never started is an error, not an answer", async () => {
  await assert.rejects(
    () =>
      measureCapability({
        capability: "env-file",
        runtime: "node",
        binary: "node",
        directory: directory(),
        run: runner(
          run({
            outcome: "spawn-failed",
            code: null,
            failure: "spawn ENOENT",
          }),
        ),
      }),
    /could not be measured/,
  );
});

test("a probe that fails says what failed, not that the thing did not happen", async () => {
  // The message has to name the failure, because a reader who sees
  // "the runtime hung" and a reader who sees "the runtime answered
  // false" need different things to happen next.
  await assert.rejects(
    () =>
      measureCapability({
        capability: "env-file",
        runtime: "node",
        binary: "node",
        directory: directory(),
        run: runner(
          run({
            outcome: "timeout",
            code: null,
            failure:
              "the program was still running after 20000ms and was stopped",
          }),
        ),
      }),
    /still running/,
  );
});

// ---------------------------------------------------------------------------
// The test runner: "no leak" is only an answer if the runner ran.
// ---------------------------------------------------------------------------

test("the test runner reports whether it reached the second file", async () => {
  const probe = capabilityProbe("test-runner");
  const measured = await probe.measure({
    runtime: "node",
    binary: "node",
    directory: directory(),
    run: runner(run({ outcome: "exited", code: 0 })),
    session: async () => {
      throw new Error("the test-runner probe needs no session");
    },
  });
  // The runner wrote nothing, so it never reached the second file. That
  // is not "no leak" — it is "nothing was measured", and it has to be
  // visible as such.
  assert.equal(measured.values["reachedTheSecondFile"], false);
  assert.equal(measured.values["globalLeakedIntoTheNextFile"], false);
});

test("the test runner is asked with the runner that belongs to the runtime", async () => {
  // The command is chosen by the **runtime under test**, not by the shape
  // of the binary's path: `bun.exe` on Windows is not `bun` on Linux, and
  // a path is not an identity.
  const asked: string[][] = [];
  const record = async (input: { readonly args: readonly string[] }) => {
    asked.push([...input.args]);
    return run({ outcome: "exited", code: 0 });
  };
  const probe = capabilityProbe("test-runner");
  const base = {
    directory: directory(),
    session: async () => {
      throw new Error("the test-runner probe needs no session");
    },
  };
  await probe.measure({
    ...base,
    runtime: "node",
    binary: "node",
    run: async (input) => await record(input),
  });
  await probe.measure({
    ...base,
    runtime: "bun",
    binary: "C:\\Program Files\\bun\\bun.exe",
    run: async (input) => await record(input),
  });
  assert.equal(asked[0]?.[0], "--test");
  assert.equal(asked[1]?.[0], "test");
});

test("the test runner's leak is measured from what the second file saw", async () => {
  const probe = capabilityProbe("test-runner");
  const directoryPath = directory();
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directoryPath,
    run: async () => {
      // The second file ran and saw the global.
      writeFileSync(join(directoryPath, "seen.txt"), "leaked\n", "utf8");
      return run({ outcome: "exited", code: 0 });
    },
    session: async () => {
      throw new Error("the test-runner probe needs no session");
    },
  });
  assert.equal(measured.values["reachedTheSecondFile"], true);
  assert.equal(measured.values["globalLeakedIntoTheNextFile"], true);
});

// ---------------------------------------------------------------------------
// The watcher: "did not restart" is only an answer if it started.
// ---------------------------------------------------------------------------

test("a watcher that never started is an error, not a negative answer", async () => {
  const probe = capabilityProbe("watch");
  await assert.rejects(
    () =>
      probe.measure({
        runtime: "node",
        binary: "node",
        directory: directory(),
        run: runner(run({ outcome: "exited", code: 0 })),
        session: async () => ({
          started: false,
          failure: "spawn ENOENT",
          stdout: () => "",
          stderr: () => "",
          stop: async () => {},
        }),
      }),
    /could not be started/,
  );
});

test("a watcher that started but never ran the program says so", async () => {
  // This is a real answer, not a failure: the runtime started and
  // refused to watch. It is reported as "did not run again", and the
  // reason is kept where a reader can see it.
  const probe = capabilityProbe("watch");
  const measured = await probe.measure({
    runtime: "node",
    binary: "node",
    directory: directory(),
    run: runner(run({ outcome: "exited", code: 0 })),
    waitMs: 200,
    session: async () => ({
      started: true,
      failure: null,
      stdout: () => "",
      stderr: () => "watch is not supported",
      stop: async () => {},
    }),
  });
  assert.equal(measured.values["ranAgain"], false);
  assert.equal(
    measured.diagnostics?.["watcherOutput"],
    "watch is not supported",
  );
});

test("the watcher is stopped even when the measurement fails", async () => {
  // A probe that leaves a watcher running keeps a directory watched after
  // the gate has moved on.
  let stopped = false;
  const probe = capabilityProbe("watch");
  await assert.rejects(() =>
    probe.measure({
      runtime: "node",
      binary: "node",
      directory: directory(),
      run: runner(run({ outcome: "exited", code: 0 })),
      session: async () => ({
        started: false,
        failure: "spawn ENOENT",
        stdout: () => "",
        stderr: () => "",
        stop: async () => {
          stopped = true;
        },
      }),
    }),
  );
  assert.equal(stopped, true, "the watcher was left running");
});

// ---------------------------------------------------------------------------
// The values a program prints.
// ---------------------------------------------------------------------------

test("a program that printed nothing usable reports that it did not answer", async () => {
  const probe = capabilityProbe("sqlite-driver");
  const measured = await probe.measure({
    runtime: "node",
    binary: "node",
    directory: directory(),
    run: runner(run({ outcome: "exited", code: 0, stdout: "not json at all" })),
    session: async () => {
      throw new Error("the sqlite-driver probe needs no session");
    },
  });
  // The driver did not answer, so its surface was not measured. The
  // values are `null` — "the program did not say" — and not `false`,
  // which would read as "the driver has no such method".
  assert.equal(measured.values["surfaceRead"], false);
  assert.equal(measured.values["statementClose"], null);
  assert.equal(measured.values["statementRun"], null);
  assert.equal(measured.values["databaseExec"], null);
});

test("a program that printed its answer reports it", async () => {
  const probe = capabilityProbe("sqlite-driver");
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directory(),
    run: runner(
      run({
        outcome: "exited",
        code: 0,
        stdout: JSON.stringify({
          databaseExec: true,
          statementRun: true,
          statementClose: false,
        }),
      }),
    ),
    session: async () => {
      throw new Error("the sqlite-driver probe needs no session");
    },
  });
  assert.equal(measured.values["surfaceRead"], true);
  assert.equal(measured.values["statementClose"], false);
  assert.equal(measured.values["statementRun"], true);
});

test("the string-raw probe says whether the program answered at all", async () => {
  const probe = capabilityProbe("string-raw-non-ascii");
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directory(),
    run: runner(run({ outcome: "exited", code: 0, stdout: "" })),
    session: async () => {
      throw new Error("the string-raw probe needs no session");
    },
  });
  // A program that printed nothing has not said the characters were
  // mangled. The difference between those two answers is the whole
  // reason the capability exists.
  assert.equal(measured.values["answered"], false);
  assert.equal(measured.values["rawKeepsTheCharacters"], false);
  assert.equal(measured.values["rawBecomesEscapeText"], false);
});

test("the string-raw probe reads the characters as they were written", async () => {
  const probe = capabilityProbe("string-raw-non-ascii");
  const measured = await probe.measure({
    runtime: "node",
    binary: "node",
    directory: directory(),
    run: runner(
      run({
        outcome: "exited",
        code: 0,
        stdout: JSON.stringify({ raw: "中文", plain: "中文" }),
      }),
    ),
    session: async () => {
      throw new Error("the string-raw probe needs no session");
    },
  });
  assert.equal(measured.values["answered"], true);
  assert.equal(measured.values["rawKeepsTheCharacters"], true);
  assert.equal(measured.values["rawBecomesEscapeText"], false);
  assert.equal(measured.values["plainKeepsTheCharacters"], true);
});

// ---------------------------------------------------------------------------
// The environment file.
// ---------------------------------------------------------------------------

test("the optional environment file probe tells a load from a run", async () => {
  const probe = capabilityProbe("env-file-if-exists");
  const directoryPath = directory();
  const measured = await probe.measure({
    runtime: "bun",
    binary: "bun",
    directory: directoryPath,
    run: runner(
      run({
        outcome: "exited",
        code: 1,
        stdout: "",
        stderr: "ReferenceError: no-wave-capability-env-file",
      }),
    ),
    session: async () => {
      throw new Error("the env-file probe needs no session");
    },
  });
  // The runtime did not know the flag and took the file for the program
  // to run. That is not "the file was not loaded" — the file was run.
  assert.equal(measured.values["loaded"], false);
  assert.equal(measured.values["ranTheFileAsTheProgram"], true);
});

test("the environment file probe reads a load as a load", async () => {
  const probe = capabilityProbe("env-file-if-exists");
  const measured = await probe.measure({
    runtime: "node",
    binary: "node",
    directory: directory(),
    run: runner(run({ outcome: "exited", code: 0, stdout: "loaded\n" })),
    session: async () => {
      throw new Error("the env-file probe needs no session");
    },
  });
  assert.equal(measured.values["loaded"], true);
  assert.equal(measured.values["ranTheFileAsTheProgram"], false);
});

// ---------------------------------------------------------------------------
// The measurement runs against the real runtime too.
// ---------------------------------------------------------------------------

test("the missing environment file probe really runs the runtime", async () => {
  // The whole point of the layer: the value comes from the runtime, not
  // from the framework's opinion of it.
  const directoryPath = probeDirectory();
  try {
    const measured = await measureCapability({
      capability: "env-file",
      runtime: "node",
      binary: nodeBinary(),
      directory: directoryPath,
      run: spawnProbeRunner,
    });
    assert.equal(measured.values["exitCode"], 9);
    assert.equal(measured.values["started"], false);
    assert.equal(measured.values["reportedMissingFile"], true);
  } finally {
    removeProbeDirectories();
  }
});

test("the probes leave nothing behind in the temporary directory", async () => {
  // The gate runs in CI, often on a machine nobody looks at. Every run
  // that leaves a directory behind is a run that slowly fills the disk
  // of a machine that has no reason to be watching.
  removeProbeDirectories();
  const directoryPath = probeDirectory();
  await measureCapability({
    capability: "unknown-flag",
    runtime: "node",
    binary: nodeBinary(),
    directory: directoryPath,
    run: spawnProbeRunner,
  });
  const removed = removeProbeDirectories();
  assert.ok(
    removed.includes(directoryPath),
    "the probe's directory was not removed",
  );
  assert.throws(() => readFileSync(join(directoryPath, "anything")));
});

test("every probe writes its files into a directory of its own", async () => {
  // Two probes — or two runtimes — must not see each other's files.
  // Sharing them makes the answer depend on the order the probes ran in,
  // which is a defect that hides until the day it does not.
  const first = directory();
  const second = directory();
  await measureCapability({
    capability: "env-file-if-exists",
    runtime: "node",
    binary: nodeBinary(),
    directory: first,
    run: spawnProbeRunner,
  });
  const entries = readFileSync(
    join(first, "env-file-if-exists", "node", "present.env"),
    "utf8",
  );
  assert.match(entries, /no-wave-capability-env-file/);
  assert.throws(() => readFileSync(join(second, "present.env")));
});

test("the two runtimes do not see each other's files", async () => {
  // Even when a caller hands both runtimes the same directory.
  const shared = directory();
  await measureCapability({
    capability: "watch",
    runtime: "node",
    binary: nodeBinary(),
    directory: shared,
    run: spawnProbeRunner,
    waitMs: 2_000,
  });
  await measureCapability({
    capability: "watch",
    runtime: "bun",
    binary: nodeBinary(),
    directory: shared,
    run: spawnProbeRunner,
    waitMs: 2_000,
  });
  const node = join(shared, "watch", "node");
  const bun = join(shared, "watch", "bun");
  assert.ok(existsSync(node));
  assert.ok(existsSync(bun));
  assert.notEqual(node, bun);
});
