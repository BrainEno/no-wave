/**
 * The gate: the comparison between what the runtimes do and what the
 * repository says they do.
 *
 * The gate is the part that can **fail**, so it is checked against
 * measurements it is given rather than against the two runtimes: a
 * comparison that never reports a difference is a comparison that is not
 * looking.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  compareCapabilityMeasurements,
  describeValue,
  type CapabilityDifference,
} from "./capability-gate.ts";
import {
  CAPABILITY_EXPECTATIONS,
  type CapabilityExpectation,
} from "./capability-expectations.ts";
import type { ProbeObservation } from "./capability-probes.ts";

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
function observation(
  capability: string,
  runtime: "node" | "bun",
  values: Readonly<Record<string, string | number | boolean | null>>,
): ProbeObservation {
  return { capability, runtime, values };
}

test("a measurement that matches the expectation is not a difference", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("watch", { ranAgain: true }, { ranAgain: true }),
    ],
    observations: [
      observation("watch", "node", { ranAgain: true }),
      observation("watch", "bun", { ranAgain: true }),
    ],
  });
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.satisfied, true);
});

test("a measurement that does not match the expectation is a difference", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("watch", { ranAgain: true }, { ranAgain: true }),
    ],
    observations: [
      observation("watch", "node", { ranAgain: true }),
      observation("watch", "bun", { ranAgain: false }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 1);
  const difference = comparison.differences[0] as CapabilityDifference;
  assert.equal(difference.capability, "watch");
  assert.equal(difference.runtime, "bun");
  assert.equal(difference.name, "ranAgain");
  assert.equal(difference.expected, true);
  assert.equal(difference.actual, false);
  assert.equal(difference.kind, "expected-value");
});

test("a difference nobody planned for is reported as one", () => {
  // The expectation says the two runtimes agree, and the expectation
  // matches what Node did — so the only thing wrong is that Bun did
  // something else. That is the difference nobody planned for.
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("watch", { ranAgain: true }, { ranAgain: true }, true),
    ],
    observations: [
      observation("watch", "node", { ranAgain: true }),
      observation("watch", "bun", { ranAgain: false }),
    ],
  });
  assert.equal(comparison.satisfied, false);
  const kinds = comparison.differences.map((entry) => entry.kind);
  assert.ok(
    kinds.includes("unexpected-difference"),
    `no unexpected difference was reported (${kinds.join(", ")})`,
  );
  const unexpected = comparison.differences.find(
    (entry) => entry.kind === "unexpected-difference",
  ) as CapabilityDifference;
  assert.equal(unexpected.runtime, "both");
  assert.equal(unexpected.name, "ranAgain");
  assert.equal(unexpected.expected, true);
  assert.equal(unexpected.actual, false);
});

test("a difference the expectation allows is not reported", () => {
  // The expectation says the two runtimes differ, so a difference is not
  // a surprise and must not be reported as one.
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("watch", { ranAgain: true }, { ranAgain: false }, false),
    ],
    observations: [
      observation("watch", "node", { ranAgain: true }),
      observation("watch", "bun", { ranAgain: false }),
    ],
  });
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.satisfied, true);
});

test("a capability that could not be measured is not a difference", () => {
  // "We could not check this here" must never look like "this is fine",
  // and it must never look like a failure either.
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("sqlite-close", { closed: "yes" }, { closed: "yes" }),
    ],
    observations: [],
    unmeasurable: [
      { capability: "sqlite-close", reason: "the platform is not Windows" },
    ],
  });
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.satisfied, true);
  assert.equal(comparison.unmeasurable.length, 1);
  assert.ok(!comparison.compared.includes("sqlite-close"));
});

test("a value the expectation does not mention is not compared", () => {
  // A probe may measure more than the expectation needs; refusing to
  // compare would make adding a value a breaking change.
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("watch", { ranAgain: true }, { ranAgain: true }),
    ],
    observations: [
      observation("watch", "node", { ranAgain: true, somethingNew: 42 }),
      observation("watch", "bun", { ranAgain: true, somethingNew: 42 }),
    ],
  });
  assert.deepEqual(comparison.differences, []);
});

test("a value one runtime did not measure is a difference", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("watch", { ranAgain: true }, { ranAgain: true }),
    ],
    observations: [observation("watch", "node", { ranAgain: true })],
  });
  assert.equal(comparison.satisfied, false);
  assert.equal(comparison.differences.length, 1);
});

test("the capabilities that were compared are listed", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [
      expectation("watch", { ranAgain: true }, { ranAgain: true }),
      expectation("sqlite-close", { closed: "yes" }, { closed: "yes" }),
    ],
    observations: [
      observation("watch", "node", { ranAgain: true }),
      observation("watch", "bun", { ranAgain: true }),
    ],
    unmeasurable: [
      { capability: "sqlite-close", reason: "the platform is not Windows" },
    ],
  });
  assert.deepEqual(comparison.compared, ["watch"]);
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

test("every expectation names the values it expects by name", () => {
  for (const entry of CAPABILITY_EXPECTATIONS) {
    for (const wanted of [...entry.node, ...entry.bun]) {
      assert.ok(
        wanted.name.length > 0,
        `${entry.capability} has an expectation with no name`,
      );
    }
  }
});
