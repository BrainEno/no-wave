/**
 * The doctor: what it reports, and what it refuses to claim.
 *
 * The doctor is a report, so its contract is about *content*: the runtimes
 * that are installed, the differences between them, the commands that switch,
 * and an exit code that says whether the requested runtime is there.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRuntimeReport,
  formatRuntimeReportJson,
  doctorRuntimeRequest,
  formatRuntimeReport,
} from "./runtime-doctor.ts";

/** An environment with nothing installed but the current process. */
const bare = {
  environment: {},
  execPath: "/usr/local/bin/node",
  searchPath: "",
  currentRuntime: "node" as const,
  platform: "linux" as const,
  isExecutable: () => false,
};

test("the report names the runtime that asks and the ones that are installed", () => {
  const report = buildRuntimeReport(bare);
  assert.equal(report.current.id, "node");
  assert.equal(report.current.binary, "/usr/local/bin/node");
  assert.deepEqual(
    report.availability.map((entry) => [entry.id, entry.available]),
    [
      ["node", true],
      ["bun", false],
    ],
  );
});

test("a runtime that is not installed is reported, not raised", () => {
  const report = buildRuntimeReport({ ...bare, request: "bun" });
  assert.equal(report.satisfied, false);
  const bun = report.availability.find((entry) => entry.id === "bun");
  assert.equal(bun?.available, false);
  assert.equal(bun?.binary, null);
});

test("a request that is satisfied reports it", () => {
  const report = buildRuntimeReport({
    ...bare,
    request: "node",
    isExecutable: (path: string) => path === "/opt/node/bin/node",
    environment: { NW_NODE_BINARY: "/opt/node/bin/node" },
  });
  assert.equal(report.satisfied, true);
});

test("the report lists the differences between the two runtimes", () => {
  const report = buildRuntimeReport(bare);
  assert.ok(report.differences.length > 0);
  const ids = report.differences.map((capability) => capability.id);
  assert.ok(ids.includes("use-system-ca"));
  assert.ok(ids.includes("env-file-if-exists"));
});

test("the differences are the ones **on this platform**", () => {
  // Bun's `--watch` restart is the case that needs this: on POSIX it
  // replaces the running process, and on Windows it starts a new one —
  // exactly as Node does there. A report that listed the difference on
  // Windows would describe something this machine does not do.
  const posix = buildRuntimeReport({ ...bare, platform: "linux" });
  assert.ok(
    posix.differences.some((capability) => capability.id === "watch"),
    "on POSIX the restart happens in a different process",
  );
  const windows = buildRuntimeReport({ ...bare, platform: "win32" });
  assert.equal(
    windows.differences.some((capability) => capability.id === "watch"),
    false,
    "on Windows both runtimes start a new process",
  );
  // The sentence the reader sees is the one for the platform too.
  const text = formatRuntimeReport(windows);
  assert.ok(
    !text.includes("in the process that was already running"),
    "the POSIX sentence must not be printed on Windows",
  );
});

test("the report says how to switch", () => {
  const report = buildRuntimeReport(bare);
  const text = report.switches.join("\n");
  assert.match(text, /--nw-runtime bun/);
  assert.match(text, /NW_RUNTIME=bun/);
  assert.match(text, /NW_NODE_BINARY/);
  assert.match(text, /NW_BUN_BINARY/);
});

test("the formatted report is readable and complete", () => {
  const report = buildRuntimeReport(bare);
  const text = formatRuntimeReport(report);
  assert.match(text, /current {6}Node\.js/);
  assert.match(text, /available {4}Node\.js/);
  assert.match(text, /available {4}Bun {5}not installed/);
  assert.match(text, /Where the two runtimes differ:/);
  assert.match(text, /Node\.js:/);
  assert.match(text, /Bun {5}/);
  assert.match(text, /How to switch:/);
});

test("the report names the platform and the combinations that are refused there", () => {
  const linux = buildRuntimeReport({ platform: "linux" });
  assert.equal(linux.platform, "linux");
  // Linux is not affected by the Windows-only defect, so nothing is refused.
  assert.deepEqual(
    linux.hazards.filter((hazard) => hazard.applies).map((hazard) => hazard.id),
    [],
  );

  const windows = buildRuntimeReport({ platform: "win32" });
  assert.equal(windows.platform, "win32");
  const refused = windows.hazards.filter((hazard) => hazard.applies);
  assert.equal(refused.length, 1);
  assert.equal(refused[0]!.id, "bun-windows-unvalidated");
  assert.match(refused[0]!.remedy, /PostgreSQL/);
});

test("the report says which combinations are refused, even when they do not apply here", () => {
  const report = buildRuntimeReport({ platform: "linux" });
  // The user still learns that Bun is refused on Windows: that is what
  // decides whether the switch is worth making at all.
  const ids = report.hazards.map((hazard) => hazard.id);
  assert.ok(ids.includes("bun-windows-unvalidated"));
  const text = formatRuntimeReport(report);
  assert.match(text, /No runtime is refused on linux/);
});

test("the refused combinations are named in the readable report", () => {
  const text = formatRuntimeReport(buildRuntimeReport({ platform: "win32" }));
  assert.match(text, /Refused on win32/);
  assert.match(text, /bun-windows-unvalidated/);
  assert.match(text, /EBUSY/);
});

test("the JSON report answers the questions a deployment asks", () => {
  const report = buildRuntimeReport({ request: "bun", platform: "linux" });
  const parsed = JSON.parse(formatRuntimeReportJson(report)) as {
    current: { runtime: string; version: string };
    requested: string;
    satisfied: boolean;
    platform: string;
    availability: { runtime: string; available: boolean }[];
    differences: { capability: string; remedy: string }[];
    hazards: { id: string; applies: boolean }[];
    switches: string[];
  };
  assert.ok(["node", "bun"].includes(parsed.current.runtime));
  assert.ok(parsed.current.version.length > 0);
  assert.equal(parsed.requested, "bun");
  assert.equal(typeof parsed.satisfied, "boolean");
  assert.equal(parsed.platform, "linux");
  assert.equal(parsed.availability.length, 2);
  assert.ok(parsed.differences.length > 0);
  assert.ok(parsed.differences.every((entry) => entry.remedy.length > 0));
  assert.ok(parsed.hazards.length > 0);
  assert.ok(parsed.switches.length > 0);
});

test("the doctor's request follows the same precedence as the launcher's", () => {
  assert.equal(
    doctorRuntimeRequest({
      optionValue: "bun",
      environment: { NW_RUNTIME: "node" },
    }),
    "bun",
  );
  assert.equal(
    doctorRuntimeRequest({ environment: { NW_RUNTIME: "bun" } }),
    "bun",
  );
  assert.equal(doctorRuntimeRequest({ environment: {} }), "auto");
  assert.throws(
    () => doctorRuntimeRequest({ optionValue: "deno" }),
    /Unknown runtime/,
  );
});
