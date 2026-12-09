#!/usr/bin/env node
/**
 * `pnpm runtime:capabilities` — prove the capability table is still true.
 *
 * The table in `scripts/lib/runtime-capabilities.ts` says what the two
 * runtimes do differently. Until now it was supported by **prose**, and
 * prose does not go stale loudly: Bun accepted a flag the table said it
 * refused, and nothing noticed. This command measures every capability
 * under both runtimes and compares what it measured against what the table
 * says, so a table that has drifted fails instead of quietly lying.
 *
 * Usage:
 *
 *   pnpm runtime:capabilities             compare the two runtimes
 *   pnpm runtime:capabilities --json      the same, plus a machine-readable result
 *   pnpm runtime:capabilities --only <c>  measure one capability
 *
 * The exit code is the point of the command:
 *
 *   0 — every capability that could be measured was measured and matched
 *   1 — a capability failed, or a measurement could not be made
 *   2 — the command was used wrongly
 *
 * A **skipped** capability does not make the exit code 1: it is a
 * capability this platform cannot measure (the SQLite close probe only
 * runs on Windows). It is reported by name, so a run that did not check
 * everything never reads like a run that checked everything and found
 * nothing wrong.
 */
import {
  CAPABILITY_EXPECTATIONS,
  capabilityExpectation,
  type CapabilityExpectation,
} from "./lib/capability-expectations.ts";
import {
  compareCapabilityMeasurements,
  type CapabilityComparison,
  type CapabilityMeasurement,
  type CapabilityOutcome,
  type CapabilityStatus,
} from "./lib/capability-gate.ts";
import {
  binaryMatchesRuntime,
  probeDirectory,
  removeProbeDirectories,
  spawnProbeRunner,
  type ProbeRunner,
  type ProbeValue,
} from "./lib/capability-probes.ts";
import {
  CAPABILITY_PROBES,
  measureCapability,
} from "./lib/capability-measurements.ts";
import { findBun } from "./lib/runtime-parity.ts";
import { resolveRuntime, type RuntimeId } from "./lib/runtime-target.ts";

/** One runtime and where its binary is. */
export type RuntimeBinary = {
  readonly id: RuntimeId;
  readonly binary: string | null;
  readonly reason: string | null;
};

/**
 * Where the two runtimes are.
 *
 * The environment is injected so that the lookup can be tested without
 * depending on what happens to be installed.
 */
export function runtimeBinaries(input: {
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly searchPath?: string;
}): readonly RuntimeBinary[] {
  const environment = input.environment ?? process.env;
  const searchPath = input.searchPath ?? environment["PATH"] ?? "";
  // A runtime that is not installed is **reported**, not thrown.
  //
  // The gate's job is to compare the two runtimes, and a machine that
  // has only one of them cannot be compared — but it can still be
  // *told* that. Throwing here would take the whole command down on a
  // machine where Bun is simply not installed, and the person running it
  // would see a stack trace instead of "Bun is not installed on this
  // machine".
  let node: RuntimeBinary;
  try {
    const resolved = resolveRuntime({
      request: "node",
      environment,
      execPath: process.execPath,
      searchPath,
    });
    node = { id: "node", binary: resolved.binary, reason: null };
  } catch (failure) {
    node = {
      id: "node",
      binary: null,
      reason: (failure as Error).message,
    };
  }
  // The Bun lookup reads the **same** environment it was given, not the
  // process's own. A caller that asks "what would this machine look like
  // with this environment?" must get an answer about **that** environment,
  // or the gate's answer stops depending on the question that was asked.
  //
  // `BUN_PATH` names a **directory**, not a binary, so it is handed to
  // the lookup as part of the environment rather than as the explicit
  // path. Passing it as the explicit path made the lookup answer the
  // directory — which exists, so the lookup was happy — and the gate
  // then tried to run a **directory** as a runtime. On the platforms
  // where `BUN_PATH` is set that is what happened; on the ones where it
  // is not, the same code passed.
  const bun = findBun(undefined, environment);
  return [
    node,
    bun
      ? { id: "bun", binary: bun, reason: null }
      : {
          id: "bun",
          binary: null,
          reason: "Bun is not installed on this machine.",
        },
  ];
}

/**
 * Measure every capability under one runtime.
 *
 * A probe that throws, or that cannot start its runtime, becomes an
 * **error** for that capability — never a value. A measurement that was
 * not made has to say so, because the alternative is a runtime that
 * answers "null" to every question and passes every expectation.
 */
export async function measureRuntime(input: {
  readonly id: RuntimeId;
  readonly binary: string;
  readonly run: ProbeRunner;
  readonly platform?: NodeJS.Platform;
  readonly expectations?: readonly CapabilityExpectation[];
  /** Measure only this capability, when one was asked for. */
  readonly only?: string | undefined;
}): Promise<readonly CapabilityMeasurement[]> {
  const platform = input.platform ?? process.platform;
  const expectations = (input.expectations ?? CAPABILITY_EXPECTATIONS).filter(
    (expectation) => !input.only || expectation.capability === input.only,
  );
  const directory = probeDirectory();
  const measurements: CapabilityMeasurement[] = [];
  // The binary has to be the runtime the gate says it is. A gate that
  // measured "Bun" by running Node would report Node's behaviour as
  // Bun's, and nothing else would notice.
  if (!binaryMatchesRuntime(input.binary, input.id, platform)) {
    return expectations.map((expectation) => ({
      capability: expectation.capability,
      runtime: input.id,
      status: "errored" as const,
      reason:
        `the binary at ${input.binary} does not look like ${input.id}, ` +
        `so it was not run: measuring one runtime and calling it another ` +
        `would report the wrong runtime's behaviour.`,
      values: undefined,
    }));
  }
  for (const probe of CAPABILITY_PROBES) {
    if (!expectations.some((entry) => entry.capability === probe.capability)) {
      continue;
    }
    if (!probe.measurable(platform)) {
      measurements.push({
        capability: probe.capability,
        runtime: input.id,
        status: "skipped",
        reason: `the probe for "${probe.capability}" cannot be measured on ${platform}.`,
        values: undefined,
      });
      continue;
    }
    try {
      const observation = await measureCapability({
        capability: probe.capability,
        runtime: input.id,
        binary: input.binary,
        directory,
        run: input.run,
      });
      measurements.push({
        capability: observation.capability,
        runtime: input.id,
        status: "measured",
        reason: null,
        values: observation.values,
        ...(observation.diagnostics
          ? { diagnostics: observation.diagnostics }
          : {}),
      });
    } catch (failure) {
      // The measurement could not be made. That is an **error**, and it
      // is reported as one: swallowing it would turn a broken runtime
      // into a passing gate.
      measurements.push({
        capability: probe.capability,
        runtime: input.id,
        status: "errored",
        reason: (failure as Error).message,
        values: undefined,
      });
    }
  }
  return measurements;
}

/** The result of one comparison. */
export type Report = {
  readonly skipped: boolean;
  readonly skipReason: string | null;
  readonly outcomes: readonly {
    readonly capability: string;
    readonly status: CapabilityStatus;
    readonly reason: string | null;
    readonly node: Readonly<Record<string, ProbeValue>> | null;
    readonly bun: Readonly<Record<string, ProbeValue>> | null;
    /** Facts recorded but not compared, per runtime. */
    readonly nodeDiagnostics: Readonly<Record<string, ProbeValue>> | null;
    readonly bunDiagnostics: Readonly<Record<string, ProbeValue>> | null;
    readonly differences: readonly {
      readonly capability: string;
      readonly kind: string;
      readonly runtime: string;
      readonly name: string;
      readonly expected: ProbeValue;
      readonly actual: ProbeValue;
      readonly message: string;
    }[];
  }[];
  readonly counts: Readonly<Record<CapabilityStatus, number>>;
  readonly satisfied: boolean;
};

/**
 * The report as text.
 *
 * The summary line names every count, and the skipped capabilities are
 * listed by name: a run that could not check everything must never read
 * like a run that checked everything and found nothing wrong.
 */
export function formatReport(report: Report): string {
  const lines: string[] = [];
  lines.push("Runtime capabilities");
  lines.push("====================");
  if (report.skipped) {
    lines.push(report.skipReason ?? "The comparison could not run.");
    return lines.join("\n");
  }
  const { pass, fail, skip, error } = report.counts;
  const total = pass + fail + skip + error;
  lines.push(
    `capabilities ${total}  (${pass} passed, ${fail} failed, ` +
      `${skip} not checked, ${error} errored)`,
  );
  lines.push("");
  for (const outcome of report.outcomes) {
    if (outcome.status === "pass") continue;
    const label =
      outcome.status === "skip"
        ? "SKIP"
        : outcome.status === "error"
          ? "ERROR"
          : "FAIL";
    lines.push(`${label}  ${outcome.capability}`);
    if (outcome.reason) lines.push(`      ${outcome.reason}`);
    for (const difference of outcome.differences) {
      lines.push(`      (${difference.kind}) ${difference.message}`);
    }
    // The facts that were recorded but not compared. They are what a
    // reader needs to decide what to do about the difference above, so
    // a report that leaves them out asks the reader to guess.
    for (const [runtime, diagnostics] of [
      ["node", outcome.nodeDiagnostics],
      ["bun", outcome.bunDiagnostics],
    ] as const) {
      if (!diagnostics) continue;
      const entries = Object.entries(diagnostics);
      if (entries.length === 0) continue;
      lines.push(`      ${runtime}:`);
      for (const [name, value] of entries) {
        lines.push(`        ${name}: ${String(value)}`);
      }
    }
  }
  if (report.satisfied && skip === 0) {
    lines.push("");
    lines.push("The two runtimes behave the way the repository says they do.");
    return lines.join("\n");
  }
  if (report.satisfied) {
    lines.push("");
    lines.push(
      "Every capability that could be measured was measured and matched.",
    );
    lines.push(
      "The capabilities listed as SKIP were not measured here, so they are not covered by this run.",
    );
    return lines.join("\n");
  }
  lines.push("");
  lines.push(
    `The two runtimes no longer behave the way the repository says (${
      fail + error
    } problems):`,
  );
  for (const outcome of report.outcomes) {
    if (outcome.status === "pass") continue;
    for (const difference of outcome.differences) {
      lines.push(`- ${difference.capability} (${difference.kind})`);
      lines.push(`    ${difference.message}`);
      lines.push(
        `    -> either the expectation in scripts/lib/capability-expectations.ts is out of date,`,
      );
      lines.push(
        `       or the repository has a new defect and its remedy does not cover this.`,
      );
    }
  }
  return lines.join("\n");
}

/**
 * Parse the command's own options.
 *
 * `--only <capability>` measures one capability instead of all of them,
 * which is what a person does when the gate has just told them that one
 * capability has drifted and they want to see that one thing.
 */
export function parseCapabilityArguments(argv: readonly string[]): {
  readonly json: boolean;
  readonly only?: string;
  readonly error?: string;
} {
  let json = false;
  let only: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--only") {
      const value = argv[index + 1];
      if (value === undefined) {
        return { json: false, error: `"--only" needs a capability name.` };
      }
      only = value;
      index += 1;
      continue;
    }
    return { json: false, error: `Unknown option "${argument}".` };
  }
  return { json, only };
}

/**
 * The report as JSON.
 *
 * The JSON carries the **same** four states as the text, so a machine
 * reading it cannot come to a different conclusion from the one a person
 * reads.
 */
export function formatReportJson(report: Report): string {
  return JSON.stringify(
    {
      skipped: report.skipped,
      skipReason: report.skipReason,
      satisfied: report.satisfied,
      counts: report.counts,
      outcomes: report.outcomes.map((outcome) => ({
        capability: outcome.capability,
        status: outcome.status,
        reason: outcome.reason,
        node: outcome.node,
        bun: outcome.bun,
        // The facts that were recorded but not compared. They are part
        // of what was measured, and a report that leaves them out
        // cannot answer the question the measurement raised.
        nodeDiagnostics: outcome.nodeDiagnostics,
        bunDiagnostics: outcome.bunDiagnostics,
        differences: outcome.differences,
      })),
    },
    null,
    2,
  );
}

/**
 * Turn a comparison into a report.
 *
 * The measured values are carried per runtime so that a reader can see
 * **what** was measured, not only whether it matched.
 */
export function buildReport(input: {
  readonly comparison: CapabilityComparison;
  readonly measurements: readonly CapabilityMeasurement[];
}): Report {
  const outcomes = input.comparison.outcomes.map(
    (outcome: CapabilityOutcome) => {
      const node = input.measurements.find(
        (measurement) =>
          measurement.capability === outcome.capability &&
          measurement.runtime === "node",
      );
      const bun = input.measurements.find(
        (measurement) =>
          measurement.capability === outcome.capability &&
          measurement.runtime === "bun",
      );
      return {
        capability: outcome.capability,
        status: outcome.status,
        reason: outcome.reason,
        node: node?.values ?? null,
        bun: bun?.values ?? null,
        // The diagnostics travel with the values. They are facts about
        // the run, not claims to be checked, and the report is where a
        // reader finds out what the run actually did.
        nodeDiagnostics: node?.diagnostics ?? null,
        bunDiagnostics: bun?.diagnostics ?? null,
        differences: outcome.differences.map((difference) => ({
          capability: difference.capability,
          kind: difference.kind,
          runtime: difference.runtime,
          name: difference.name,
          expected: difference.expected,
          actual: difference.actual,
          message: difference.message,
        })),
      };
    },
  );
  return {
    skipped: false,
    skipReason: null,
    outcomes,
    counts: input.comparison.counts,
    satisfied: input.comparison.satisfied,
  };
}

async function main(): Promise<number> {
  const parsed = parseCapabilityArguments(process.argv.slice(2));
  if (parsed.error) {
    process.stderr.write(`error   ${parsed.error}\n`);
    return 2;
  }
  if (parsed.only !== undefined) {
    // A capability nobody expects is a typo, and a typo should be said
    // out loud rather than measured into a report of nothing.
    try {
      capabilityExpectation(parsed.only);
    } catch (failure) {
      process.stderr.write(`error   ${(failure as Error).message}\n`);
      return 2;
    }
  }
  const binaries = runtimeBinaries({});
  const missing = binaries.filter((entry) => entry.binary === null);
  if (missing.length > 0) {
    const report: Report = {
      skipped: true,
      skipReason:
        missing[0]?.reason ??
        "A runtime is not installed, so the two could not be compared.",
      outcomes: [],
      counts: { pass: 0, fail: 0, skip: 0, error: 0 },
      satisfied: false,
    };
    if (parsed.json) {
      process.stdout.write(`${formatReportJson(report)}\n`);
    } else {
      process.stdout.write(`${formatReport(report)}\n`);
    }
    process.stderr.write(`${report.skipReason}\n`);
    return 1;
  }
  try {
    const node = binaries.find((entry) => entry.id === "node");
    const bun = binaries.find((entry) => entry.id === "bun");
    const nodeMeasurement = await measureRuntime({
      id: "node",
      binary: node?.binary ?? process.execPath,
      run: spawnProbeRunner,
      only: parsed.only,
    });
    const bunMeasurement = await measureRuntime({
      id: "bun",
      binary: bun?.binary ?? "",
      run: spawnProbeRunner,
      only: parsed.only,
    });
    const comparison = compareCapabilityMeasurements({
      expectations: CAPABILITY_EXPECTATIONS.filter(
        (expectation) => !parsed.only || expectation.capability === parsed.only,
      ),
      measurements: [...nodeMeasurement, ...bunMeasurement],
      // The platform decides which expectation applies: a runtime's
      // answer is not the same everywhere.
      platform: process.platform,
    });
    const report = buildReport({
      comparison,
      measurements: [...nodeMeasurement, ...bunMeasurement],
    });
    if (parsed.json) {
      process.stdout.write(`${formatReportJson(report)}\n`);
    } else {
      process.stdout.write(`${formatReport(report)}\n`);
    }
    return report.satisfied ? 0 : 1;
  } finally {
    // The probes wrote a program, an environment file and a marker file
    // into a directory of their own. They are removed here, so that a
    // gate run does not leave a trail in the system's temporary
    // directory.
    removeProbeDirectories();
  }
}

// Whether this file is the program that was started.
//
// The answer comes from `import.meta.main`, which the runtime computes
// from the same path it was given, rather than from comparing two
// strings. A comparison of `process.argv[1]` with the module's own URL
// is **case-sensitive**, and a Windows path is not: the drive letter in
// a file URL and the drive letter the shell typed can differ in case,
// and then the command believes it was imported rather than started,
// and does nothing at all.
if (import.meta.main) {
  process.exitCode = await main();
}
