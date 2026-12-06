/**
 * The launcher's own grammar, unit tested.
 *
 * The launcher is what every API command now goes through, so its rules are
 * stated here rather than discovered by a failing deployment: a missing env
 * file is not an error, the shell wins over the files, and the later file
 * wins over the earlier one (ADR 0060).
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  existingEnvFiles,
  parseRunArguments,
  resolveRunRuntime,
  runCommand,
} from "./lib/run-launcher.ts";

test("the launcher reads the env files, the runtime flags and the command", () => {
  const plan = parseRunArguments([
    "--nw-env-file",
    "../../.env",
    "--nw-env-file",
    "../../.env.local",
    "--watch",
    "src/server.ts",
    "--port",
    "4000",
  ]);
  assert.deepEqual(plan.envFiles, ["../../.env", "../../.env.local"]);
  assert.deepEqual(plan.runtimeFlags, ["--watch"]);
  assert.deepEqual(plan.command, ["src/server.ts", "--port", "4000"]);
});

test("an env file may also be named with an equals sign", () => {
  const plan = parseRunArguments(["--nw-env-file=../../.env", "src/server.ts"]);
  assert.deepEqual(plan.envFiles, ["../../.env"]);
  assert.deepEqual(plan.runtimeFlags, []);
  assert.deepEqual(plan.command, ["src/server.ts"]);
});

test("the command starts at the first token that is not an option", () => {
  const plan = parseRunArguments([
    "--nw-env-file",
    ".env",
    "src/server.ts",
    "--nw-env-file",
    "later",
  ]);
  assert.deepEqual(plan.envFiles, [".env"]);
  // Everything after the script belongs to the script, flags included.
  assert.deepEqual(plan.command, ["src/server.ts", "--nw-env-file", "later"]);
});

test("an option without a value is refused instead of guessed", () => {
  assert.throws(() => parseRunArguments(["--nw-env-file"]), /needs a value/);
});

test("the launcher reads the runtime it is asked for", () => {
  const plan = parseRunArguments(["--nw-runtime", "bun", "src/server.ts"]);
  assert.equal(plan.runtime, "bun");
  assert.deepEqual(plan.command, ["src/server.ts"]);
});

test("the runtime may also be named with an equals sign", () => {
  const plan = parseRunArguments(["--nw-runtime=node", "src/server.ts"]);
  assert.equal(plan.runtime, "node");
});

test("the runtime defaults to the one that runs the launcher", () => {
  const plan = parseRunArguments(["src/server.ts"]);
  assert.equal(plan.runtime, "auto");
  assert.equal(resolveRunRuntime(plan, {}), "auto");
});

test("the runtime variable applies when the command line says nothing", () => {
  const plan = parseRunArguments(["src/server.ts"]);
  assert.equal(resolveRunRuntime(plan, { NW_RUNTIME: "bun" }), "bun");
});

test("the runtime option wins over the runtime variable", () => {
  const plan = parseRunArguments(["--nw-runtime", "node", "src/server.ts"]);
  assert.equal(resolveRunRuntime(plan, { NW_RUNTIME: "bun" }), "node");
});

test("an unknown runtime is refused instead of falling back", () => {
  assert.throws(
    () => parseRunArguments(["--nw-runtime", "deno", "src/server.ts"]),
    /Unknown runtime "deno"/,
  );
  assert.throws(
    () => parseRunArguments(["--nw-runtime"]),
    /--nw-runtime needs a value/,
  );
});

test("a launcher without a script is refused", () => {
  assert.throws(() => parseRunArguments([]), /No script to run/);
  assert.throws(
    () => parseRunArguments(["--nw-env-file", ".env"]),
    /No script to run/,
  );
});

test("only the env files that are really there are loaded", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nw-run-env-"));
  const present = join(directory, ".env");
  await writeFile(present, "FOO=bar\n");
  const files = existingEnvFiles(
    [present, join(directory, ".env.local"), join(directory, "absent.env")],
    directory,
  );
  assert.deepEqual(files, [present]);
});

test("the command line carries the env files first, then the runtime flags", () => {
  const plan = parseRunArguments([
    "--nw-env-file",
    "/repo/.env",
    "--watch",
    "src/server.ts",
  ]);
  assert.deepEqual(runCommand(plan, ["/repo/.env"]), [
    "--env-file=/repo/.env",
    "--watch",
    "src/server.ts",
  ]);
});
