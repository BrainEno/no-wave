/**
 * The gate: the comparison between what the runtimes do and what the
 * repository says they do.
 *
 * The gate is the part that can **fail**, so it is checked against
 * measurements it is given rather than against the two runtimes: a
 * comparison that never reports a difference is a comparison that is not
 * looking.
 *
 * The cases below are the ones a gate usually gets wrong. Each of them
 * once made a broken measurement look like a passing one:
 *
 *   - a value that was **never measured** read as `null`, so an
 *     expectation of `null` passed on a probe that measured nothing;
 *   - a **missing** value and a value of the **wrong type** were both
 *     reported as ordinary value differences, so a reader could not tell
 *     "the runtime said something else" from "the runtime never spoke";
 *   - a **skipped** capability was counted as a pass;
 *   - the check that compares the two runtimes against each other was
 *     switched off for every capability, so a difference nobody wrote
 *     down could not be found.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  compareCapabilityMeasurements,
  describeValue,
  valueType,
  type CapabilityComparison,
  type CapabilityDifference,
  type CapabilityMeasurement,
} from "./capability-gate.ts";
import {
  CAPABILITY_EXPECTATIONS,
  expectationForPlatform,
  type CapabilityExpectation,
} from "./capability-expectations.ts";

/** An expectation for one capability, built from plain values. */
function expectation(
  capability: string,
  node: Readonly<Record<string, string | number | boolean | null>>,
  bun: Readonly<Record<string, string | number | boolean | null>>,
  sameAcrossRuntimes = false,
): CapabilityExpectation {
  const toList = (
    values: Readonly<Record<string, string | number | boolean | null>>,
  ) =>
    Object.entries(values).map(([name, value]) => ({
      name,
      value: value as string | number | boolean | null,
    }));
  return {
    capability,
    title: capability,
    sameAcrossRuntimes,
    node: toList(node),
    bun: toList(bun),
    remedy: "nothing to do",
    evidence: "made up for the test",
  };
}

/** One measurement, as the gate receives it. */
function measurement(
  capability: string,
  runtime: "node" | "bun",
  values: Readonly<Record<string, string | number | boolean | null>>,
): CapabilityMeasurement {
  return { capability, runtime, status: "measured", reason: null, values };
}

/** A comparison of one capability, with the same values under both. */
function compare(
  capabilityExpectation: CapabilityExpectation,
  node: Readonly<Record<string, string | number | boolean | null>>,
  bun: Readonly<Record<string, string | number | boolean | null>>,
): CapabilityComparison {
  return compareCapabilityMeasurements({
    expectations: [capabilityExpectation],
    measurements: [
      measurement(capabilityExpectation.capability, "node", node),
      measurement(capabilityExpectation.capability, "bun", bun),
    ],
  });
}

// ---------------------------------------------------------------------------
// The six comparison branches the task names, one test each.
// ---------------------------------------------------------------------------

test("expected null, measured null: passes", () => {
  const comparison = compare(
    expectation("x", { v: null }, { v: null }),
    {
      v: null,
    },
    { v: null },
  );
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.satisfied, true);
});

test("expected null, measured nothing: FAILS", () => {
  // The value was never measured. Reading "not measured" as `null` made
  // this pass, and a probe that measured nothing looked like a runtime
  // that answered "null".
  const comparison = compare(
    expectation("x", { v: null }, { v: null }),
    {},
    {},
  );
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "missing-value");
  }
});

test("expected false, measured null: FAILS", () => {
  const comparison = compare(
    expectation("x", { v: false }, { v: false }),
    { v: null },
    { v: null },
  );
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  assert.equal(comparison.differences[0]?.kind, "expected-value");
});

test("expected a number, measured a string: FAILS, and says the types differ", () => {
  const comparison = compare(
    expectation("x", { v: 42 }, { v: 42 }),
    { v: "42" },
    { v: "42" },
  );
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "type-mismatch");
  }
});

test("a value the expectation names but the runtime did not measure: FAILS", () => {
  const comparison = compare(
    expectation("x", { v: true, w: true }, { v: true, w: true }),
    { v: true },
    { v: true },
  );
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "missing-value");
    assert.equal(difference.name, "w");
  }
});

test("a probe that returned no result at all: FAILS", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", { v: true }, { v: true })],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "errored",
        reason: "the program hung and was stopped",
      },
      {
        capability: "x",
        runtime: "bun",
        status: "errored",
        reason: "the program hung and was stopped",
      },
    ],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.counts.error, 1);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "missing-measurement");
    assert.match(difference.message, /hung/);
  }
});

test("a value measured that the expectation does not name: FAILS", () => {
  // A probe that measures something nobody wrote down is a claim nobody
  // is checking.
  const comparison = compare(
    expectation("x", { v: true }, { v: true }),
    { v: true, surprise: 1 },
    { v: true, surprise: 1 },
  );
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "extra-value");
    assert.equal(difference.name, "surprise");
  }
});

// ---------------------------------------------------------------------------
// The four states.
// ---------------------------------------------------------------------------

test("a capability that was measured and matched is a pass", () => {
  const comparison = compare(
    expectation("x", { v: true }, { v: true }),
    {
      v: true,
    },
    { v: true },
  );
  assert.equal(comparison.outcomes[0]?.status, "pass");
  assert.equal(comparison.counts.pass, 1);
});

test("a capability that was measured and did not match is a fail", () => {
  const comparison = compare(
    expectation("x", { v: true }, { v: true }),
    {
      v: false,
    },
    { v: true },
  );
  assert.equal(comparison.outcomes[0]?.status, "fail");
  assert.equal(comparison.counts.fail, 1);
  assert.equal(comparison.satisfied, false);
});

test("a capability this platform cannot measure is a skip, not a pass", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", { v: true }, { v: true })],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "skipped",
        reason: "the probe cannot be measured on linux.",
      },
      {
        capability: "x",
        runtime: "bun",
        status: "skipped",
        reason: "the probe cannot be measured on linux.",
      },
    ],
  });
  assert.equal(comparison.outcomes[0]?.status, "skip");
  assert.equal(comparison.counts.skip, 1);
  assert.equal(comparison.counts.pass, 0);
  // A skip is not a failure — the question was never asked — but it is
  // also not a pass, and the counts say so.
  assert.equal(comparison.satisfied, true);
});

test("a measurement that could not be made is an error", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", { v: true }, { v: true })],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "errored",
        reason: "the runtime could not be started",
      },
      measurement("x", "bun", { v: true }),
    ],
  });
  assert.equal(comparison.outcomes[0]?.status, "error");
  assert.equal(comparison.counts.error, 1);
  assert.equal(comparison.satisfied, false);
});

test("a capability measured under one runtime only is not a pass", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", { v: true }, { v: true })],
    measurements: [measurement("x", "node", { v: true })],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 1);
  assert.equal(comparison.differences[0]?.kind, "missing-measurement");
});

// ---------------------------------------------------------------------------
// The cross-runtime check.
// ---------------------------------------------------------------------------

test("the two runtimes are expected to agree, and they do not: reported", () => {
  const comparison = compare(
    expectation("x", { v: true }, { v: true }, true),
    { v: true },
    { v: false },
  );
  assert.equal(comparison.satisfied, false);
  const unexpected = comparison.differences.find(
    (difference) => difference.kind === "unexpected-difference",
  );
  assert.ok(unexpected, "no unexpected difference was reported");
  assert.equal(unexpected?.runtime, "both");
  assert.equal(unexpected?.name, "v");
});

test("the two runtimes are expected to differ, and they do: not reported", () => {
  const comparison = compare(
    expectation("x", { v: true }, { v: false }),
    { v: true },
    { v: false },
  );
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.satisfied, true);
});

test("a value only one runtime measured is reported even when a difference is expected", () => {
  const comparison = compare(
    expectation("x", { v: true }, { v: false }),
    { v: true, onlyNode: 1 },
    { v: false },
  );
  assert.equal(comparison.satisfied, false);
  const unexpected = comparison.differences.find(
    (difference) => difference.kind === "unexpected-difference",
  );
  assert.ok(unexpected, "the extra value was not reported");
  assert.equal(unexpected?.name, "onlyNode");
});

test("the two runtimes measured the same value with different types: reported", () => {
  const comparison = compare(
    expectation("x", { v: true }, { v: true }, true),
    { v: true },
    { v: "true" },
  );
  assert.equal(comparison.satisfied, false);
  // Both views of the same fact are reported: the per-runtime one names
  // the runtime that answered with the wrong kind, and the cross-runtime
  // one names the fact that the two now answer differently.
  const perRuntime = comparison.differences.find(
    (difference) =>
      difference.kind === "type-mismatch" && difference.runtime === "bun",
  );
  assert.ok(
    perRuntime,
    "the runtime that answered with the wrong kind was not named",
  );
  const across = comparison.differences.find(
    (difference) =>
      difference.kind === "type-mismatch" && difference.runtime === "both",
  );
  assert.ok(across, "the difference between the two runtimes was not reported");
});

test("an expectation that allows the two runtimes to differ in kind is not reported", () => {
  // The table names a boolean for one runtime and a string for the other,
  // so the kinds are allowed to differ and nothing is reported.
  const comparison = compare(
    expectation("x", { v: true }, { v: "yes" }),
    { v: true },
    { v: "yes" },
  );
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.satisfied, true);
});

test("a value the expectation names for one runtime only is still compared across them", () => {
  // The expectation says nothing about what Bun should do with this
  // value, so a difference is a difference nobody planned for.
  const comparison = compare(
    expectation("x", { v: true, extra: "a" }, { v: true }),
    { v: true, extra: "a" },
    { v: true, extra: "b" },
  );
  assert.equal(comparison.satisfied, false);
  const unexpected = comparison.differences.find(
    (difference) => difference.kind === "unexpected-difference",
  );
  assert.ok(unexpected, "the difference nobody described was not reported");
  assert.equal(unexpected?.name, "extra");
});

test("an expectation that says 'the same' but names different values is reported", () => {
  // The table would be contradicting itself. The gate cannot tell which
  // half is wrong, so it says so.
  const comparison = compare(
    expectation("x", { v: true }, { v: false }, true),
    { v: true },
    { v: false },
  );
  assert.equal(comparison.satisfied, false);
  const unexpected = comparison.differences.find(
    (difference) => difference.kind === "unexpected-difference",
  );
  assert.ok(unexpected, "the contradiction was not reported");
});

// ---------------------------------------------------------------------------
// The platform is part of the expectation.
// ---------------------------------------------------------------------------

test("the expectation that applies is the one for the platform", () => {
  // Bun's `--watch` restart is the case that needs this: on POSIX it
  // replaces the running process (the same process id), and on Windows
  // it cannot — there is no `execve` there — so it starts a new one.
  // The measurement is the same question on both platforms; the answer
  // is not the same.
  const watch = CAPABILITY_EXPECTATIONS.find(
    (entry) => entry.capability === "watch",
  );
  assert.ok(watch, "the watch expectation is missing");
  const posix = expectationForPlatform(watch, "linux");
  const windows = expectationForPlatform(watch, "win32");
  assert.equal(
    posix.bun.find((value) => value.name === "restartedInANewProcess")?.value,
    false,
    "on POSIX Bun keeps the process",
  );
  assert.equal(
    windows.bun.find((value) => value.name === "restartedInANewProcess")?.value,
    true,
    "on Windows Bun cannot, so it starts a new one",
  );
  // The two runtimes differ on POSIX and agree on Windows.
  assert.equal(posix.sameAcrossRuntimes, false);
  assert.equal(windows.sameAcrossRuntimes, true);
  // Every platform gets an expectation, whether it has one of its own
  // or not.
  assert.equal(
    expectationForPlatform(watch, "darwin").bun.length,
    posix.bun.length,
  );
});

test("a Windows expectation names every value the general one names", () => {
  // The Windows expectation **replaces** the general one. A Windows
  // expectation that forgot a value would read as a value nobody
  // expected — and that is how a missing value stays missing.
  for (const entry of CAPABILITY_EXPECTATIONS) {
    if (!entry.windows) continue;
    for (const runtime of ["node", "bun"] as const) {
      const general = entry[runtime].map((value) => value.name).sort();
      const windows = entry.windows[runtime].map((value) => value.name).sort();
      assert.deepEqual(
        windows,
        general,
        `${entry.capability}/${runtime}: the Windows expectation names a different set of values`,
      );
    }
  }
});

test("the gate compares against the expectation for the platform it ran on", () => {
  // The measurement Windows made: both runtimes restart in a new
  // process. It fails on POSIX, where the expectation says Bun keeps the
  // process, and passes on Windows, where the expectation says so.
  const watch = CAPABILITY_EXPECTATIONS.find(
    (entry) => entry.capability === "watch",
  );
  assert.ok(watch);
  const measurements = [
    measurement("watch", "node", {
      ranAgain: true,
      restartedInANewProcess: true,
      restartedWithTheNewValue: true,
    }),
    measurement("watch", "bun", {
      ranAgain: true,
      restartedInANewProcess: true,
      restartedWithTheNewValue: true,
    }),
  ];
  const onPosix = compareCapabilityMeasurements({
    expectations: [watch],
    measurements,
    platform: "linux",
  });
  assert.equal(
    onPosix.satisfied,
    false,
    "POSIX expects Bun to keep the process",
  );
  const onWindows = compareCapabilityMeasurements({
    expectations: [watch],
    measurements,
    platform: "win32",
  });
  assert.equal(onWindows.satisfied, true, "Windows expects a new process");
  assert.deepEqual(onWindows.differences, []);
});

test("the two runtimes differ about a watched program on Windows too", () => {
  // The difference that made the notification worker outlive its own
  // shutdown under Bun is **not** a POSIX one: Bun's watcher keeps the
  // watched program alive on Windows as well, even though it restarts it
  // in a new process there.
  //
  // What Windows changes is the other half: **a signal cannot be
  // delivered to another process on Windows**, so a watched program never
  // gets to finish a shutdown under either runtime, and neither watcher
  // waits for one.
  const watchExit = CAPABILITY_EXPECTATIONS.find(
    (entry) => entry.capability === "watch-exit",
  );
  assert.ok(watchExit, "the watch-exit expectation is missing");
  const posix = expectationForPlatform(watchExit, "linux");
  const windows = expectationForPlatform(watchExit, "win32");
  assert.equal(
    posix.bun.find((value) => value.name === "endedOnItsOwn")?.value,
    false,
    "on POSIX Bun keeps the program alive",
  );
  assert.equal(
    posix.bun.find((value) => value.name === "waitedForTheProgramToEnd")?.value,
    false,
    "on POSIX Bun replaces the program instead of waiting for it",
  );
  assert.equal(
    windows.bun.find((value) => value.name === "endedOnItsOwn")?.value,
    false,
    "on Windows Bun keeps the program alive too",
  );
  assert.equal(
    windows.node.find((value) => value.name === "waitedForTheProgramToEnd")
      ?.value,
    false,
    "on Windows a signal cannot be delivered, so no shutdown completes",
  );
  assert.equal(
    windows.bun.find((value) => value.name === "waitedForTheProgramToEnd")
      ?.value,
    false,
    "on Windows a signal cannot be delivered, so no shutdown completes",
  );
  // The two runtimes differ on both platforms.
  assert.equal(posix.sameAcrossRuntimes, false);
  assert.equal(windows.sameAcrossRuntimes, false);
});

test("the Windows measurement of a watched program holds on Windows", () => {
  // The measurement Windows made: the program ends when its work is
  // done under Node.js, stays alive under Bun, the watcher runs it again
  // when the source changes, and neither runtime waits for a shutdown
  // that a signal cannot start.
  const watchExit = CAPABILITY_EXPECTATIONS.find(
    (entry) => entry.capability === "watch-exit",
  );
  assert.ok(watchExit);
  const measurements = [
    measurement("watch-exit", "node", {
      ranTheProgram: true,
      endedOnItsOwn: true,
      reloadedAfterTheChange: true,
      waitedForTheProgramToEnd: false,
    }),
    measurement("watch-exit", "bun", {
      ranTheProgram: true,
      endedOnItsOwn: false,
      reloadedAfterTheChange: true,
      waitedForTheProgramToEnd: false,
    }),
  ];
  const onWindows = compareCapabilityMeasurements({
    expectations: [watchExit],
    measurements,
    platform: "win32",
  });
  assert.equal(onWindows.satisfied, true);
  assert.deepEqual(onWindows.differences, []);
  // And the same measurement fails on POSIX, where Node's watcher does
  // wait for the program to finish.
  const onPosix = compareCapabilityMeasurements({
    expectations: [watchExit],
    measurements,
    platform: "linux",
  });
  assert.equal(onPosix.satisfied, false);
});

// ---------------------------------------------------------------------------
// The table itself.
// ---------------------------------------------------------------------------

test("every expectation in the table names both runtimes", () => {
  for (const entry of CAPABILITY_EXPECTATIONS) {
    assert.ok(
      entry.node.length > 0,
      `${entry.capability} expects nothing of Node`,
    );
    assert.ok(
      entry.bun.length > 0,
      `${entry.capability} expects nothing of Bun`,
    );
    assert.ok(entry.remedy.length > 0, `${entry.capability} has no remedy`);
    assert.ok(entry.evidence.length > 0, `${entry.capability} has no evidence`);
  }
});

test("no two expectations measure the same capability", () => {
  const seen = new Set<string>();
  for (const entry of CAPABILITY_EXPECTATIONS) {
    assert.equal(
      seen.has(entry.capability),
      false,
      `"${entry.capability}" is expected twice`,
    );
    seen.add(entry.capability);
  }
});

test("both runtimes are expected to measure the same values", () => {
  // A value named for one runtime only is a value the other runtime is
  // not checked on, which is exactly the hole the cross-runtime check
  // has to cover.
  for (const entry of CAPABILITY_EXPECTATIONS) {
    const node = entry.node.map((value) => value.name).sort();
    const bun = entry.bun.map((value) => value.name).sort();
    assert.deepEqual(
      bun,
      node,
      `"${entry.capability}" names different values for the two runtimes`,
    );
  }
});

test("an expectation that says 'the same' names the same values for both runtimes", () => {
  for (const entry of CAPABILITY_EXPECTATIONS) {
    if (!entry.sameAcrossRuntimes) continue;
    for (const nodeValue of entry.node) {
      const bunValue = entry.bun.find((value) => value.name === nodeValue.name);
      assert.ok(
        bunValue,
        `${entry.capability} has no Bun value for ${nodeValue.name}`,
      );
      assert.equal(
        bunValue?.value,
        nodeValue.value,
        `${entry.capability} says the runtimes agree but expects ${nodeValue.name} to differ`,
      );
    }
  }
});

test("the table has at least one capability that says the runtimes agree", () => {
  // A table where nothing says "the same" cannot catch a difference
  // nobody wrote down, because the check is switched off for every
  // capability.
  const same = CAPABILITY_EXPECTATIONS.filter(
    (entry) => entry.sameAcrossRuntimes,
  );
  assert.ok(
    same.length > 0,
    "no capability says the two runtimes behave the same",
  );
});

test("a value is described by its kind, not only by its text", () => {
  assert.equal(describeValue(null), "null");
  assert.equal(describeValue("text"), '"text"');
  assert.equal(describeValue(42), "42");
  assert.equal(describeValue(true), "true");
  // A string and a number are different values even when they read the
  // same, so the text says which one it is.
  assert.notEqual(describeValue("42"), describeValue(42));
});

test("the type of a value is named, so a type change is visible", () => {
  assert.equal(valueType(null), "null");
  assert.equal(valueType("text"), "string");
  assert.equal(valueType(42), "number");
  assert.equal(valueType(true), "boolean");
  assert.notEqual(valueType("42"), valueType(42));
});

test("the difference a reader sees says which kind it is", () => {
  const comparison = compare(
    expectation("x", { v: true }, { v: true }),
    {
      v: "true",
    },
    { v: "true" },
  );
  const difference = comparison.differences[0] as CapabilityDifference;
  assert.equal(difference.kind, "type-mismatch");
  assert.match(difference.message, /string/);
  assert.match(difference.message, /boolean/);
});
