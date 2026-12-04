/**
 * The Bun test runner's arguments, built from the same discovery as Node's.
 *
 * The repository's tests are `node:test` files. Bun 1.4.5 runs them through
 * its own runner, which understands `node:test`'s API, but its defaults are
 * not Node's defaults:
 *
 * - Bun runs every file in one process unless `--isolate` is given, while
 *   Node's `--test` gives each file its own process. A file that leaves a
 *   global behind therefore leaks into the next file under Bun and does not
 *   under Node. `--isolate` restores Node's isolation.
 * - Bun times a test out after 5 seconds; Node has no default timeout. The
 *   suite's slow paths (the upstream timeout tests, for example) are longer
 *   than that, so the timeout is raised rather than the assertions weakened.
 *
 * The discovery itself is *not* reimplemented here: the same
 * `discoverTests` produces the file list, so the Bun pilot runs exactly the
 * files the Node run runs (ADR 0060).
 */
import { join } from "node:path";

import { discoverTests, type TestGroup } from "./test-discovery.ts";

/**
 * The per-test timeout, in milliseconds.
 *
 * Node's runner has no default timeout, so this is Bun's limit set to a
 * value that cannot turn a slow-but-correct test into a failure. It is not
 * a licence to write slow tests: the Node suite still has no timeout at all.
 */
export const BUN_TEST_TIMEOUT_MS = 120_000;

/**
 * The arguments `bun test` is called with for one discovery group.
 *
 * The file list is passed explicitly, in the same order as the Node run, so
 * Bun's own file discovery cannot widen or narrow what the pilot executes.
 */
export function bunTestArguments(group: TestGroup, root: string): string[] {
  const files = discoverTests(group, root);
  if (!files.length) throw new Error(`No tests discovered for ${group}.`);
  return [
    "test",
    "--isolate",
    `--timeout=${BUN_TEST_TIMEOUT_MS}`,
    ...files.map((file) => join(root, file)),
  ];
}
