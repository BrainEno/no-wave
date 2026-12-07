/**
 * The Web tier's behaviour under two runtimes: the comparison logic.
 *
 * This module does not start processes and does not send requests. It answers
 * one question — "do these two observations of the Web tier agree?" — and it
 * answers it the same way every time.
 *
 * The reason it is separate from the process management is the reason
 * `scripts/lib/runtime-parity.ts` is separate from `scripts/runtime-parity.ts`:
 * comparison logic is the easiest kind of code to get quietly wrong. A
 * comparison that treats two unequal things as equal, or that treats an
 * ordering difference as a behavioural one, or that swallows a real
 * difference as noise, would all make the report say "the runtimes agree"
 * while they do not. So the comparison has its own tests, and those tests
 * assert **specific differences** rather than the absence of them.
 *
 * There are two things to compare, and they are not the same kind of thing:
 *
 *   - **The answers.** What the server said: status code, body, and the
 *     headers that carry the contract. Compared after the usual
 *     normalization, so that a generated id is not read as a difference and a
 *     changed field type still is.
 *   - **The connection lifecycle.** Whether the server's `Connection`
 *     declaration matches what it then did on the socket. This is the part
 *     that only a side-by-side comparison can see: a server that promises a
 *     reusable connection and closes it anyway is perfectly survivable under
 *     Node's client and fatal under Bun's, so each runtime alone looks fine.
 */
import {
  declarationMatchesBehaviour,
  type LifecycleObservation,
} from "../../packages/web-http/src/connection-lifecycle.node.ts";
import {
  compareObservations,
  type Difference,
  type Observation,
} from "./runtime-parity.ts";

/**
 * Compare two lifecycles.
 *
 * Two questions are asked of each probe:
 *
 *   1. **Does the declaration match the behaviour?** A server that promises
 *      a reusable connection and closes it has lied, and the lie is the bug
 *      this whole comparison exists to catch.
 *   2. **Do the two runtimes behave the same?** A different status code, a
 *      different `Connection` header, or a different answer to "was the
 *      connection still usable" is a behavioural difference between the
 *      runtimes.
 *
 * A probe that is missing from one side is itself a difference: the two
 * runtimes did not even do the same set of things.
 */
export function compareWebLifecycles(
  left: ReadonlyMap<string, LifecycleObservation>,
  right: ReadonlyMap<string, LifecycleObservation>,
): Difference[] {
  const differences: Difference[] = [];
  for (const [label, observation] of left) {
    const verdict = declarationMatchesBehaviour(observation);
    if (!verdict.satisfied) {
      differences.push({
        label: `lifecycle:${label}`,
        kind: "header",
        left: verdict.reason,
        right: "the server's declaration and behaviour agree",
      });
    }
  }
  for (const label of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const node = left.get(label);
    const bun = right.get(label);
    if (!node || !bun) {
      differences.push({
        label: `lifecycle:${label}`,
        kind: "body",
        left: node ? "<present>" : "<missing>",
        right: bun ? "<present>" : "<missing>",
      });
      continue;
    }
    if (node.first.status !== bun.first.status) {
      differences.push({
        label: `lifecycle:${label}`,
        kind: "status",
        left: String(node.first.status),
        right: String(bun.first.status),
      });
    }
    if (node.first.connection !== bun.first.connection) {
      differences.push({
        label: `lifecycle:${label}`,
        kind: "header",
        left: `connection: ${node.first.connection ?? "<absent>"}`,
        right: `connection: ${bun.first.connection ?? "<absent>"}`,
      });
    }
    if (node.reusedConnection !== bun.reusedConnection) {
      differences.push({
        label: `lifecycle:${label}`,
        kind: "body",
        left: node.reusedConnection
          ? "the connection was reusable"
          : "the connection was gone",
        right: bun.reusedConnection
          ? "the connection was reusable"
          : "the connection was gone",
      });
    }
  }
  return differences;
}

/**
 * Compare two runs of the Web tier's answers.
 *
 * The observations are paired by **label**, not by position: the order in
 * which two runtimes answered is not a behaviour, but a label that is missing
 * from one side is.
 */
export function compareWebAnswers(
  left: readonly Observation[],
  right: readonly Observation[],
): Difference[] {
  const differences: Difference[] = [];
  const leftByLabel = new Map(left.map((item) => [item.label, item]));
  const rightByLabel = new Map(right.map((item) => [item.label, item]));
  for (const label of [
    ...new Set([...leftByLabel.keys(), ...rightByLabel.keys()]),
  ].sort()) {
    const node = leftByLabel.get(label);
    const bun = rightByLabel.get(label);
    if (!node || !bun) {
      differences.push({
        label,
        kind: "body",
        left: node ? "<present>" : "<missing>",
        right: bun ? "<present>" : "<missing>",
      });
      continue;
    }
    differences.push(...compareObservations(node, bun));
  }
  return differences;
}

/**
 * The label a transport failure is reported under.
 *
 * A request that never got an answer is not a missing observation — it is an
 * observation whose answer is "the connection was reset". Reporting it as a
 * body difference keeps it visible in the report instead of hiding it as a
 * gap, because a gap reads as "the probe did not run" and a reset reads as
 * what it is: the server did not answer.
 */
export function transportFailureLabel(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `transport failure: ${message}`;
}
