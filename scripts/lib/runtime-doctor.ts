/**
 * What the runtimes can do here, and how to switch between them.
 *
 * The runtime switch is only useful if a user can find out what the switch
 * will do before they flip it. This module is that answer: it reports the
 * runtime this process runs under, the runtimes that are installed, the
 * differences that change behaviour, and the exact commands that switch.
 *
 * It is deliberately a **report**, not a gate. The doctor never changes
 * anything and never fails because a runtime is missing; a missing runtime is
 * one of the facts it reports. The one exception is the exit code: when the
 * caller asked for a specific runtime and it is not there, the process
 * exits non-zero, so a script can use the doctor as a precondition check.
 */
import {
  currentRuntimeId,
  parseRuntimeRequest,
  readRuntimeEnvironment,
  resolveRuntime,
  RUNTIME_BINARY_VARIABLES,
  RUNTIME_IDS,
  RUNTIME_OPTION,
  RUNTIME_VARIABLE,
  runtimeDisplayName,
  type RuntimeId,
  type RuntimeRequest,
  type RuntimeResolution,
} from "./runtime-target.ts";
import {
  capabilityAnswer,
  runtimeCapabilityDifferences,
  type RuntimeCapability,
} from "./runtime-capabilities.ts";
import {
  measurableCapabilities,
  probedCapabilities,
} from "./capability-measurements.ts";
import {
  sqliteHazards,
  sqlitePlatform,
  type SqliteHazard,
  type SqlitePlatform,
} from "../../apps/api/src/infrastructure/runtime-sqlite.ts";

/** One runtime and whether this machine has it. */
export type RuntimeAvailability = {
  /** Which runtime. */
  readonly id: RuntimeId;
  /** Where its binary is, when it was found. */
  readonly binary: string | null;
  /** Whether it was found at all. */
  readonly available: boolean;
};

/** The whole report. */
export type RuntimeReport = {
  /** The runtime this process runs under. */
  readonly current: RuntimeResolution;
  /** What the user asked for, when they asked for anything. */
  readonly requested: RuntimeRequest;
  /** The runtimes this machine can start. */
  readonly availability: readonly RuntimeAvailability[];
  /** The capabilities the two runtimes answer differently. */
  readonly differences: readonly RuntimeCapability[];
  /** The version of the runtime this process runs under. */
  readonly currentVersion: string;
  /** The commands that switch the runtime. */
  readonly switches: readonly string[];
  /** Whether the requested runtime is available. */
  readonly satisfied: boolean;
  /** The platform this machine runs on, in the vocabulary the hazards use. */
  readonly platform: SqlitePlatform;
  /** The known runtime/platform combinations that are refused. */
  readonly hazards: readonly SqliteHazard[];
  /**
   * The capabilities a probe measures, so a reader can tell a difference
   * that is **checked** from one that is only written down.
   */
  readonly measured: readonly string[];
  /**
   * The capabilities that are measured on another platform.
   *
   * A capability that no probe covers anywhere is a claim nobody checks;
   * a capability that is checked on Windows but not on Linux is a claim
   * checked **somewhere**, and a reader deserves to know which it is.
   */
  readonly measuredElsewhere: readonly string[];
};

/** The inputs of a report. Every one of them is injectable for tests. */
export type RuntimeReportInput = {
  /** What the user asked for. */
  readonly request?: RuntimeRequest;
  /** The environment the request came from. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** The binary of the current process. */
  readonly execPath?: string;
  /** The `PATH` to search. */
  readonly searchPath?: string;
  /** The runtime the current process is. */
  readonly currentRuntime?: RuntimeId;
  /** The platform whose executable names apply. */
  readonly platform?: NodeJS.Platform;
  /** Whether a path names an executable file. */
  readonly isExecutable?: (path: string) => boolean;
};

/**
 * Look a runtime up without failing.
 *
 * The doctor reports absence; it does not raise on it. `resolveRuntime`
 * raises, and that is what the launcher wants — a launcher that silently
 * started a different runtime would be lying.
 */
function locateRuntime(
  id: RuntimeId,
  input: Required<
    Pick<
      RuntimeReportInput,
      "environment" | "execPath" | "searchPath" | "currentRuntime" | "platform"
    >
  > &
    Pick<RuntimeReportInput, "isExecutable">,
): RuntimeAvailability {
  try {
    const resolution = resolveRuntime({ request: id, ...input });
    return { id, binary: resolution.binary, available: true };
  } catch {
    return { id, binary: null, available: false };
  }
}

/** Build the report. */
export function buildRuntimeReport({
  request = "auto",
  environment = process.env,
  execPath = process.execPath,
  searchPath = environment["PATH"] ?? "",
  currentRuntime = currentRuntimeId(),
  platform = process.platform,
  isExecutable,
}: RuntimeReportInput = {}): RuntimeReport {
  const sqlitePlatformName = sqlitePlatform(platform);
  const current = resolveRuntime({
    request: "auto",
    environment,
    execPath,
    currentRuntime,
  });
  const availability = RUNTIME_IDS.map((id) =>
    locateRuntime(id, {
      environment,
      execPath,
      searchPath,
      currentRuntime,
      platform,
      isExecutable,
    }),
  );
  // The differences are the ones **on this platform**: a capability the
  // two runtimes answer differently on POSIX may be answered the same way
  // on Windows, and a report that lists it here would be describing a
  // difference this machine does not have.
  const differences = runtimeCapabilityDifferences(sqlitePlatformName);
  const switches = [
    `${RUNTIME_OPTION} bun — run the script under Bun (the option wins over the environment).`,
    `${RUNTIME_OPTION} node — run the script under Node.js.`,
    `${RUNTIME_VARIABLE}=bun — the same choice for a whole process tree, which is what a deployment uses.`,
    `${RUNTIME_BINARY_VARIABLES.node} / ${RUNTIME_BINARY_VARIABLES.bun} — point the switch at a specific binary.`,
  ];
  const satisfied =
    request === "auto"
      ? true
      : (availability.find((entry) => entry.id === request)?.available ??
        false);
  // The hazards are asked of **every** runtime, not only the requested one:
  // a user who asks for Node on Windows still wants to know that Bun is
  // refused here, because that is what decides whether the switch is worth
  // making at all.
  const hazards = RUNTIME_IDS.flatMap((id) =>
    sqliteHazards({ runtime: id, platform: sqlitePlatformName }),
  );
  return {
    current,
    currentVersion:
      current.id === "bun"
        ? ((process.versions as Readonly<Record<string, string | undefined>>)
            .bun ?? "unknown")
        : (process.versions.node ?? "unknown"),
    requested: request,
    availability,
    differences,
    switches,
    satisfied,
    platform: sqlitePlatformName,
    hazards,
    // The capabilities a probe can measure **on this platform**. A probe
    // that only runs on Windows is not "measured" on a Linux machine, and
    // saying it is would be the same mistake the capability gate used to
    // make: a check that did not happen, described as one that did.
    measured: measurableCapabilities(platform),
    // The capabilities that are measured somewhere else, so a reader on
    // this platform can tell the difference between "nobody checks it"
    // and "it is checked on another platform".
    measuredElsewhere: probedCapabilities().filter(
      (capability) => !measurableCapabilities(platform).includes(capability),
    ),
  };
}

/**
 * The report as text.
 *
 * The format is a plain, line-oriented list: it is read in a terminal, and
 * it is also the text a CI job can paste into an annotation.
 */
export function formatRuntimeReport(report: RuntimeReport): string {
  const lines: string[] = [];
  lines.push("No Wave runtime");
  lines.push("=================");
  lines.push(
    `current      ${runtimeDisplayName(report.current.id)} ${report.currentVersion} (${report.current.binary})`,
  );
  for (const entry of report.availability) {
    const state = entry.available ? (entry.binary ?? "found") : "not installed";
    lines.push(
      `available    ${runtimeDisplayName(entry.id).padEnd(7)} ${state}`,
    );
  }
  if (report.requested !== "auto") {
    const state = report.satisfied ? "available" : "NOT available";
    lines.push(`requested    ${report.requested} (${state})`);
  }
  lines.push("");
  if (report.differences.length === 0) {
    lines.push(
      "The two runtimes behave the same in every way this repository measures.",
    );
  } else {
    lines.push("Where the two runtimes differ:");
    for (const difference of report.differences) {
      lines.push(`- ${difference.title}`);
      lines.push(
        `    Node.js: ${capabilityAnswer("node", difference.id, report.platform).detail}`,
      );
      lines.push(
        `    Bun:     ${capabilityAnswer("bun", difference.id, report.platform).detail}`,
      );
      lines.push(`    -> ${difference.remedy}`);
      // A difference that a probe measures is one that somebody checks;
      // one that no probe measures is a claim that only a person can
      // keep true. Saying which is which is the whole point of the
      // doctor: a reader should know how much to trust the line above.
      lines.push(
        report.measured.includes(difference.id)
          ? `    (measured by \`pnpm runtime:capabilities\`; ${difference.evidence})`
          : report.measuredElsewhere.includes(difference.id)
            ? `    (measured by \`pnpm runtime:capabilities\` on another platform; ${difference.evidence})`
            : `    (written down, not measured; ${difference.evidence})`,
      );
    }
  }
  lines.push("");
  const applying = report.hazards.filter((hazard) => hazard.applies);
  const elsewhere = report.hazards.filter((hazard) => !hazard.applies);
  if (applying.length > 0) {
    lines.push(
      `Refused on ${report.platform} (a known defect, not a preference):`,
    );
    for (const hazard of applying) {
      lines.push(`- ${hazard.id}: ${hazard.symptom}`);
      lines.push(`    -> ${hazard.remedy}`);
    }
  } else if (report.hazards.length === 0) {
    lines.push("No runtime defect is known for this repository.");
  } else {
    lines.push(
      `No runtime is refused on ${report.platform}. The defects known elsewhere:`,
    );
    for (const hazard of elsewhere) {
      lines.push(`- ${hazard.id}: ${hazard.symptom}`);
      lines.push(`    -> ${hazard.remedy}`);
    }
  }
  lines.push("");
  lines.push("How to switch:");
  for (const line of report.switches) lines.push(`- ${line}`);
  return lines.join("\n");
}

/**
 * The report as JSON.
 *
 * The doctor is read by people, but a deployment reads it with a script:
 * "does this image have the runtime it was asked for, and is that runtime
 * refused here?". The JSON form answers both without parsing prose.
 */
export function formatRuntimeReportJson(report: RuntimeReport): string {
  return JSON.stringify(
    {
      current: {
        runtime: report.current.id,
        version: report.currentVersion,
        binary: report.current.binary,
      },
      requested: report.requested,
      satisfied: report.satisfied,
      platform: report.platform,
      availability: report.availability.map((entry) => ({
        runtime: entry.id,
        available: entry.available,
        binary: entry.binary,
      })),
      differences: report.differences.map((difference) => ({
        capability: difference.id,
        title: difference.title,
        node: difference.node.detail,
        bun: difference.bun.detail,
        remedy: difference.remedy,
        measured: report.measured.includes(difference.id),
        measuredElsewhere: report.measuredElsewhere.includes(difference.id),
      })),
      hazards: report.hazards.map((hazard) => ({
        id: hazard.id,
        applies: hazard.applies,
        symptom: hazard.symptom,
        remedy: hazard.remedy,
      })),
      measured: report.measured,
      measuredElsewhere: report.measuredElsewhere,
      switches: report.switches,
    },
    null,
    2,
  );
}

/**
 * The request the doctor was given.
 *
 * The option wins over the environment, exactly as in the launcher: the two
 * must never disagree about what the user asked for.
 */
export function doctorRuntimeRequest({
  optionValue,
  environment = process.env,
}: {
  readonly optionValue?: string | undefined;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}): RuntimeRequest {
  if (optionValue !== undefined) return parseRuntimeRequest(optionValue);
  return parseRuntimeRequest(readRuntimeEnvironment(environment).request);
}
