/**
 * The runtime switch: which runtime, which binary, and what happens when it
 * cannot be found.
 *
 * The unit tests here are about the *rules*; `scripts/runtime-switch.integration.test.ts`
 * proves the same rules against the real runtimes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  currentRuntimeId,
  describeRuntime,
  isExecutableFile,
  parseRuntimeRequest,
  readRuntimeEnvironment,
  resolveRuntime,
  runtimeBinaryCandidates,
  runtimeCommandLine,
  runtimeDisplayName,
  runtimeRequestFrom,
  RUNTIME_BINARY_VARIABLES,
  RUNTIME_IDS,
  RUNTIME_OPTION,
  RUNTIME_SETTING_NAMES,
  RUNTIME_VARIABLE,
} from "./runtime-target.ts";

const here = dirname(fileURLToPath(import.meta.url));

test("the current runtime is read from the versions the process reports", () => {
  assert.equal(currentRuntimeId({ bun: "1.4.5" }), "bun");
  assert.equal(currentRuntimeId({ node: "v24.23.0" }), "node");
  assert.equal(currentRuntimeId({}), "node");
  // An empty string is not a version: a runtime that reported one would be
  // reported as the other one rather than as itself.
  assert.equal(currentRuntimeId({ bun: "" }), "node");
});

test("a runtime request is one of the known runtimes, or auto", () => {
  assert.equal(parseRuntimeRequest(undefined), "auto");
  assert.equal(parseRuntimeRequest(null), "auto");
  assert.equal(parseRuntimeRequest(""), "auto");
  assert.equal(parseRuntimeRequest("  "), "auto");
  assert.equal(parseRuntimeRequest("auto"), "auto");
  assert.equal(parseRuntimeRequest("node"), "node");
  assert.equal(parseRuntimeRequest("BUN"), "bun");
  assert.equal(parseRuntimeRequest(" bun "), "bun");
  assert.throws(() => parseRuntimeRequest("deno"), /Unknown runtime "deno"/);
});

test("the auto request keeps the runtime that asks", () => {
  const resolution = resolveRuntime({
    request: "auto",
    currentRuntime: "bun",
    execPath: "/opt/bun/bin/bun",
  });
  assert.equal(resolution.id, "bun");
  assert.equal(resolution.binary, "/opt/bun/bin/bun");
  assert.equal(resolution.source, "current");
});

test("an explicit binary path is used verbatim", () => {
  const resolution = resolveRuntime({
    request: "bun",
    environment: { NW_BUN_BINARY: "/opt/bun/bin/bun" },
    currentRuntime: "node",
    execPath: "/usr/bin/node",
    isExecutable: () => true,
  });
  assert.equal(resolution.binary, "/opt/bun/bin/bun");
  assert.equal(resolution.source, "explicit");
});

test("an explicit binary path that is not executable is an error", () => {
  assert.throws(
    () =>
      resolveRuntime({
        request: "bun",
        environment: { NW_BUN_BINARY: "/nowhere/bun" },
        currentRuntime: "node",
        isExecutable: () => false,
      }),
    /NW_BUN_BINARY points at \/nowhere\/bun/,
  );
});

test("the current process is used when it already is the requested runtime", () => {
  const resolution = resolveRuntime({
    request: "node",
    currentRuntime: "node",
    execPath: "/usr/local/bin/node",
    searchPath: "",
    isExecutable: () => false,
  });
  assert.equal(resolution.binary, "/usr/local/bin/node");
  assert.equal(resolution.source, "current");
});

test("the first executable on PATH is used when the current process is another runtime", () => {
  const resolution = resolveRuntime({
    request: "bun",
    currentRuntime: "node",
    execPath: "/usr/local/bin/node",
    searchPath: ["/empty", "/opt/bun/bin"].join(":"),
    isExecutable: (path) => path === "/opt/bun/bin/bun",
  });
  assert.equal(resolution.binary, "/opt/bun/bin/bun");
  assert.equal(resolution.source, "path");
});

test("a runtime that is not installed is an error that names the remedy", () => {
  assert.throws(
    () =>
      resolveRuntime({
        request: "bun",
        currentRuntime: "node",
        searchPath: "",
        isExecutable: () => false,
      }),
    /Bun is not available\. Put bun on PATH, or point NW_BUN_BINARY/,
  );
});

test("the command line is the binary followed by the runtime's arguments", () => {
  const resolution = resolveRuntime({
    request: "node",
    currentRuntime: "node",
    execPath: "/usr/local/bin/node",
  });
  assert.deepEqual(
    runtimeCommandLine({
      resolution,
      command: ["--env-file=/tmp/.env", "src/server.ts"],
    }),
    ["/usr/local/bin/node", "--env-file=/tmp/.env", "src/server.ts"],
  );
});

test("the command-line option wins over the environment variable", () => {
  assert.equal(
    runtimeRequestFrom({
      optionValue: "bun",
      environment: { NW_RUNTIME: "node" },
    }),
    "bun",
  );
  assert.equal(
    runtimeRequestFrom({ environment: { NW_RUNTIME: "bun" } }),
    "bun",
  );
  assert.equal(runtimeRequestFrom({ environment: {} }), "auto");
});

test("the environment is read with the names the documentation uses", () => {
  const environment = readRuntimeEnvironment({
    NW_RUNTIME: "bun",
    NW_NODE_BINARY: "/usr/bin/node",
    NW_BUN_BINARY: "/usr/bin/bun",
  });
  assert.equal(environment.request, "bun");
  assert.equal(environment.nodeBinary, "/usr/bin/node");
  assert.equal(environment.bunBinary, "/usr/bin/bun");
});

test("the constants and the names the configuration scan reads agree", () => {
  assert.equal(RUNTIME_VARIABLE, RUNTIME_SETTING_NAMES.request);
  assert.equal(RUNTIME_BINARY_VARIABLES.node, RUNTIME_SETTING_NAMES.node);
  assert.equal(RUNTIME_BINARY_VARIABLES.bun, RUNTIME_SETTING_NAMES.bun);
  // The configuration scan reads the *literals* in the source. A constant that
  // drifted away from them would make the inventory lie.
  const source = readFileSync(join(here, "runtime-target.ts"), "utf8");
  for (const name of Object.values(RUNTIME_SETTING_NAMES)) {
    assert.ok(
      source.includes(`env["${name}"]`),
      `${name} is not read literally in runtime-target.ts`,
    );
  }
});

test("the runtime ids and their binary names are stable", () => {
  assert.deepEqual([...RUNTIME_IDS], ["node", "bun"]);
  assert.equal(runtimeDisplayName("bun"), "Bun");
  assert.equal(runtimeDisplayName("node"), "Node.js");
  assert.deepEqual(runtimeBinaryCandidates("bun", "linux"), ["bun"]);
  assert.deepEqual(runtimeBinaryCandidates("bun", "win32"), [
    "bun.exe",
    "bun.cmd",
    "bun",
  ]);
});

test("a file that exists but cannot be executed is not a runtime binary", () => {
  const path = resolve(here, "runtime-target.ts");
  assert.equal(
    isExecutableFile(
      path,
      process.platform,
      () => true,
      () => false,
    ),
    false,
  );
  assert.equal(
    isExecutableFile(
      path,
      process.platform,
      () => true,
      () => true,
    ),
    true,
  );
  assert.equal(
    isExecutableFile(
      path,
      process.platform,
      () => false,
      () => true,
    ),
    false,
  );
});

test("the executable rule is the platform's, and both are asked about", () => {
  // POSIX answers with the executable bit; Windows answers with the
  // extension. The same repository must not answer this question two
  // ways, so the rule lives in one place and both platforms are asked
  // about it — whichever one the test happens to run on.
  const path = resolve(here, "runtime-target.ts");
  assert.equal(
    isExecutableFile(
      path,
      "linux",
      () => true,
      () => true,
    ),
    true,
    "on POSIX the executable bit decides",
  );
  assert.equal(
    isExecutableFile(
      path,
      "win32",
      () => true,
      () => true,
    ),
    false,
    "on Windows the extension decides, and a TypeScript file has none",
  );
  assert.equal(
    isExecutableFile(
      `${path}.exe`,
      "win32",
      () => true,
      () => true,
    ),
    true,
    "on Windows the extension decides",
  );
  assert.equal(
    isExecutableFile(
      `${path}.exe`,
      "win32",
      () => false,
      () => true,
    ),
    false,
    "a runnable name that is not there is not runnable",
  );
});

test("the description says which copy of the runtime will run", () => {
  const current = resolveRuntime({
    request: "auto",
    currentRuntime: "node",
    execPath: "/usr/local/bin/node",
  });
  assert.equal(describeRuntime(current), "Node.js (this process)");
  const explicit = resolveRuntime({
    request: "bun",
    environment: { NW_BUN_BINARY: "/opt/bun/bin/bun" },
    currentRuntime: "node",
    isExecutable: () => true,
  });
  assert.equal(describeRuntime(explicit), "Bun (/opt/bun/bin/bun)");
});

test("the runtime option is a name no runtime claims", () => {
  assert.equal(RUNTIME_OPTION, "--nw-runtime");
  assert.notEqual(RUNTIME_OPTION, "--env-file");
});
