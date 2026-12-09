/**
 * The comparison: what the runtimes do, against what we said they do.
 *
 * This module holds the comparison itself, so that it can be tested
 * without two runtimes. `scripts/runtime-capabilities.ts` is the command
 * that runs it.
 *
 * **What a difference means.** A difference between the measurement and the
 * expectation is one of two things, and the gate cannot tell them apart on
 * its own:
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
 * **What the gate also checks.** An expectation may say the two runtimes
 * behave the **same**. Then a difference between them is a difference
 * nobody planned for, and it is reported with the same weight as a
 * difference from the expectation.
 */
import type {
  CapabilityExpectation,
  ExpectedValue,
} from "./capability-expectations.ts";
import type { ProbeObservation } from "./capability-probes.ts";
import type { RuntimeId } from "./runtime-target.ts";

/** One thing that did not match. */
export type CapabilityDifference = {
  /** The capability. */
  readonly capability: string;
  /** What kind of difference it is. */
  readonly kind:
    "expected-value" | "unexpected-difference" | "missing-measurement";
  /** The runtime the difference was found under. */
  readonly runtime: RuntimeId | "both";
  /** The measured value's name. */
  readonly name: string;
  /** What was expected. */
  readonly expected: string | number | boolean | null;
  /** What was measured. */
  readonly actual: string | number | boolean | null;
  /** A sentence saying what this means. */
  readonly message: string;
};

/** What the comparison found. */
export type CapabilityComparison = {
  /** The capabilities that were compared. */
  readonly compared: readonly string[];
  /** The capabilities that could not be measured on this platform. */
  readonly unmeasurable: readonly {
    readonly capability: string;
    readonly reason: string;
  }[];
  /** Everything that did not match. */
  readonly differences: readonly CapabilityDifference[];
  /** Whether the measurement agrees with the expectation everywhere. */
  readonly satisfied: boolean;
};

/**
 * The text of one value, in a form a message can carry.
 *
 * A string and a number are different values even when they read the
 * same, so the text says which it is.
 */
export function describeValue(value: string | number | boolean | null): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

/**
 * Compare one measured value against one expected value.
 *
 * A value the expectation does not mention is not a difference: the
 * measurement may carry more than the expectation needs, and refusing to
 * compare would make adding a probe's value a breaking change.
 */
function compareValue(input: {
  readonly capability: string;
  readonly runtime: RuntimeId;
  readonly name: string;
  readonly expected: ExpectedValue | undefined;
  readonly actual: string | number | boolean | null | undefined;
}): CapabilityDifference | null {
  if (!input.expected) return null;
  const actual = input.actual ?? null;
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
 * Compare the two runtimes against each other.
 *
 * This is the check that catches a difference **nobody wrote down**: an
 * expectation may say the runtimes agree, and a measurement that says they
 * do not is a difference that has to be explained.
 */
function compareAcrossRuntimes(input: {
  readonly expectation: CapabilityExpectation;
  readonly node: ProbeObservation | undefined;
  readonly bun: ProbeObservation | undefined;
}): CapabilityDifference[] {
  const { expectation, node, bun } = input;
  if (!node || !bun) return [];
  const differences: CapabilityDifference[] = [];
  const names = new Set([
    ...Object.keys(node.values),
    ...Object.keys(bun.values),
  ]);
  for (const name of names) {
    const left = node.values[name] ?? null;
    const right = bun.values[name] ?? null;
    if (left === right) continue;
    if (!expectation.sameAcrossRuntimes) continue;
    differences.push({
      capability: expectation.capability,
      kind: "unexpected-difference",
      runtime: "both",
      name,
      expected: left,
      actual: right,
      message:
        `The two runtimes were expected to agree on "${name}", ` +
        `and do not: ${describeValue(left)} under Node.js, ${describeValue(right)} under Bun.`,
    });
  }
  return differences;
}

/**
 * Compare the measurements against the expectations.
 *
 * A capability that could not be measured is **not** a difference: it is
 * reported separately, so that "we could not check this here" never looks
 * like "this is fine".
 */
export function compareCapabilityMeasurements(input: {
  readonly expectations: readonly CapabilityExpectation[];
  readonly observations: readonly ProbeObservation[];
  readonly unmeasurable?: readonly {
    readonly capability: string;
    readonly reason: string;
  }[];
}): CapabilityComparison {
  const differences: CapabilityDifference[] = [];
  // Every capability the probes measure has to have an expectation. A
  // probe without one measures a value nobody compares, which is the
  // same as not measuring it at all — and it looks like coverage.
  for (const observation of input.observations) {
    const known = input.expectations.some(
      (expectation) => expectation.capability === observation.capability,
    );
    if (known) continue;
    differences.push({
      capability: observation.capability,
      kind: "missing-measurement",
      runtime: observation.runtime,
      name: "expectation",
      expected: "an expectation",
      actual: null,
      message:
        `The capability "${observation.capability}" was measured under ${observation.runtime}, ` +
        `but nothing says what it should be.`,
    });
  }
  for (const expectation of input.expectations) {
    // A capability that could not be measured on this platform is
    // reported on its own, and is not a difference: "we could not check
    // this here" is neither a pass nor a failure.
    if (
      input.unmeasurable?.some(
        (entry) => entry.capability === expectation.capability,
      )
    ) {
      continue;
    }
    const node = input.observations.find(
      (observation) =>
        observation.capability === expectation.capability &&
        observation.runtime === "node",
    );
    const bun = input.observations.find(
      (observation) =>
        observation.capability === expectation.capability &&
        observation.runtime === "bun",
    );
    for (const [runtime, observation] of [
      ["node", node],
      ["bun", bun],
    ] as const) {
      const expected = expectation[runtime];
      if (!observation) {
        // The runtime was measured for every other capability but not for
        // this one. That is not "nothing to report": it means the probe
        // did not answer, and a probe that quietly stops answering is how
        // a claim in the table goes unchecked.
        differences.push({
          capability: expectation.capability,
          kind: "missing-measurement",
          runtime,
          name: expected[0]?.name ?? "measurement",
          expected: expected[0]?.value ?? null,
          actual: null,
          message:
            `There is no measurement of "${expectation.capability}" under ${runtime}, ` +
            `so nothing could be checked.`,
        });
        continue;
      }
      for (const wanted of expected) {
        const difference = compareValue({
          capability: expectation.capability,
          runtime,
          name: wanted.name,
          expected: wanted,
          actual: observation.values[wanted.name],
        });
        if (difference) differences.push(difference);
      }
    }
    differences.push(...compareAcrossRuntimes({ expectation, node, bun }));
  }
  const compared = input.expectations
    .filter(
      (expectation) =>
        !input.unmeasurable?.some(
          (entry) => entry.capability === expectation.capability,
        ),
    )
    .map((expectation) => expectation.capability);
  return {
    compared,
    unmeasurable: input.unmeasurable ?? [],
    differences,
    satisfied: differences.length === 0,
  };
}
