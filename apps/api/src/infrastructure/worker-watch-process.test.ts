import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

/**
 * The notification worker under a **watcher**.
 *
 * The worker used to release everything it held and then wait for its
 * event loop to drain. Under Node.js that ends the process, because the
 * watcher runs the program in a process of its own. Under Bun on POSIX the
 * entry point and the watcher share one process, so the watcher's file
 * handle keeps the event loop alive: the worker reported a successful
 * cleanup, stayed alive, and the local development chain had to kill it.
 *
 * This test watches the **real** role — the same entry point the image
 * and `pnpm dev` run — under Bun's own watcher, and proves two things
 * that have to hold together:
 *
 *   - a clean shutdown **ends** the process, and
 *   - ending the process does not cost the role its hot reload.
 *
 * The second one is the reason the first one is not a workaround: a role
 * that ends its own process still has to be picked up again when its
 * source changes.
 *
 * **It needs Bun.** The difference this test observes only exists under
 * Bun's watcher, so the test says so and steps aside on a machine that
 * has no Bun — the same way the PostgreSQL tests step aside without a
 * database. The Bun pilot runs it for real.
 */
const bun = (() => {
  const explicit = process.env.NW_BUN_BINARY ?? process.env.BUN_BINARY;
  if (explicit && existsSync(explicit)) return explicit;
  // A run that is already under Bun knows where Bun is.
  if (typeof process.versions.bun === "string") return process.execPath;
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    for (const name of ["bun", "bun.exe"]) {
      const candidate = join(directory, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
})();

/** The role entry the image and the local development chain both run. */
const roleEntry = fileURLToPath(new URL("../service.ts", import.meta.url));

async function until(
  read: () => boolean,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (read()) return;
    await delay(50);
  }
  throw new Error(`The watched worker did not ${what} within ${timeoutMs}ms.`);
}

test(
  "under Bun's watcher the notification worker ends its own process after a clean shutdown, and the watcher still reloads it",
  {
    skip: bun
      ? false
      : "This machine has no Bun, so Bun's watcher cannot be observed here.",
    timeout: 120_000,
  },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "nw-worker-watch-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    // The entry point is a file of this test's own, so the reload can be
    // triggered without touching a source file of the repository. It runs
    // the **real** role entry, so the worker under test is the one the
    // image and the local development chain run.
    const entry = join(directory, "entry.ts");
    await writeFile(
      entry,
      [
        `import { runService } from ${JSON.stringify(pathToFileURL(roleEntry).href)};`,
        "await runService();",
        "",
      ].join("\n"),
      "utf8",
    );
    const child = spawn(bun!, ["--watch", entry], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_NO_WARNINGS: "1",
        SERVICE_ROLE: "notification-worker",
        DATABASE_PROVIDER: "sqlite",
        DATABASE_PATH: join(directory, "worker.sqlite"),
        DATABASE_AUTO_MIGRATE: "true",
        OUTBOX_HEALTH_PORT: "0",
        OUTBOX_POLL_INTERVAL_MS: "60000",
        SHUTDOWN_GRACE_MS: "600",
        SHUTDOWN_CLEANUP_MS: "200",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "close");
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const records = () =>
      output
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Record<string, unknown>];
          } catch {
            return [];
          }
        });
    try {
      await until(
        () => records().some((row) => row.event === "worker_ready"),
        30_000,
        "become ready",
      );
      // The source changes, and the watcher has to run the role again.
      // The role ends its own process to do that, so this is where a
      // remedy that broke the hot reload would show up.
      await writeFile(
        entry,
        [
          `import { runService } from ${JSON.stringify(pathToFileURL(roleEntry).href)};`,
          "await runService();",
          `// the source changed ${Date.now()}`,
          "",
        ].join("\n"),
        "utf8",
      );
      await until(
        () =>
          records().filter((row) => row.event === "worker_ready").length >= 2,
        30_000,
        "be reloaded by the watcher",
      );
      // Now the chain stops the role. The process has to **end**: a role
      // that released everything it held and then stayed alive would
      // leave the local development chain with a process it has to kill.
      const began = performance.now();
      child.kill("SIGTERM");
      const result = await Promise.race([
        exited,
        delay(10_000, undefined, { ref: false }).then(() => {
          throw new Error(
            "The watched worker did not end after SIGTERM; Bun's watcher keeps the process alive.",
          );
        }),
      ]);
      assert.deepEqual(result, [0, null], "the role has to end cleanly");
      assert.ok(
        performance.now() - began < 5_000,
        "the role has to end promptly, not after the supervisor's budget",
      );
      // The shutdown the supervisor asked for has to be **complete**: the
      // role released the database and said so.
      //
      // The shutdown of the **reload** is a different matter, and the
      // runtime decides it: Bun's watcher replaces the running process
      // without waiting for the role to finish an asynchronous cleanup, so
      // that report is never written. The difference is measured by
      // `pnpm runtime:capabilities` (`watch-exit`), and the role's answer
      // to it is the same under both runtimes: a role that has released
      // everything it held ends its own process.
      const completed = records().filter(
        (row) => row.event === "notification_worker_shutdown_complete",
      );
      assert.equal(completed.length, 1, "the shutdown has to be reported once");
      for (const report of completed) {
        assert.equal(report.forced, false);
        assert.equal(report.cleanupSucceeded, true);
        assert.equal(report.exitCode, 0);
      }
      assert.ok(
        records().some((row) => row.event === "notification_worker_persistence_closed"),
        "the database has to be released before the role ends",
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
    }
  },
);
