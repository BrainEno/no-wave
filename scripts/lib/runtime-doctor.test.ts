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
