/**
 * Run a discovery group with Bun's test runner.
 *
 * The Node suite stays the gate: `pnpm test` is unchanged, and this script is
 * the Bun pilot's entry point (ADR 0060). It exists so the migration can be
 * observed without changing what the repository considers verified.
 *
 * The runner is Bun itself, so the script has to be started by Bun:
 *
 *     bun scripts/test-bun.ts web-http
 *
 * The file list comes from the same discovery the Node runner uses, so both
 * runners execute the same files. The differences between the runners that
 * Bun cannot change — its own process model and its default timeout — are
 * corrected in `scripts/lib/bun-test.ts` rather than in the assertions.
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { bunTestArguments } from "./lib/bun-test.ts";
import { TEST_GROUPS, type TestGroup } from "./lib/test-discovery.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The Bun binary that started this script. */
function bunBinary(): string {
  const binary = process.versions.bun ? process.execPath : "";
  if (!binary)
    throw new Error(
      "This script must be started by Bun: bun scripts/test-bun.ts <group>",
    );
  return binary;
}

/** Run one discovery group with Bun and return its exit code. */
export async function runBunTests(group: TestGroup): Promise<number> {
  const args = bunTestArguments(group, root);
  return await new Promise<number>((resolveExit, reject) => {
    const child = spawn(bunBinary(), args, {
      cwd: root,
      stdio: "inherit",
      shell: false,
      env: process.env,
    });
    const interrupt = () => child.kill("SIGINT");
    const terminate = () => child.kill("SIGTERM");
    const detach = () => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
    };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    child.once("error", (error) => {
      detach();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      detach();
      resolveExit(code ?? (signal === "SIGINT" ? 130 : 143));
    });
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [group] = process.argv.slice(2);
  if (!group || !(TEST_GROUPS as readonly string[]).includes(group)) {
    console.error(`Usage: bun scripts/test-bun.ts ${TEST_GROUPS.join("|")}`);
    process.exitCode = 1;
  } else {
    try {
      process.exitCode = await runBunTests(group as TestGroup);
    } catch (error) {
      console.error(
        error instanceof Error ? error.message : "Unable to run the Bun tests.",
      );
      process.exitCode = 1;
    }
  }
}
