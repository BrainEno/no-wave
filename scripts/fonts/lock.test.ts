import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { verifyFontBundle } from "../lib/font-assets.ts";
import { prepareFonts } from "./generate.ts";
import { fontLockPath, withFontLock } from "./lock.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REPO_FONTS_DIR = join(REPO_ROOT, "packages/web-ui/src/styles/fonts");
const REPO_FONTS_CSS = join(REPO_ROOT, "packages/web-ui/src/styles/fonts.css");

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "nowave-font-lock-test-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("withFontLock serializes concurrent callers targeting the same directory", async () => {
  await withTempDir(async (dir) => {
    const targetDir = join(dir, "fonts");
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];

    const runTask = (name: string, delayMs: number) =>
      withFontLock(
        targetDir,
        async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          order.push(`start:${name}`);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          order.push(`end:${name}`);
          active -= 1;
          return name;
        },
        { pollMs: 10, timeoutMs: 5_000 },
      );

    const results = await Promise.all([
      runTask("first", 80),
      runTask("second", 40),
      runTask("third", 20),
    ]);

    assert.deepEqual(results, ["first", "second", "third"]);
    assert.equal(maxActive, 1, "critical section must never overlap");
    assert.equal(order.length, 6);
    for (let i = 0; i < order.length; i += 2) {
      const started = order[i]!.replace("start:", "");
      assert.equal(order[i + 1], `end:${started}`);
    }
    assert.equal(existsSync(fontLockPath(targetDir)), false);
  });
});

test("withFontLock releases lock cleanly when work throws", async () => {
  await withTempDir(async (dir) => {
    const targetDir = join(dir, "fonts");

    await assert.rejects(
      withFontLock(targetDir, async () => {
        assert.equal(existsSync(fontLockPath(targetDir)), true);
        throw new Error("boom during font generation");
      }),
      /boom during font generation/,
    );

    assert.equal(existsSync(fontLockPath(targetDir)), false);

    const recovered = await withFontLock(targetDir, async () => "ok");
    assert.equal(recovered, "ok");
    assert.equal(existsSync(fontLockPath(targetDir)), false);
  });
});

test("withFontLock reclaims stale lock owned by a dead process", async () => {
  await withTempDir(async (dir) => {
    const targetDir = join(dir, "fonts");
    const lockDir = fontLockPath(targetDir);
    await mkdir(lockDir, { recursive: true });
    await writeFile(
      join(lockDir, "owner.json"),
      JSON.stringify({
        pid: 999999,
        createdAtMs: Date.now(),
        token: "dead-owner-token",
      }),
      "utf8",
    );

    const result = await withFontLock(
      targetDir,
      async () => "reclaimed-dead-pid",
      {
        pollMs: 10,
        timeoutMs: 2_000,
        isPidAlive: () => false,
      },
    );

    assert.equal(result, "reclaimed-dead-pid");
    assert.equal(existsSync(lockDir), false);
  });
});

test("withFontLock reclaims lock that exceeded staleMs even if PID reports alive", async () => {
  await withTempDir(async (dir) => {
    const targetDir = join(dir, "fonts");
    const lockDir = fontLockPath(targetDir);
    const nowMs = 1_700_000_000_000;
    await mkdir(lockDir, { recursive: true });
    await writeFile(
      join(lockDir, "owner.json"),
      JSON.stringify({
        pid: process.pid,
        createdAtMs: nowMs - 60_000,
        token: "expired-owner-token",
      }),
      "utf8",
    );

    const result = await withFontLock(targetDir, async () => "reclaimed-aged", {
      pollMs: 10,
      timeoutMs: 2_000,
      staleMs: 10_000,
      isPidAlive: () => true,
      now: () => nowMs,
    });

    assert.equal(result, "reclaimed-aged");
    assert.equal(existsSync(lockDir), false);
  });
});

test("withFontLock recovers from an interrupted lock directory missing owner.json", async () => {
  await withTempDir(async (dir) => {
    const targetDir = join(dir, "fonts");
    const lockDir = fontLockPath(targetDir);
    await mkdir(lockDir, { recursive: true });
    // Backdate mtime to simulate a crash right after mkdir before owner.json was written.
    const oldTime = new Date(Date.now() - 10_000);
    await utimes(lockDir, oldTime, oldTime);

    const result = await withFontLock(
      targetDir,
      async () => "reclaimed-orphan",
      {
        pollMs: 10,
        timeoutMs: 2_000,
        missingOwnerGraceMs: 100,
      },
    );

    assert.equal(result, "reclaimed-orphan");
    assert.equal(existsSync(lockDir), false);
  });
});

test("withFontLock times out with holder details when a live process holds the lock", async () => {
  await withTempDir(async (dir) => {
    const targetDir = join(dir, "fonts");
    const lockDir = fontLockPath(targetDir);
    await mkdir(lockDir, { recursive: true });
    await writeFile(
      join(lockDir, "owner.json"),
      JSON.stringify({
        pid: 424242,
        createdAtMs: Date.now(),
        token: "live-holder-token",
      }),
      "utf8",
    );

    await assert.rejects(
      withFontLock(targetDir, async () => "unreachable", {
        pollMs: 15,
        timeoutMs: 60,
        staleMs: 60_000,
        isPidAlive: (pid) => pid === 424242,
      }),
      /Timed out after 60ms.*424242/,
    );

    assert.equal(existsSync(lockDir), true);
  });
});

test("two concurrent cold prepareFonts runs on a temp copy both succeed without racing", async () => {
  const trackedFiles = [
    "manifest.json",
    "instrument-serif-OFL.txt",
    "inter-tight-OFL.txt",
    "noto-sans-sc-OFL.txt",
    "noto-serif-sc-OFL.txt",
  ];
  for (const name of trackedFiles) {
    assert.equal(
      existsSync(join(REPO_FONTS_DIR, name)),
      true,
      `repo font receipt ${name} must exist for concurrent prepareFonts test`,
    );
  }

  await withTempDir(async (dir) => {
    const tempTarget = join(dir, "styles", "fonts");
    const tempCss = join(dir, "styles", "fonts.css");
    await mkdir(tempTarget, { recursive: true });
    for (const name of trackedFiles) {
      await copyFile(join(REPO_FONTS_DIR, name), join(tempTarget, name));
    }
    await copyFile(REPO_FONTS_CSS, tempCss);

    // Run two cold preparations concurrently against the same temp target directory.
    const settled = await Promise.allSettled([
      prepareFonts({
        rootDir: REPO_ROOT,
        targetDir: tempTarget,
        stylesheetPath: tempCss,
        prepareMode: true,
        lockOptions: { pollMs: 20, timeoutMs: 120_000 },
      }),
      prepareFonts({
        rootDir: REPO_ROOT,
        targetDir: tempTarget,
        stylesheetPath: tempCss,
        prepareMode: true,
        lockOptions: { pollMs: 20, timeoutMs: 120_000 },
      }),
    ]);

    for (const outcome of settled) {
      if (outcome.status === "rejected") {
        throw outcome.reason;
      }
    }

    assert.equal(existsSync(fontLockPath(tempTarget)), false);
    const rawManifest = await readFile(
      join(tempTarget, "manifest.json"),
      "utf8",
    );
    const rawCss = await readFile(tempCss, "utf8");
    const summary = await verifyFontBundle(
      JSON.parse(rawManifest),
      tempTarget,
      rawCss,
    );
    assert.ok(summary.faces > 0);
    assert.ok(summary.bytes > 0);
    assert.ok(summary.families.length > 0);
  });
});
