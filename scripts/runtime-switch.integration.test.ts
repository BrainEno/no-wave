/**
 * The runtime switch, exercised by the runtimes it switches between.
 *
 * The unit tests in `scripts/lib/runtime-target.test.ts` state the rules.
 * They cannot prove that the *other* runtime is really started, so this file
 * does: the launcher is asked for a runtime and a probe script reports which
 * runtime actually ran it.
 *
 * The Bun half is skipped when Bun is not installed. The Node half always
 * runs, so the switch is never green only because a runtime was missing.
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

/** The probe prints the runtime it ran under, as one JSON line. */
const PROBE = `console.log(
  JSON.stringify({
    runtime: typeof process.versions.bun === "string" ? "bun" : "node",
    version: process.versions.bun ?? process.versions.node,
  }),
);
`;

type Probe = { runtime: string; version: string };

/** The Bun binary, when this machine has one. */
function bunBinary(): string | null {
  const explicit = process.env.NW_BUN_BINARY ?? process.env.BUN_BINARY;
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

/** Run the launcher and read the probe's answer. */
function runProbe(
  launcherRuntime: string,
  arguments_: readonly string[],
  environment: NodeJS.ProcessEnv = {},
): Probe {
  const directory = mkdtempSync(join(tmpdir(), "nw-runtime-switch-"));
  const probe = join(directory, "probe.ts");
  writeFileSync(probe, PROBE);
  const stdout = execFileSync(
    launcherRuntime,
    [launcher, ...arguments_, probe],
    {
      cwd: directory,
      env: { ...process.env, ...environment },
      encoding: "utf8",
    },
  );
  return JSON.parse(stdout.trim()) as Probe;
}

const bun = bunBinary();

/** The runtime this test file itself runs under. */
const ownRuntime =
  typeof process.versions.bun === "string" && process.versions.bun.length > 0
    ? "bun"
    : "node";

/** The runtime that is *not* this one. */
const otherRuntime = ownRuntime === "bun" ? "node" : "bun";

test("the launcher keeps its own runtime when nothing asks for another", () => {
  // The launcher keeps the runtime it runs under, whatever that is: this
  // file may itself be running under Bun, and then "its own runtime" is Bun.
  const probe = runProbe(process.execPath, []);
  assert.equal(probe.runtime, ownRuntime);
});

test(
  "the launcher starts the other runtime when it is asked to",
  { skip: bun ? false : "Bun is not installed" },
  () => {
    const probe = runProbe(process.execPath, ["--nw-runtime", "bun"]);
    assert.equal(probe.runtime, "bun");
  },
);

test(
  "the runtime variable selects the runtime for a whole process tree",
  { skip: bun ? false : "Bun is not installed" },
  () => {
    const probe = runProbe(process.execPath, [], { NW_RUNTIME: "bun" });
    assert.equal(probe.runtime, "bun");
  },
);

test(
  "the command-line option wins over the runtime variable",
  { skip: bun ? false : "Bun is not installed" },
  () => {
    const probe = runProbe(process.execPath, ["--nw-runtime", "bun"], {
      NW_RUNTIME: "node",
    });
    assert.equal(probe.runtime, "bun");
  },
);

test(
  "Bun starts a script under Node.js when it is asked to",
  { skip: bun ? false : "Bun is not installed" },
  () => {
    const probe = runProbe(bun!, ["--nw-runtime", "node"]);
    assert.equal(probe.runtime, "node");
  },
);

test("a runtime that cannot be found fails with a remedy, not a silent fallback", () => {
  const directory = mkdtempSync(join(tmpdir(), "nw-runtime-missing-"));
  const probe = join(directory, "probe.ts");
  writeFileSync(probe, PROBE);
  // The runtime that is asked for is the one this process is *not*: a request
  // for the current runtime is always satisfied by the current process, so it
  // could not fail at all.
  const requested = otherRuntime;
  const variable = requested === "node" ? "NW_NODE_BINARY" : "NW_BUN_BINARY";
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [launcher, "--nw-runtime", requested, probe],
        {
          cwd: directory,
          env: {
            ...process.env,
            // A PATH without the runtime, and no explicit binary: the
            // request cannot be satisfied, so the launcher must say so.
            PATH: directory,
            [variable]: "",
          },
          encoding: "utf8",
          stdio: "pipe",
        },
      ),
    (error: unknown) => {
      const stderr = String((error as { stderr?: string }).stderr ?? "");
      assert.match(
        stderr,
        requested === "node"
          ? /Node\.js is not available/
          : /Bun is not available/,
      );
      assert.match(stderr, new RegExp(variable));
      return true;
    },
  );
});

test("an unknown runtime is refused before anything is started", () => {
  const directory = mkdtempSync(join(tmpdir(), "nw-runtime-unknown-"));
  const probe = join(directory, "probe.ts");
  writeFileSync(probe, PROBE);
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [launcher, "--nw-runtime", "deno", probe],
        {
          cwd: directory,
          encoding: "utf8",
          stdio: "pipe",
        },
      ),
    (error: unknown) => {
      const stderr = String((error as { stderr?: string }).stderr ?? "");
      assert.match(stderr, /Unknown runtime "deno"/);
      return true;
    },
  );
});
