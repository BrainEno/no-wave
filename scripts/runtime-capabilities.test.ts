/**
 * The command: `pnpm runtime:capabilities`.
 *
 * The command is what a person runs and what CI runs, so it is checked
 * for the two things that make it trustworthy:
 *
 *   - it says which of the four states each capability came out in, and
 *     it never lets a **skipped** capability read like a passed one;
 *   - its **exit code** follows from those states, so a script that
 *     runs it cannot come to a different conclusion from the one a person
 *     reads.
 *
 * The JSON report is checked against the text report for the same
 * reason: two renderings of one result must not be able to disagree.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runtimeBinaryName } from "./lib/capability-probes.ts";
import {
  buildReport,
  formatReport,
  formatReportJson,
  parseCapabilityArguments,
  runtimeBinaries,
  type Report,
} from "./runtime-capabilities.ts";
import {
  compareCapabilityMeasurements,
  type CapabilityMeasurement,
} from "./lib/capability-gate.ts";
import type { CapabilityExpectation } from "./lib/capability-expectations.ts";

/** An expectation with one value per runtime. */
function expectation(
  capability: string,
  node: string | number | boolean | null,
  bun: string | number | boolean | null,
): CapabilityExpectation {
  return {
    capability,
    title: capability,
    sameAcrossRuntimes: node === bun,
    node: [{ name: "value", value: node }],
    bun: [{ name: "value", value: bun }],
    remedy: "nothing to do",
    evidence: "made up for the test",
  };
}

/** A measurement with one value. */
function measured(
  capability: string,
  runtime: "node" | "bun",
  value: string | number | boolean | null,
): CapabilityMeasurement {
  return {
    capability,
    runtime,
    status: "measured",
    reason: null,
    values: { value },
  };
}

/** A report of one capability. */
function reportOf(input: {
  readonly capability?: string;
  readonly expected?: string | number | boolean | null;
  readonly node?: string | number | boolean | null;
  readonly bun?: string | number | boolean | null;
}): Report {
  const capability = input.capability ?? "x";
  const expected = input.expected ?? true;
  const node = input.node ?? expected;
  const bun = input.bun ?? expected;
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation(capability, expected, expected)],
    measurements: [
      measured(capability, "node", node),
      measured(capability, "bun", bun),
    ],
  });
  return buildReport({
    comparison,
    measurements: [
      measured(capability, "node", node),
      measured(capability, "bun", bun),
    ],
  });
}

// ---------------------------------------------------------------------------
// The four states in the text report.
// ---------------------------------------------------------------------------

test("a passing capability is not listed", () => {
  const report = reportOf({ expected: true });
  assert.equal(report.counts.pass, 1);
  const text = formatReport(report);
  assert.match(text, /1 passed/);
  assert.doesNotMatch(text, /FAIL/);
  assert.doesNotMatch(text, /SKIP/);
});

test("a failing capability is listed, with the reason", () => {
  const report = reportOf({ expected: true, node: false });
  assert.equal(report.counts.fail, 1);
  const text = formatReport(report);
  assert.match(text, /FAIL {2}x/);
  assert.match(text, /expected-value/);
});

test("a skipped capability is listed as SKIP, and never as a pass", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", true, true)],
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
  const report = buildReport({ comparison, measurements: [] });
  const text = formatReport(report);
  assert.match(text, /SKIP {2}x/);
  assert.match(text, /1 not checked/);
  // The word "passed" must not appear in a way that reads as "this
  // capability passed".
  assert.doesNotMatch(text, /1 passed/);
  // And the run must not claim the runtimes behave as the table says
  // when a capability was never checked.
  assert.doesNotMatch(text, /behave the way the repository says/);
});

test("a skipped capability is counted apart from a failed one", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", true, true)],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "skipped",
        reason: "not measurable here.",
      },
      measured("x", "bun", true),
    ],
  });
  const report = buildReport({ comparison, measurements: [] });
  assert.equal(report.counts.skip, 1);
  assert.equal(report.counts.fail, 0);
  assert.equal(report.counts.pass, 0);
});

test("an errored capability is listed as ERROR, and says it was not measured", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", true, true)],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "errored",
        reason: "the runtime could not be started",
      },
      measured("x", "bun", true),
    ],
  });
  const report = buildReport({ comparison, measurements: [] });
  const text = formatReport(report);
  assert.match(text, /ERROR {2}x/);
  assert.match(text, /the runtime could not be started/);
  assert.match(text, /1 errored/);
});

test("a run that skipped a capability says so at the end", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", true, true)],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "skipped",
        reason: "not measurable here.",
      },
      {
        capability: "x",
        runtime: "bun",
        status: "skipped",
        reason: "not measurable here.",
      },
    ],
  });
  const report = buildReport({ comparison, measurements: [] });
  const text = formatReport(report);
  assert.match(text, /not covered by this run/);
});

test("a run that checked everything says the runtimes behave as the table says", () => {
  const report = reportOf({ expected: true });
  const text = formatReport(report);
  assert.match(text, /behave the way the repository says/);
});

test("a failing run says what to do next", () => {
  const report = reportOf({ expected: true, node: false });
  const text = formatReport(report);
  assert.match(text, /either the expectation/);
  assert.match(text, /or the repository has a new defect/);
});

// ---------------------------------------------------------------------------
// The JSON report.
// ---------------------------------------------------------------------------

test("the JSON report carries the same four states", () => {
  const report = reportOf({ expected: true, node: false });
  const parsed = JSON.parse(formatReportJson(report)) as {
    counts: Record<string, number>;
    outcomes: { status: string }[];
    satisfied: boolean;
  };
  assert.equal(parsed.counts["fail"], 1);
  assert.equal(parsed.outcomes[0]?.status, "fail");
  assert.equal(parsed.satisfied, false);
});

test("the JSON report says a skipped capability was skipped", () => {
  const comparison = compareCapabilityMeasurements({
    expectations: [expectation("x", true, true)],
    measurements: [
      {
        capability: "x",
        runtime: "node",
        status: "skipped",
        reason: "not measurable here.",
      },
      {
        capability: "x",
        runtime: "bun",
        status: "skipped",
        reason: "not measurable here.",
      },
    ],
  });
  const report = buildReport({ comparison, measurements: [] });
  const parsed = JSON.parse(formatReportJson(report)) as {
    counts: Record<string, number>;
    outcomes: { status: string }[];
  };
  assert.equal(parsed.counts["skip"], 1);
  assert.equal(parsed.outcomes[0]?.status, "skip");
});

test("the JSON report carries what was measured", () => {
  const report = reportOf({ expected: true, node: false });
  const parsed = JSON.parse(formatReportJson(report)) as {
    outcomes: { node: unknown; bun: unknown }[];
  };
  assert.deepEqual(parsed.outcomes[0]?.node, { value: false });
  assert.deepEqual(parsed.outcomes[0]?.bun, { value: true });
});

test("the JSON report and the text report agree about the counts", () => {
  const report = reportOf({ expected: true, node: false });
  const parsed = JSON.parse(formatReportJson(report)) as {
    counts: Record<string, number>;
  };
  const text = formatReport(report);
  assert.match(text, new RegExp(`${parsed.counts["fail"]} failed`));
});

// ---------------------------------------------------------------------------
// The options.
// ---------------------------------------------------------------------------

test("the options are read", () => {
  const parsed = parseCapabilityArguments(["--json"]);
  assert.equal(parsed.json, true);
  assert.equal(parsed.error, undefined);
});

test("one capability can be asked for", () => {
  const parsed = parseCapabilityArguments(["--only", "env-file"]);
  assert.equal(parsed.only, "env-file");
  assert.equal(parsed.error, undefined);
});

test("an option that needs a value says so", () => {
  const parsed = parseCapabilityArguments(["--only"]);
  assert.match(parsed.error ?? "", /needs a capability name/);
});

test("an option nobody knows about is refused", () => {
  const parsed = parseCapabilityArguments(["--nope"]);
  assert.match(parsed.error ?? "", /Unknown option/);
});

// ---------------------------------------------------------------------------
// The runtimes.
// ---------------------------------------------------------------------------

test("the two runtimes are looked up in the environment that was given", () => {
  // The answer has to be about **that** environment: a caller that asks
  // "what would this machine look like with this environment?" must not
  // be answered about the process's own.
  const binaries = runtimeBinaries({
    environment: { PATH: "/nowhere" },
    searchPath: "/nowhere",
  });
  const node = binaries.find((entry) => entry.id === "node");
  const bun = binaries.find((entry) => entry.id === "bun");
  assert.ok(node);
  assert.ok(bun);
  // Nothing is installed under `/nowhere`, so Bun cannot be found and
  // says why.
  assert.equal(bun?.binary, null);
  assert.match(bun?.reason ?? "", /not installed/);
});

test("a missing runtime is reported, not ignored", () => {
  const binaries = runtimeBinaries({
    environment: { PATH: "/nowhere" },
    searchPath: "/nowhere",
  });
  const missing = binaries.filter((entry) => entry.binary === null);
  assert.ok(missing.length > 0);
  for (const entry of missing) {
    assert.ok(entry.reason, "a missing runtime has no reason given");
  }
});

test("a runtime that is installed is found by its own name", () => {
  const binaries = runtimeBinaries({ environment: process.env });
  const node = binaries.find((entry) => entry.id === "node");
  assert.ok(node?.binary, "Node.js was not found");
  // The binary has to **be** Node. Under Bun, `process.execPath` is Bun,
  // and a lookup that answered "the current process" would report Bun's
  // own path as Node's — which is exactly the confusion the gate's
  // cross-check exists to catch.
  assert.equal(
    runtimeBinaryName(node?.binary ?? ""),
    "node",
    "the binary found for Node.js does not name Node.js",
  );
});

test("a runtime installed under another name is found on the search path", () => {
  // The search path is injected rather than taken from the environment,
  // so the test does not depend on what is installed — and does not fail
  // under Bun, where this process is not Node.js at all.
  const directory = mkdtempSync(join(tmpdir(), "no-wave-capability-test-"));
  // The binary is named the way the platform names a runnable file:
  // Windows has no executable bit, and what makes a file runnable there
  // is its extension. A test that wrote a POSIX script under the name
  // `bun` would pass on Linux and find nothing on Windows — where the
  // real Bun is `bun.exe`.
  const windows = process.platform === "win32";
  const bunBinary = join(directory, windows ? "bun.exe" : "bun");
  writeFileSync(bunBinary, "#!/bin/sh\nexit 0\n");
  if (!windows) chmodSync(bunBinary, 0o755);
  const binaries = runtimeBinaries({
    environment: { PATH: directory, HOME: directory },
    searchPath: directory,
  });
  const bun = binaries.find((entry) => entry.id === "bun");
  assert.ok(bun?.binary, "Bun was not found on the search path");
});
