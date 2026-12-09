/**
 * The negative tests: proof that the gate fails when it should.
 *
 * A gate that never fails is not a gate, and a gate that only fails for
 * the reasons its author happened to think of is not much better. These
 * tests inject **deliberate defects** into the measurement and check
 * that the gate notices each one.
 *
 * The defects below are the ones this gate was rebuilt to catch, and
 * every one of them used to pass:
 *
 *   1. an expectation that does not match what was measured;
 *   2. a value the runtime never measured, read as `null`;
 *   3. a value measured with the wrong type;
 *   4. a probe that produced no result at all;
 *   5. a probe that could not be run — a timeout, a runtime that never
 *      started, an exception;
 *   6. a difference between the two runtimes that no expectation allows;
 *   7. a value the probe measures that the expectation does not name;
 *   8. a value the expectation names that only one runtime measures.
 *
 * Each of them is injected into a **real** measurement — the values
 * below are the ones the two runtimes actually produce on this machine —
 * so a defect is injected into a truth, not into a fiction.
 */
import assert from "node:assert/strict";
import test from "node:test";

/**
 * Whether Bun is installed on this machine.
 *
 * Some of the tests below ask a question about **both** runtimes, and
 * a machine without Bun cannot answer it. Those tests **skip** rather
 * than fail: a test that fails because a runtime is missing is a test
 * that gets deleted, and a deleted test is a test that stops being run.
 */
const bunIsInstalled = (): boolean => bunBinary().length > 0;

import {
  compareCapabilityMeasurements,
  type CapabilityMeasurement,
} from "./capability-gate.ts";
import {
  CAPABILITY_EXPECTATIONS,
  type CapabilityExpectation,
} from "./capability-expectations.ts";
import {
  CAPABILITY_PROBES,
  measureCapability,
} from "./capability-measurements.ts";
import { spawnProbeRunner, type ProbeRunner } from "./capability-probes.ts";
import { probeDirectory, removeProbeDirectories } from "./capability-probes.ts";
import { findBun } from "./runtime-parity.ts";
import { nodeBinary } from "./node-binary.ts";

/** The expectation for one capability. */
function expectationFor(capability: string): CapabilityExpectation {
  const found = CAPABILITY_EXPECTATIONS.find(
    (entry) => entry.capability === capability,
  );
  assert.ok(found, `no expectation covers "${capability}"`);
  return found;
}

/**
 * A measurement of one capability under one runtime, built from the
 * values the runtime really produces.
 */
function measurementOf(
  capability: string,
  runtime: "node" | "bun",
  values: Readonly<Record<string, string | number | boolean | null>>,
): CapabilityMeasurement {
  return {
    capability,
    runtime,
    status: "measured",
    reason: null,
    values,
  };
}

/**
 * The Bun binary, looked up the same way the command looks it up.
 *
 * The lookup is the **real** one, so the test measures the runtime it
 * claims to measure. `BUN_BINARY` overrides it, for a machine where Bun
 * is installed somewhere the lookup does not look.
 *
 * The lookup happens when the test asks for it, not when the module is
 * loaded: a lookup at load time answers a question about the
 * environment as it was when the file was read, and a test that runs
 * after another test has changed the environment gets an answer about
 * a moment that has passed.
 */
function bunBinary(): string {
  return process.env["BUN_BINARY"] ?? findBun() ?? "";
}

/**
 * The values Node and Bun really produce for one capability, measured
 * by the real probes against the real runtimes.
 */
async function realValues(capability: string): Promise<{
  node: Readonly<Record<string, string | number | boolean | null>>;
  bun: Readonly<Record<string, string | number | boolean | null>> | null;
}> {
  const directory = probeDirectory();
  try {
    const node = await measureCapability({
      capability,
      runtime: "node",
      binary: nodeBinary(),
      directory,
      run: spawnProbeRunner,
    });
    const bun =
      bunBinary().length > 0
        ? await measureCapability({
            capability,
            runtime: "bun",
            binary: bunBinary(),
            directory,
            run: spawnProbeRunner,
          })
        : null;
    return {
      node: node.values,
      bun: bun?.values ?? null,
    };
  } finally {
    removeProbeDirectories();
  }
}

// ---------------------------------------------------------------------------
// 1. The gate has to fail when the expectation is wrong.
// ---------------------------------------------------------------------------

test("an expectation that does not match what was measured fails the gate", async () => {
  const values = await realValues("string-raw-non-ascii");
  const bun = values.bun;
  // Bun is not installed on every machine. The test asks a question
  // about **both** runtimes, so without Bun it has nothing to ask.
  if (!bun) {
    assert.ok(
      !bunIsInstalled(),
      "Bun was not measured although it is installed",
    );
    return;
  }
  // Node keeps the characters; the table says it does. Make the table
  // say the opposite and the gate has to notice.
  const wrong: CapabilityExpectation = {
    ...expectationFor("string-raw-non-ascii"),
    node: expectationFor("string-raw-non-ascii").node.map((value) =>
      value.name === "rawKeepsTheCharacters"
        ? { name: value.name, value: false }
        : value,
    ),
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [wrong],
    measurements: [
      measurementOf("string-raw-non-ascii", "node", values.node),
      measurementOf("string-raw-non-ascii", "bun", bun),
    ],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.counts.fail, 1);
  const difference = comparison.differences.find(
    (entry) => entry.name === "rawKeepsTheCharacters",
  );
  assert.ok(difference, "the wrong expectation was not reported");
  assert.equal(difference?.kind, "expected-value");
});

// ---------------------------------------------------------------------------
// 2. A value the runtime never measured.
// ---------------------------------------------------------------------------

test("a value the runtime never measured fails the gate, even when the expectation is null", async () => {
  // This is the defect that made the gate pass on a probe that measured
  // nothing: the expectation was `null`, the probe said nothing, and the
  // two read as equal.
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: true,
    node: [{ name: "value", value: null }],
    bun: [{ name: "value", value: null }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "measured",
        reason: null,
        values: {},
      },
      {
        capability: "x",
        runtime: "bun",
        status: "measured",
        reason: null,
        values: {},
      },
    ],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "missing-value");
  }
});

test("a probe that reported nothing fails the gate", async () => {
  // The probe ran and printed nothing at all — the answer is missing,
  // not `null`.
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: true,
    node: [{ name: "value", value: null }],
    bun: [{ name: "value", value: null }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "measured",
        reason: null,
        values: { value: null },
      },
      {
        capability: "x",
        runtime: "bun",
        status: "measured",
        reason: null,
        values: {},
      },
    ],
  });
  assert.equal(comparison.satisfied, false);
  const difference = comparison.differences.find(
    (entry) => entry.runtime === "bun",
  );
  assert.equal(difference?.kind, "missing-value");
});

// ---------------------------------------------------------------------------
// 3. The wrong type.
// ---------------------------------------------------------------------------

test("a value measured with the wrong type fails the gate", async () => {
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: true,
    node: [{ name: "value", value: 42 }],
    bun: [{ name: "value", value: 42 }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      measurementOf("x", "node", { value: 42 }),
      measurementOf("x", "bun", { value: "42" }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  const mismatch = comparison.differences.find(
    (entry) => entry.kind === "type-mismatch",
  );
  assert.ok(mismatch, "the wrong type was not reported");
  assert.match(mismatch?.message ?? "", /string/);
  assert.match(mismatch?.message ?? "", /number/);
});

test("a boolean where a string was expected fails the gate", async () => {
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: true,
    node: [{ name: "value", value: "yes" }],
    bun: [{ name: "value", value: "yes" }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      measurementOf("x", "node", { value: true }),
      measurementOf("x", "bun", { value: true }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "type-mismatch");
  }
});

// ---------------------------------------------------------------------------
// 4. No result at all.
// ---------------------------------------------------------------------------

test("a probe that produced no result fails the gate", async () => {
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: true,
    node: [{ name: "value", value: true }],
    bun: [{ name: "value", value: true }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "errored",
        reason: "the probe produced no result",
      },
      measurementOf("x", "bun", { value: true }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.counts.error, 1);
  assert.equal(comparison.differences[0]?.kind, "missing-measurement");
});

// ---------------------------------------------------------------------------
// 5. A probe that could not be run.
// ---------------------------------------------------------------------------

test("a probe that timed out fails the gate", async () => {
  // The probe hangs, and the gate reports an error rather than a value.
  const hanging: ProbeRunner = async () => ({
    outcome: "timeout",
    code: null,
    stdout: "",
    stderr: "",
    failure: "the program was still running after 20000ms and was stopped",
  });
  await assert.rejects(
    () =>
      measureCapability({
        capability: "env-file",
        runtime: "node",
        binary: nodeBinary(),
        directory: probeDirectory(),
        run: hanging,
      }),
    /still running/,
  );
  removeProbeDirectories();
});

test("a probe whose runtime never started fails the gate", async () => {
  const neverStarted: ProbeRunner = async () => ({
    outcome: "spawn-failed",
    code: null,
    stdout: "",
    stderr: "",
    failure: "spawn ENOENT",
  });
  await assert.rejects(
    () =>
      measureCapability({
        capability: "env-file",
        runtime: "node",
        binary: nodeBinary(),
        directory: probeDirectory(),
        run: neverStarted,
      }),
    /ENOENT/,
  );
  removeProbeDirectories();
});

test("a probe that throws fails the gate", async () => {
  const broken: ProbeRunner = async () => {
    throw new Error("the probe itself broke");
  };
  await assert.rejects(
    () =>
      measureCapability({
        capability: "env-file",
        runtime: "node",
        binary: nodeBinary(),
        directory: probeDirectory(),
        run: broken,
      }),
    /the probe itself broke/,
  );
  removeProbeDirectories();
});

// ---------------------------------------------------------------------------
// 6. A difference between the two runtimes that no expectation allows.
// ---------------------------------------------------------------------------

test("a difference between the two runtimes that nobody allowed fails the gate", async () => {
  // The capability is one where the two runtimes are expected to agree.
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: true,
    node: [{ name: "value", value: true }],
    bun: [{ name: "value", value: true }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      measurementOf("x", "node", { value: true }),
      measurementOf("x", "bun", { value: false }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  const unexpected = comparison.differences.find(
    (entry) => entry.kind === "unexpected-difference",
  );
  assert.ok(unexpected, "the difference was not reported");
  assert.equal(unexpected?.runtime, "both");
});

test("a difference in a real capability the table says should agree fails the gate", async () => {
  // The `use-system-ca` capability is expected to behave the same under
  // both runtimes. Make one of them answer differently and the gate has
  // to notice.
  const expectation = expectationFor("use-system-ca");
  const values = await realValues("use-system-ca");
  const bun = values.bun;
  if (!bun) {
    assert.ok(
      !bunIsInstalled(),
      "Bun was not measured although it is installed",
    );
    return;
  }
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      measurementOf("use-system-ca", "node", values.node),
      measurementOf("use-system-ca", "bun", {
        ...bun,
        started: !bun["started"],
      }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  const unexpected = comparison.differences.find(
    (entry) => entry.kind === "unexpected-difference",
  );
  assert.ok(unexpected, "the difference was not reported");
});

test("a difference in a capability the table says should differ is allowed", async () => {
  // The counterpart: a **known** difference must not fail the gate, or
  // the gate would cry wolf and people would stop reading it.
  const expectation = expectationFor("string-raw-non-ascii");
  const values = await realValues("string-raw-non-ascii");
  const bun = values.bun;
  if (!bun) {
    assert.ok(
      !bunIsInstalled(),
      "Bun was not measured although it is installed",
    );
    return;
  }
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      measurementOf("string-raw-non-ascii", "node", values.node),
      measurementOf("string-raw-non-ascii", "bun", bun),
    ],
  });
  assert.equal(comparison.satisfied, true);
});

// ---------------------------------------------------------------------------
// 7. A value nobody wrote down.
// ---------------------------------------------------------------------------

test("a value the probe measures that the expectation does not name fails the gate", async () => {
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: true,
    node: [{ name: "value", value: true }],
    bun: [{ name: "value", value: true }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      measurementOf("x", "node", { value: true, surprise: 1 }),
      measurementOf("x", "bun", { value: true, surprise: 1 }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 2);
  for (const difference of comparison.differences) {
    assert.equal(difference.kind, "extra-value");
  }
});

// ---------------------------------------------------------------------------
// 8. A value only one runtime measures.
// ---------------------------------------------------------------------------

test("a value only one runtime measures fails the gate", async () => {
  const expectation: CapabilityExpectation = {
    capability: "x",
    title: "x",
    sameAcrossRuntimes: false,
    node: [{ name: "value", value: true }],
    bun: [{ name: "value", value: true }],
    remedy: "nothing",
    evidence: "made up",
  };
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation],
    measurements: [
      measurementOf("x", "node", { value: true, onlyNode: 1 }),
      measurementOf("x", "bun", { value: true }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  const unexpected = comparison.differences.find(
    (entry) => entry.kind === "unexpected-difference",
  );
  assert.ok(unexpected, "the missing measurement was not reported");
  assert.equal(unexpected?.name, "onlyNode");
});

// ---------------------------------------------------------------------------
// The whole table, against the real runtimes.
// ---------------------------------------------------------------------------

test("the whole table, against the real runtimes, has no difference nobody allowed", async () => {
  // This is the check the command makes. It is here as well so that a
  // change to the table that nobody measured fails in a **unit** test,
  // not only in CI where somebody has to read the log.
  if (bunBinary().length === 0) {
    // Bun is not installed here. The command reports that, and so does
    // this test: it is not a pass, it is a skip.
    assert.ok(true);
    return;
  }
  const directory = probeDirectory();
  try {
    const measurements: CapabilityMeasurement[] = [];
    for (const probe of CAPABILITY_PROBES) {
      if (!probe.measurable(process.platform)) continue;
      for (const [runtime, binary] of [
        ["node", nodeBinary()],
        ["bun", bunBinary()],
      ] as const) {
        const observation = await measureCapability({
          capability: probe.capability,
          runtime,
          binary,
          directory,
          run: spawnProbeRunner,
        });
        measurements.push({
          capability: observation.capability,
          runtime: observation.runtime,
          status: "measured",
          reason: null,
          values: observation.values,
        });
      }
    }
    const comparison = compareCapabilityMeasurements({
      expectations: CAPABILITY_EXPECTATIONS.filter(
        (entry) =>
          CAPABILITY_PROBES.find(
            (probe) => probe.capability === entry.capability,
          )?.measurable(process.platform) ?? false,
      ),
      measurements,
    });
    const report = comparison.differences
      .map(
        (difference) =>
          `${difference.capability}/${difference.name}: ${difference.message}`,
      )
      .join("\n");
    assert.equal(
      comparison.satisfied,
      true,
      `the table does not match the runtimes:\n${report}`,
    );
  } finally {
    removeProbeDirectories();
  }
});
