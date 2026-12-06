/**
 * `pnpm runtime:doctor` — what the runtimes can do here, and how to switch.
 *
 * The command reports; it never changes anything. It exists because the
 * runtime switch is only fair to the user if they can see what it does
 * before they use it: which runtimes are installed, where they came from,
 * which behaviours differ, and the exact commands that select one.
 *
 * `--runtime node|bun` states the runtime the caller intends to use; the
 * process then exits non-zero when that runtime is not installed, which
 * makes the doctor usable as a precondition check in a script.
 *
 * `--json` prints the same report as JSON, for the callers that are not a
 * person: a deployment checking whether the image it just pulled can serve
 * under the runtime it asked for.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildRuntimeReport,
  doctorRuntimeRequest,
  formatRuntimeReport,
  formatRuntimeReportJson,
} from "./lib/runtime-doctor.ts";
import { RUNTIME_OPTION } from "./lib/runtime-target.ts";

/** The spellings the doctor accepts for the runtime option. */
export const DOCTOR_RUNTIME_OPTIONS = ["--runtime", RUNTIME_OPTION] as const;

/** Parse the doctor's own options. */
export function parseDoctorArguments(argv: readonly string[]): {
  readonly request?: string;
  readonly json?: boolean;
  readonly error?: string;
} {
  let request: string | undefined;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--json") {
      json = true;
      continue;
    }
    const option = DOCTOR_RUNTIME_OPTIONS.find(
      (candidate) =>
        argument === candidate || argument.startsWith(`${candidate}=`),
    );
    if (option) {
      const value = argument.startsWith(`${option}=`)
        ? argument.slice(option.length + 1)
        : argv[index + 1];
      if (value === undefined) {
        return { error: `${option} needs a value: node or bun.` };
      }
      if (!argument.startsWith(`${option}=`)) index += 1;
      request = value;
      continue;
    }
    return { error: `Unknown option "${argument}".` };
  }
  return request === undefined && !json ? {} : { request, json };
}

/** Run the doctor and return the exit code. */
export function runDoctor(argv: readonly string[]): number {
  const parsed = parseDoctorArguments(argv);
  if (parsed.error) {
    process.stderr.write(`error   ${parsed.error}\n`);
    return 2;
  }
  let request;
  try {
    request = doctorRuntimeRequest({ optionValue: parsed.request });
  } catch (cause) {
    process.stderr.write(
      `error   ${cause instanceof Error ? cause.message : "Unknown runtime."}\n`,
    );
    return 2;
  }
  const report = buildRuntimeReport({ request });
  process.stdout.write(
    `${parsed.json ? formatRuntimeReportJson(report) : formatRuntimeReport(report)}\n`,
  );
  return report.satisfied ? 0 : 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = runDoctor(process.argv.slice(2));
}
