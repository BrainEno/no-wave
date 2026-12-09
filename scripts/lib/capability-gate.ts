/**
 * The comparison: what the runtimes do, against what we said they do.
 *
 * This module holds the comparison itself, so that it can be tested
 * without two runtimes. `scripts/runtime-capabilities.ts` is the command
 * that runs it.
 *
 * **What a difference means.** A difference between the measurement and
 * the expectation is one of two things, and the gate cannot tell them apart
 * on its own:
 *
 *   - the **expectation** is out of date — the runtime changed, or the
 *     repository's understanding of it was never right; or
 *   - the **repository** has a new defect — the runtime changed in a way
 *     the remedy does not cover.
 *
 * Both are worth a red light, and both are fixed by a person deciding which
 * one it is. What the gate does **not** do is rewrite the expectation by
 * itself: a gate that updates its own expectations cannot fail, and a gate
 * that cannot fail is not a gate.
 *
 * **Four states, and a skipped check is not a passed check.** A
 * capability can be:
 *
 *   - **pass** — it was measured under both runtimes and every value
 *     matched;
 *   - **fail** — it was measured and something did not match;
 *   - **skip** — this platform cannot measure it at all, so the question
 *     was never asked;
 *   - **error** — the measurement could not be made: the probe threw, the
 *     runtime hung, or the runtime never started.
 *
 * The last two are the ones a gate usually gets wrong. A skipped check
 * that is reported as a pass says "we checked" when nobody checked; an
 * error that is turned into a value says "the runtime answered" when it
 * did not. Neither is allowed here: a value that is **missing** is
 * reported as missing, and a value of the **wrong type** is reported as
 * the wrong type, and neither of them is quietly read as `null`.
 *
 * **The gate also checks the two runtimes against each other.** An
 * expectation may say the two runtimes behave the **same**. Then a
 * difference between them is a difference nobody planned for, and it is
 * reported with the same weight as a difference from the expectation. The
 * check is not limited to the values the expectation names: a value that
 * one runtime measures and the other does not, or that the two measure
 * with different types, is a difference too.
 */
import {
  expectationForPlatform,
  type CapabilityExpectation,
  type ExpectedValue,
  type PlatformExpectation,
} from "./capability-expectations.ts";
import type { ProbeValue } from "./capability-probes.ts";
import type { RuntimeId } from "./runtime-target.ts";

/** How one capability came out. */
export type CapabilityStatus = "pass" | "fail" | "skip" | "error";

/** What kind of difference it is. */
export type CapabilityDifferenceKind =
  /** A measured value did not match the expected one. */
  | "expected-value"
  /** The two runtimes were expected to agree, and did not. */
  | "unexpected-difference"
  /** A value the expectation names was not measured. */
  | "missing-value"
  /** A value was measured that the expectation does not name. */
  | "extra-value"
  /** The two runtimes measured the same value with different types. */
  | "type-mismatch"
  /** The capability was measured under one runtime but not the other. */
  | "missing-measurement";

/** One thing that did not match. */
export type CapabilityDifference = {
  /** The capability. */
  readonly capability: string;
  /** What kind of difference it is. */
  readonly kind: CapabilityDifferenceKind;
  /** The runtime the difference was found under. */
  readonly runtime: RuntimeId | "both";
  /** The measured value's name. */
  readonly name: string;
  /** What was expected. */
  readonly expected: ProbeValue;
  /** What was measured. */
  readonly actual: ProbeValue;
  /** A sentence saying what this means. */
  readonly message: string;
};

/**
 * One runtime's answer about one capability.
 *
 * A measurement that was never made has no values at all, and says so
 * with its `status` — it does not carry an empty map that would compare
 * as "everything matched".
 */
export type CapabilityMeasurement = {
  /** The capability. */
  readonly capability: string;
  /** Which runtime produced it. */
  readonly runtime: RuntimeId;
  /** How the measurement went. */
  readonly status: "measured" | "skipped" | "errored";
  /** Why it was skipped or errored. */
  readonly reason: string | null;
  /** The measured values, when the measurement was made. */
  readonly values?: Readonly<Record<string, ProbeValue>>;
  /** Facts recorded but not compared. */
  readonly diagnostics?: Readonly<Record<string, ProbeValue>>;
};

/** How one capability came out, and what the gate found. */
export type CapabilityOutcome = {
  /** The capability. */
  readonly capability: string;
  /** How it came out. */
  readonly status: CapabilityStatus;
  /** Why it was skipped or errored. */
  readonly reason: string | null;
  /** The differences that were found in it. */
  readonly differences: readonly CapabilityDifference[];
};

/** What the comparison found. */
export type CapabilityComparison = {
  /** How every capability came out. */
  readonly outcomes: readonly CapabilityOutcome[];
  /** Everything that did not match. */
  readonly differences: readonly CapabilityDifference[];
  /** How many capabilities came out each way. */
  readonly counts: Readonly<Record<CapabilityStatus, number>>;
  /**
   * Whether every capability that was measured matched.
   *
   * A **skipped** capability does not make this false — it was never
   * checked, and there is nothing to fail — but the report says how many
   * were skipped, so "everything passed" can never be read out of a run
   * that did not check everything.
   */
  readonly satisfied: boolean;
};

/**
 * The text of one value, in a form a message can carry.
 *
 * A string and a number are different values even when they read the
 * same, so the text says which it is.
 */
export function describeValue(value: ProbeValue): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

/**
 * The kind of a value, in a form a message can carry.
 */
export function describeType(value: ProbeValue): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * The name of a value's type.
 *
 * The two runtimes have to agree on the **kind** of a value even when
 * they are allowed to disagree on its content: a runtime that answered
 * `true` where the other answered `"true"` has changed the shape of its
 * answer, and that is a difference nobody planned for.
 */
export function valueType(value: ProbeValue): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * Whether two values disagree in their **type** rather than in their
 * content.
 *
 * `null` is a **value**, not a type of its own: a runtime that answered
 * `null` where another answered `false` has not answered a different
 * kind of question, it has answered the question differently. Only a
 * genuine kind difference — a string where a number was expected —
 * counts as a type mismatch.
 */
export function typesDisagree(left: ProbeValue, right: ProbeValue): boolean {
  const leftType = valueType(left);
  const rightType = valueType(right);
  if (leftType === rightType) return false;
  return leftType !== "null" && rightType !== "null";
}

/**
 * Compare one measured value against one expected value.
 *
 * The three ways a measurement can fail to match are kept apart:
 *
 *   - the value is **missing** — the probe did not measure it;
 *   - the value has the **wrong type** — it was measured, but not as the
 *     kind of thing the expectation talks about;
 *   - the value has the **right type** and a different content.
 *
 * A missing value is never read as `null`, and a `null` is never read as
 * a missing value. They look the same in JavaScript and they mean
 * different things: one is "the runtime said null", the other is "the
 * runtime never said".
 */
function compareValue(input: {
  readonly capability: string;
  readonly runtime: RuntimeId;
  readonly name: string;
  readonly expected: ExpectedValue;
  readonly actual: ProbeValue | undefined;
}): CapabilityDifference | null {
  if (input.actual === undefined) {
    return {
      capability: input.capability,
      kind: "missing-value",
      runtime: input.runtime,
      name: input.name,
      expected: input.expected.value,
      actual: null,
      message:
        `${input.runtime} did not measure "${input.name}" at all, ` +
        `so the expectation of ${describeValue(input.expected.value)} could not be checked.`,
    };
  }
  const actual = input.actual;
  if (typesDisagree(actual, input.expected.value)) {
    return {
      capability: input.capability,
      kind: "type-mismatch",
      runtime: input.runtime,
      name: input.name,
      expected: input.expected.value,
      actual,
      message:
        `${input.runtime} measured "${input.name}" as ${describeType(actual)}, ` +
        `but the expectation is ${describeType(input.expected.value)}.`,
    };
  }
  if (input.expected.value === actual) return null;
  return {
    capability: input.capability,
    kind: "expected-value",
    runtime: input.runtime,
    name: input.name,
    expected: input.expected.value,
    actual,
    message:
      `${input.runtime} was expected to produce ${describeValue(input.expected.value)} ` +
      `for "${input.name}", and produced ${describeValue(actual)}.`,
  };
}

/**
 * The values one runtime measured, and the values it was expected to
 * produce.
 */
function expectedNames(
  expectation: CapabilityExpectation,
  runtime: RuntimeId,
): readonly string[] {
  return expectation[runtime].map((value) => value.name);
}

/**
 * Whether the two runtimes are **allowed** to differ on a value.
 *
 * A difference is allowed exactly where the expectation names the value
 * for both runtimes with **different** expected values: that is how the
 * table says "this is a known difference, and here it is".
 *
 * Everything else is a difference nobody planned for:
 *
 *   - the expectation says the two runtimes behave the **same** — then
 *     nothing is allowed to differ;
 *   - the value is named for both runtimes with the **same** expected
 *     value — then the two were expected to agree after all;
 *   - the value is named for only one of them — then nobody said what
 *     the other one is allowed to do;
 *   - the value is named for neither — then nobody said anything.
 */
function allowedToDiffer(
  expectation: PlatformExpectation,
  name: string,
): boolean {
  if (expectation.sameAcrossRuntimes) return false;
  const nodeValue = expectation.node.find((value) => value.name === name);
  const bunValue = expectation.bun.find((value) => value.name === name);
  if (!nodeValue || !bunValue) return false;
  return nodeValue.value !== bunValue.value;
}

/**
 * Compare the two runtimes against each other.
 *
 * This is the check that catches a difference **nobody wrote down**. It
 * has three parts, and all three are checked for every capability:
 *
 *   - the two runtimes measured the **same set** of values. A value one
 *     runtime measures and the other does not is a difference, because
 *     one of them changed shape;
 *   - the two runtimes measured those values with the **same type**;
 *   - the two runtimes produced the **same value**, unless the
 *     expectation allows them to differ on that value.
 *
 * The last part is what needs the expectation: a capability whose
 * expectation names different values for the two runtimes is a **known**
 * difference, and saying so is the whole point of the table. Everything
 * else is a difference nobody planned for.
 */
function compareAcrossRuntimes(input: {
  readonly expectation: PlatformExpectation;
  readonly node: CapabilityMeasurement | undefined;
  readonly bun: CapabilityMeasurement | undefined;
}): CapabilityDifference[] {
  const { expectation, node, bun } = input;
  if (!node || !bun) return [];
  if (node.status !== "measured" || bun.status !== "measured") return [];
  const nodeValues = node.values ?? {};
  const bunValues = bun.values ?? {};
  const differences: CapabilityDifference[] = [];
  const names = new Set([
    ...Object.keys(nodeValues),
    ...Object.keys(bunValues),
  ]);
  for (const name of names) {
    const left = nodeValues[name];
    const right = bunValues[name];
    // A value only one of them measured.
    if (left === undefined || right === undefined) {
      const measuredBy = left === undefined ? "Bun" : "Node.js";
      const measuredUnder = left === undefined ? "bun" : "node";
      differences.push({
        capability: expectation.capability,
        kind: "unexpected-difference",
        runtime: "both",
        name,
        expected: left ?? null,
        actual: right ?? null,
        message:
          `Node.js and Bun were expected to measure the same values, but ` +
          `"${name}" was measured under ${measuredUnder} only. ` +
          `${measuredBy} did not measure it.`,
      });
      continue;
    }
    if (left === right) continue;
    // The expectation allows them to differ on this value: the table says
    // so, and the table is where a known difference is written down.
    // This is checked **before** the type comparison, because an
    // expectation that names a boolean for one runtime and a string for
    // the other allows them to differ in kind as well as in content.
    if (allowedToDiffer(expectation, name)) continue;
    // The same value, measured with different kinds.
    if (typesDisagree(left, right)) {
      differences.push({
        capability: expectation.capability,
        kind: "type-mismatch",
        runtime: "both",
        name,
        expected: left,
        actual: right,
        message:
          `Node.js and Bun measured "${name}" with different types: ` +
          `${describeType(left)} under Node.js, ${describeType(right)} under Bun.`,
      });
      continue;
    }
    // The values differ and nobody said they may.
    differences.push({
      capability: expectation.capability,
      kind: "unexpected-difference",
      runtime: "both",
      name,
      expected: left,
      actual: right,
      message:
        `The two runtimes differ on "${name}", which no expectation says ` +
        `they are allowed to differ on: ${describeValue(left)} under Node.js, ` +
        `${describeValue(right)} under Bun.`,
    });
  }
  return differences;
}

/**
 * The differences found in one runtime's measurement of one capability.
 */
function compareRuntime(input: {
  readonly expectation: PlatformExpectation;
  readonly measurement: CapabilityMeasurement;
}): CapabilityDifference[] {
  const { expectation, measurement } = input;
  const differences: CapabilityDifference[] = [];
  const expected = expectation[measurement.runtime];
  const values = measurement.values ?? {};
  for (const wanted of expected) {
    const difference = compareValue({
      capability: expectation.capability,
      runtime: measurement.runtime,
      name: wanted.name,
      expected: wanted,
      actual: values[wanted.name],
    });
    if (difference) differences.push(difference);
  }
  // A value the probe measured that the expectation does not name. The
  // expectation is the record of what the runtimes do; a value nobody
  // wrote down is a claim nobody is checking.
  const named = new Set(expected.map((value) => value.name));
  for (const name of Object.keys(values)) {
    if (named.has(name)) continue;
    differences.push({
      capability: expectation.capability,
      kind: "extra-value",
      runtime: measurement.runtime,
      name,
      expected: null,
      actual: values[name] ?? null,
      message:
        `${measurement.runtime} measured "${name}", which the expectation does not name. ` +
        `Either the expectation is out of date, or the probe measures more than the table records.`,
    });
  }
  return differences;
}

/**
 * How a capability's two runtimes combine into one status.
 *
 * A capability that was not checked everywhere is **not** a pass: the
 * whole point of the four states is that "we could not check this here"
 * never reads like "this is fine".
 */
function combineStatuses(
  statuses: readonly CapabilityMeasurement["status"][],
): CapabilityStatus {
  if (statuses.some((status) => status === "errored")) return "error";
  if (statuses.some((status) => status === "measured")) {
    // Every runtime that was measured has to have been measured for the
    // capability to count as a pass.
    if (
      statuses.length > 0 &&
      statuses.every((status) => status === "measured")
    ) {
      return "pass";
    }
    return "skip";
  }
  return "skip";
}

/**
 * Compare the measurements against the expectations.
 *
 * A capability that could not be measured on this platform is reported as
 * **skipped**: "we could not check this here" is neither a pass nor a
 * failure, and it must not look like either.
 */
export function compareCapabilityMeasurements(input: {
  readonly expectations: readonly CapabilityExpectation[];
  readonly measurements: readonly CapabilityMeasurement[];
  /**
   * The platform the measurement was made on.
   *
   * A runtime's answer is not the same everywhere — Bun's `--watch`
   * restart keeps the process on POSIX and cannot on Windows — so the
   * expectation that applies is the one for **this** platform. The
   * platform is a parameter so that both answers can be tested on
   * either machine.
   */
  readonly platform?: NodeJS.Platform;
}): CapabilityComparison {
  const platform = input.platform ?? process.platform;
  const differences: CapabilityDifference[] = [];
  const outcomes: CapabilityOutcome[] = [];
  for (const capabilityExpectation of input.expectations) {
    const expectation = expectationForPlatform(capabilityExpectation, platform);
    const measurements = input.measurements.filter(
      (measurement) => measurement.capability === expectation.capability,
    );
    const node = measurements.find(
      (measurement) => measurement.runtime === "node",
    );
    const bun = measurements.find(
      (measurement) => measurement.runtime === "bun",
    );
    const found: CapabilityDifference[] = [];
    // Every runtime the expectation covers has to have answered.
    for (const [runtime, measurement] of [
      ["node", node],
      ["bun", bun],
    ] as const) {
      if (!measurement) {
        found.push({
          capability: expectation.capability,
          kind: "missing-measurement",
          runtime,
          name: "measurement",
          expected: "a measurement",
          actual: null,
          message:
            `There is no measurement of "${expectation.capability}" under ${runtime}, ` +
            `so nothing could be checked.`,
        });
        continue;
      }
      if (measurement.status === "errored") {
        found.push({
          capability: expectation.capability,
          kind: "missing-measurement",
          runtime,
          name: "measurement",
          expected: "a measurement",
          actual: null,
          message:
            `The measurement of "${expectation.capability}" under ${runtime} failed: ` +
            `${measurement.reason ?? "unknown reason"}.`,
        });
        continue;
      }
      if (measurement.status === "skipped") continue;
      found.push(...compareRuntime({ expectation, measurement }));
    }
    found.push(...compareAcrossRuntimes({ expectation, node, bun }));
    const statuses = [node?.status ?? "errored", bun?.status ?? "errored"];
    const status = combineStatuses(statuses);
    const reason =
      status === "error"
        ? (node?.reason ?? bun?.reason ?? "the measurement could not be made")
        : status === "skip"
          ? (node?.reason ?? bun?.reason ?? "this platform cannot measure it")
          : null;
    outcomes.push({
      capability: expectation.capability,
      status,
      reason,
      differences: found,
    });
    differences.push(...found);
  }
  const counts: Record<CapabilityStatus, number> = {
    pass: 0,
    fail: 0,
    skip: 0,
    error: 0,
  };
  for (const outcome of outcomes) {
    const status: CapabilityStatus =
      outcome.status === "pass" && outcome.differences.length > 0
        ? "fail"
        : outcome.status;
    counts[status] += 1;
    if (status !== outcome.status) {
      outcomes[outcomes.indexOf(outcome)] = { ...outcome, status };
    }
  }
  return {
    outcomes,
    differences,
    counts,
    satisfied: counts.fail === 0 && counts.error === 0,
  };
}
