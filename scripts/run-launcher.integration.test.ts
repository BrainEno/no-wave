/**
 * The launcher, exercised by the runtimes it is meant to serve.
 *
 * The unit tests in `scripts/run.test.ts` state the launcher's grammar. They
 * do not prove that a runtime accepts the command line the launcher builds,
 * and the two runtimes disagree about missing env files: Node's `--env-file`
 * refuses a file that is not there (exit code 9) while Bun's tolerates it, and
 * Bun's `--env-file-if-exists` ignores an existing file *silently* (audit
 * F.2.4). The launcher exists because of that disagreement, so the disagreement
 * itself has to be tested — with the real runtimes, not a mock.
 *
 * The Bun half is skipped when Bun is not installed. The Node half always
 * runs, so the launcher is never green only because a runtime was missing.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const launcher = join(repositoryRoot, "scripts", "run.ts");

/** The probe prints the environment it was given, as one JSON line. */
const PROBE = `console.log(
  JSON.stringify({
    first: process.env.LAUNCHER_FIRST,
    second: process.env.LAUNCHER_SECOND,
    only: process.env.LAUNCHER_ONLY,
  }),
);
`;

type Probe = { first?: string; second?: string; only?: string };

/** The Bun binary, when this machine has one. */
function bunBinary(): string | null {
  const explicit = process.env.BUN_BINARY;
  if (explicit && existsSync(explicit)) return explicit;
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    for (const name of ["bun", "bun.exe"]) {
      const candidate = join(directory, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Run the launcher with a runtime and read the probe's answer. */
function runProbe(
  runtime: string,
  envFiles: readonly string[],
  environment: NodeJS.ProcessEnv,
): Probe {
  const directory = mkdtempSync(join(tmpdir(), "nw-launcher-"));
  const probe = join(directory, "probe.ts");
  writeFileSync(probe, PROBE);
  const stdout = execFileSync(
    runtime,
    [launcher, ...envFiles.flatMap((file) => ["--nw-env-file", file]), probe],
    {
      cwd: directory,
      env: { ...process.env, ...environment },
      encoding: "utf8",
    },
  );
  return JSON.parse(stdout.trim()) as Probe;
}

/** A directory with two env files: an earlier one and a later one. */
function envFixture(): { directory: string; first: string; second: string } {
  const directory = mkdtempSync(join(tmpdir(), "nw-launcher-env-"));
  const first = join(directory, ".env");
  const second = join(directory, ".env.local");
  writeFileSync(
    first,
    "LAUNCHER_FIRST=from-first\nLAUNCHER_SECOND=from-first\n",
  );
  writeFileSync(second, "LAUNCHER_SECOND=from-second\n");
  return { directory, first, second };
}

const runtimes = [
  { name: "Node.js", command: process.execPath, available: true },
  { name: "Bun", command: bunBinary(), available: bunBinary() !== null },
];

for (const runtime of runtimes) {
  test(
    `the launcher loads the env files that exist (${runtime.name})`,
    { skip: runtime.available ? false : `${runtime.name} is not installed` },
    () => {
      const { first, second } = envFixture();
      const probe = runProbe(runtime.command!, [first, second], {});
      assert.equal(probe.first, "from-first");
      // The later file wins over the earlier one.
      assert.equal(probe.second, "from-second");
    },
  );

  test(
    `the launcher skips an env file that is not there (${runtime.name})`,
    { skip: runtime.available ? false : `${runtime.name} is not installed` },
    () => {
      const { first } = envFixture();
      const absent = join(first, "..", ".env.absent");
      const probe = runProbe(runtime.command!, [first, absent], {});
      assert.equal(probe.first, "from-first");
    },
  );

  test(
    `the shell environment wins over the env files (${runtime.name})`,
    { skip: runtime.available ? false : `${runtime.name} is not installed` },
    () => {
      const { first, second } = envFixture();
      const probe = runProbe(runtime.command!, [first, second], {
        LAUNCHER_FIRST: "from-shell",
      });
      assert.equal(probe.first, "from-shell");
      // A variable the shell does not set still comes from the files.
      assert.equal(probe.second, "from-second");
    },
  );
}

test("the launcher reports the script's own exit code", () => {
  const directory = mkdtempSync(join(tmpdir(), "nw-launcher-code-"));
  const script = join(directory, "fail.ts");
  writeFileSync(script, "process.exit(7);\n");
  assert.throws(
    () =>
      execFileSync(process.execPath, [launcher, script], {
        cwd: directory,
        stdio: "pipe",
      }),
    (error: unknown) => {
      const status = (error as { status?: number }).status;
      assert.equal(status, 7);
      return true;
    },
  );
});
