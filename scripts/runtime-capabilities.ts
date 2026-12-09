/**
 * `pnpm runtime:capabilities` — prove the capability table is still true.
 *
 *   pnpm runtime:capabilities             compare the two runtimes
 *   pnpm runtime:capabilities --json      the same, plus a machine-readable result
 *
 * **What it asks.** The repository keeps a table of the ways Node.js and Bun
 * differ, and `pnpm runtime:doctor` prints it to whoever wants to know what
 * the runtime switch will do before they flip it. Every entry in that table
 * was supported by **prose** — "measured under Node.js 24.23.0 and Bun
 * 1.4.5 on the same machine". Prose does not go stale loudly. When Bun
 * started accepting a flag the table said it refused, nothing noticed: the
 * table became a lie that everyone read and nobody checked.
 *
 * So the table is now **measured**. Each capability has a probe — a small
 * program run under each runtime that answers one question with a value —
 * and an expectation: what the repository says each runtime produces. The
 * command runs the probes under both runtimes and compares.
 *
 * **What a red light means.** One of two things, and the command cannot
 * tell them apart on its own:
 *
 *   - the **expectation** is out of date — the runtime changed, or the
 *     repository's understanding was never right; or
 *   - the **repository** has a new defect — the runtime changed in a way
 *     the remedy does not cover.
 *
 * Both are worth a red light. The command does **not** rewrite the
 * expectation: a gate that updates its own expectations cannot fail.
 *
 * **What it does not do.** It does not compare timing — two processes on two
 * clocks are not comparable, and turning a millisecond of jitter into a red
 * light makes a report nobody reads. It does not measure what it cannot
 * reach: a capability that only exists on another platform is reported as
 * **not measurable here**, which is not the same as "fine".
 *
 * **When Bun is not installed.** The command says so and exits non-zero. A
 * silent skip would make "Bun passed" true on a machine that has no Bun.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPABILITY_EXPECTATIONS,
  capabilityExpectation,
  type CapabilityExpectation,
} from "./lib/capability-expectations.ts";
import {
  compareCapabilityMeasurements,
  type CapabilityComparison,
} from "./lib/capability-gate.ts";
import {
  CAPABILITY_PROBES,
  measureCapability,
} from "./lib/capability-measurements.ts";
import {
  probeDirectory,
  spawnProbeRunner,
  type ProbeObservation,
  type ProbeRunner,
} from "./lib/capability-probes.ts";
import { findBun } from "./lib/runtime-parity.ts";
import { resolveRuntime, type RuntimeId } from "./lib/runtime-target.ts";

/** One runtime's binary, or the reason it is not there. */
type RuntimeBinary = {
  readonly id: RuntimeId;
  readonly binary: string | null;
  readonly reason: string | null;
};

/**
 * Find the binary of each runtime.
 *
 * The current process's runtime is found through the repository's own
 * resolver, so that the launcher and the gate agree on what "the runtime
 * under test" means.
 */
export function runtimeBinaries(input: {
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly searchPath?: string;
}): readonly RuntimeBinary[] {
  const environment = input.environment ?? process.env;
  const searchPath = input.searchPath ?? environment["PATH"] ?? "";
  const node = resolveRuntime({
    request: "node",
    environment,
    execPath: process.execPath,
    searchPath,
  });
  // The Bun lookup reads the **same** environment it was given, not the
  // process's own. A caller that asks "what would this machine look like
  // with this environment?" must get an answer about **that** environment,
  // or the gate's answer stops depending on the question that was asked.
  const bun = findBun(environment["BUN_PATH"] ?? undefined, environment);
  return [
    { id: "node", binary: node.binary, reason: null },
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
 * The probes share one directory per runtime: they do not write the same
 * file names, and a probe that writes a file names it after itself.
 */
export async function measureRuntime(input: {
  readonly id: RuntimeId;
  readonly binary: string;
  readonly run: ProbeRunner;
  readonly platform?: NodeJS.Platform;
  readonly expectations?: readonly CapabilityExpectation[];
  /** Measure only this capability, when one was asked for. */
  readonly only?: string | undefined;
}): Promise<{
  readonly observations: readonly ProbeObservation[];
  readonly unmeasurable: readonly {
    readonly capability: string;
    readonly reason: string;
  }[];
}> {
  const platform = input.platform ?? process.platform;
  const expectations = (input.expectations ?? CAPABILITY_EXPECTATIONS).filter(
    (expectation) => !input.only || expectation.capability === input.only,
  );
  const directory = probeDirectory();
  const observations: ProbeObservation[] = [];
  const unmeasurable: { capability: string; reason: string }[] = [];
  for (const probe of CAPABILITY_PROBES) {
    if (!expectations.some((entry) => entry.capability === probe.capability)) {
      continue;
    }
    if (!probe.measurable(platform)) {
      unmeasurable.push({
        capability: probe.capability,
        reason: `the probe for "${probe.capability}" cannot be measured on ${platform}.`,
      });
      continue;
    }
    observations.push(
      await measureCapability({
        capability: probe.capability,
        runtime: input.id,
        binary: input.binary,
        directory,
        run: input.run,
      }),
    );
  }
  return { observations, unmeasurable };
}

/** The result of one comparison. */
export type Report = {
  readonly skipped: boolean;
  readonly skipReason: string | null;
  readonly compared: readonly string[];
  readonly unmeasurable: readonly {
    readonly capability: string;
    readonly reason: string;
  }[];
  readonly differences: readonly {
    readonly capability: string;
    readonly kind: string;
    readonly runtime: string;
    readonly name: string;
    readonly expected: string | number | boolean | null;
    readonly actual: string | number | boolean | null;
    readonly message: string;
  }[];
  readonly observations: readonly {
    readonly capability: string;
    readonly node: string;
    readonly bun: string;
  }[];
};

/** The report as text. */
export function formatReport(report: Report): string {
  const lines: string[] = [];
  lines.push("Runtime capabilities");
  lines.push("====================");
  if (report.skipped) {
    lines.push(report.skipReason ?? "The comparison could not run.");
    return lines.join("\n");
  }
  lines.push(
    `compared    ${report.compared.length} capabilities under both runtimes`,
  );
  for (const entry of report.unmeasurable) {
    lines.push(`not here    ${entry.capability}: ${entry.reason}`);
  }
  lines.push("");
  if (report.differences.length === 0) {
    lines.push("The two runtimes behave the way the repository says they do.");
    return lines.join("\n");
  }
  lines.push(
    `The two runtimes no longer behave the way the repository says (${report.differences.length} differences):`,
  );
  for (const difference of report.differences) {
    lines.push(`- ${difference.capability} (${difference.kind})`);
    lines.push(`    ${difference.message}`);
    lines.push(
      `    -> either the expectation in scripts/lib/capability-expectations.ts is out of date,`,
    );
    lines.push(
      `       or the repository has a new defect and its remedy does not cover this.`,
    );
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
      compared: [],
      unmeasurable: [],
      differences: [],
      observations: [],
    };
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatReport(report)}\n`);
    }
    process.stderr.write(`${report.skipReason}\n`);
    return 1;
  }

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
  const comparison: CapabilityComparison = compareCapabilityMeasurements({
    expectations: CAPABILITY_EXPECTATIONS.filter(
      (expectation) => !parsed.only || expectation.capability === parsed.only,
    ),
    observations: [
      ...nodeMeasurement.observations,
      ...bunMeasurement.observations,
    ],
    unmeasurable: nodeMeasurement.unmeasurable,
  });

  const report: Report = {
    skipped: false,
    skipReason: null,
    compared: comparison.compared,
    unmeasurable: comparison.unmeasurable,
    differences: comparison.differences,
    observations: nodeMeasurement.observations.map((observation) => {
      const other = bunMeasurement.observations.find(
        (candidate) => candidate.capability === observation.capability,
      );
      const describe = (values: Readonly<Record<string, unknown>>): string =>
        Object.entries(values)
          .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
          .join(" ");
      return {
        capability: observation.capability,
        node: describe(observation.values),
        bun: other ? describe(other.values) : "<missing>",
      };
    }),
  };
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatReport(report)}\n`);
  }
  if (!comparison.satisfied) {
    process.stderr.write(
      `The two runtimes no longer behave the way the repository says (${comparison.differences.length} differences).\n`,
    );
    return 1;
  }
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main();
}
