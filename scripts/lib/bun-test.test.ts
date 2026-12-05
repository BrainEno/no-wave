/**
 * The Bun pilot's runner settings, and the guarantee that it runs the same
 * files the Node runner runs.
 *
 * The pilot is only meaningful if Bun executes exactly the Node suite. Two
 * things could break that silently: Bun's own file discovery (it would pick
 * up files the Node run does not) and Bun's runner defaults (one process for
 * every file, and a five-second timeout). The first is closed by passing the
 * file list explicitly; the second by the flags in `scripts/lib/bun-test.ts`.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { BUN_TEST_TIMEOUT_MS, bunTestArguments } from "./bun-test.ts";
import { discoverTests, nodeTestArguments } from "./test-discovery.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("the Bun pilot runs exactly the files the Node runner runs", () => {
  for (const group of ["root", "web-http", "api-unit", "web"] as const) {
    const bun = bunTestArguments(group, root);
    const node = nodeTestArguments(group, root, false);
    const bunFiles = bun.filter((argument) => argument.endsWith(".test.ts"));
    const nodeFiles = node.filter((argument) => argument.endsWith(".test.ts"));
    assert.deepEqual(
      bunFiles.map((file) => file.slice(root.length)),
      nodeFiles.map((file) => file.slice(root.length)),
      `the Bun and Node file lists differ for ${group}`,
    );
    assert.deepEqual(
      bunFiles,
      discoverTests(group, root).map((file) => join(root, file)),
    );
  }
});

test("the pilot restores Node's process isolation and does not impose Node's missing timeout", () => {
  const [command, ...flags] = bunTestArguments("web-http", root);
  assert.equal(command, "test");
  // Node gives every file its own process; Bun needs to be told.
  assert.ok(flags.includes("--isolate"), "the pilot must isolate test files");
  // Bun times a test out after five seconds; Node has no default timeout.
  assert.ok(
    flags.includes(`--timeout=${BUN_TEST_TIMEOUT_MS}`),
    "the pilot must raise Bun's default timeout",
  );
  assert.ok(BUN_TEST_TIMEOUT_MS > 5000, "Bun's own default is 5000 ms");
});

test("the pilot refuses a group with no tests instead of running nothing", () => {
  assert.throws(
    () => bunTestArguments("does-not-exist" as "root", root),
    /Unknown test group/,
  );
});
