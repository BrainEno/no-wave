/**
 * The published runtime-migration line count.
 *
 * The audit publishes a number and an artifact file. Both are only worth
 * anything if the number is reproducible and the artifact is the tool's own
 * output rather than a hand-edited copy. These tests run the tool and check
 * the artifact against it, so a stale artifact fails the build instead of
 * quietly shipping a count that no longer matches the delivery.
 *
 * The tool measures against the commit the migration started from, so the
 * tests need that commit in the clone. A shallow clone does not have it, and
 * the tests say so and step aside — the way the PostgreSQL tests step aside
 * without a database. CI fetches the full history so that they do run there,
 * and `scripts/ci-policy.test.ts` holds that fact in place: a checkout that
 * lost its history would silently switch the guard off, and a guard that can
 * be switched off without anyone noticing is not a guard.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
const tool = "docs/audit/runtime-migration-lines.ts";
const artifact = "docs/audit/runtime-migration-line-count.json";

type Count = {
  base: string;
  files: Array<{
    file: string;
    sha256: string;
    rawAddedLines: number;
    rawDeletedLines: number;
    changed: number;
    executableNewLines: number;
    executableNewLinesAfterMoveDeduction: number;
  }>;
  rawAddedTotal: number;
  rawDeletedTotal: number;
  rawNetTotal: number;
  total: number;
  conservativeTotal: number;
  minimum: number;
  satisfied: boolean;
};

/** The tool's own output, run against the working tree. */
function runTool(): Count {
  const output = execFileSync(process.execPath, [tool], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 20_000_000,
  });
  return JSON.parse(output) as Count;
}

const published = JSON.parse(
  readFileSync(new URL(`../${artifact}`, import.meta.url), "utf8"),
) as Count;

/**
 * Whether the clone still holds the commit the migration started from.
 *
 * The tool measures the delivery against that commit, and a shallow clone
 * does not have it. The reason is carried into the skip so that a reader
 * sees *why* the check stood down rather than being left to guess.
 */
function baseIsAvailable(): boolean {
  try {
    execFileSync("git", ["cat-file", "-e", `${published.base}^{commit}`], {
      cwd: root,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

const available = baseIsAvailable();
const skip = available
  ? false
  : `the clone does not hold ${published.base}; fetch the full history (git fetch --unshallow) to run this check`;

test("the published artifact is the tool's own output", { skip }, () => {
  const computed = runTool();
  assert.deepEqual(
    published.files.map((file) => file.file).sort(),
    computed.files.map((file) => file.file).sort(),
    "the artifact and the tool disagree about the scope",
  );
  for (const file of computed.files) {
    const entry = published.files.find((row) => row.file === file.file);
    assert.ok(entry, `the artifact has no entry for ${file.file}`);
    assert.equal(entry.sha256, file.sha256, `${file.file} changed on disk`);
    assert.equal(
      entry.rawAddedLines,
      file.rawAddedLines,
      `${file.file} added lines drifted`,
    );
    assert.equal(
      entry.rawDeletedLines,
      file.rawDeletedLines,
      `${file.file} deleted lines drifted`,
    );
    assert.equal(
      entry.executableNewLines,
      file.executableNewLines,
      `${file.file} executable lines drifted`,
    );
    assert.equal(
      entry.executableNewLinesAfterMoveDeduction,
      file.executableNewLinesAfterMoveDeduction,
      `${file.file} conservative lines drifted`,
    );
  }
  assert.equal(published.rawAddedTotal, computed.rawAddedTotal);
  assert.equal(published.rawNetTotal, computed.rawNetTotal);
  assert.equal(published.total, computed.total);
  assert.equal(published.conservativeTotal, computed.conservativeTotal);
  assert.equal(published.base, computed.base);
});

test(
  "every file the migration created is counted as fully added",
  { skip },
  () => {
    const computed = runTool();
    for (const file of computed.files) {
      let inBase = true;
      try {
        execFileSync(
          "git",
          ["cat-file", "-e", `${computed.base}:${file.file}`],
          {
            cwd: root,
            stdio: "ignore",
          },
        );
      } catch {
        inBase = false;
      }
      if (inBase) continue;
      // A file the baseline never had is entirely new work, so every line of it
      // counts as added. The check compares against the file's real length
      // rather than a lower bound, because a bound is also satisfied by a
      // count that only happens to be non-zero.
      const lines = readFileSync(
        new URL(`../${file.file}`, import.meta.url),
        "utf8",
      ).split("\n");
      const trailing =
        lines.length > 0 && lines[lines.length - 1] === "" ? 1 : 0;
      assert.equal(
        file.rawAddedLines,
        lines.length - trailing,
        `${file.file} is new but counted as ${file.rawAddedLines} added lines`,
      );
    }
  },
);

test(
  "all three readings of the delivery clear the stated minimum",
  { skip },
  () => {
    const computed = runTool();
    assert.ok(
      computed.rawAddedTotal >= computed.minimum,
      `production lines ${computed.rawAddedTotal} < ${computed.minimum}`,
    );
    assert.ok(
      computed.total >= 1000,
      `executable lines ${computed.total} < 1000`,
    );
    assert.ok(
      computed.conservativeTotal >= 1000,
      `conservative lines ${computed.conservativeTotal} < 1000`,
    );
    assert.equal(computed.satisfied, true);
  },
);
