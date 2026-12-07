/**
 * The counting rules behind the runtime-migration audit.
 *
 * The published totals have to mean the same thing before and after the
 * delivery is committed. That is the whole point of these tests: `git diff`
 * only reports paths the index knows about, so a counting rule written
 * straight against it scores a brand-new production file as *unchanged* until
 * the file is committed. The same work then reads as two different totals
 * depending on when the number is taken, and the smaller one gets published.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  changedLines,
  existsAtBase,
  rawMovement,
  type GitRunner,
} from "./migration-line-count.ts";

const BASE = "base-sha";

/** A git runner that answers from a fixed table of paths and diffs. */
function fakeGit(options: {
  pathsInBase?: string[];
  numstat?: Record<string, string>;
  diff?: Record<string, string>;
  show?: Record<string, string>;
}): GitRunner {
  const pathsInBase = new Set(options.pathsInBase ?? []);
  const numstat = options.numstat ?? {};
  const diff = options.diff ?? {};
  const show = options.show ?? {};
  return (args) => {
    const [command] = args;
    if (command === "cat-file") {
      const path = String(args[2]).split(":")[1] ?? "";
      if (!pathsInBase.has(path)) throw new Error("missing path");
      return "";
    }
    if (command === "diff") {
      const file = String(args[args.length - 1]);
      const unified = args.includes("--unified=0");
      const table = unified ? diff : numstat;
      const value = table[file];
      if (value === undefined) return "";
      return value;
    }
    if (command === "show") {
      const file = String(args[1]).split(":")[1] ?? "";
      const value = show[file];
      if (value === undefined) throw new Error("missing path");
      return value;
    }
    throw new Error(`unexpected git command: ${command}`);
  };
}

const readFrom = (sources: Record<string, string>) => (file: string) => {
  const source = sources[file];
  if (source === undefined) throw new Error(`missing source: ${file}`);
  return source;
};

test("a file the baseline never had is counted as fully added", () => {
  const file = "packages/web-http/src/connection.node.ts";
  const source = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
  const git = fakeGit({ pathsInBase: [], numstat: {}, diff: {} });
  const movement = rawMovement(file, BASE, git, readFrom({ [file]: source }));
  assert.deepEqual(movement, { added: 3, deleted: 0 });
});

test("a new file is counted the same whether or not git can see it", () => {
  const file = "scripts/lib/web-parity.ts";
  const source =
    Array.from({ length: 40 }, (_, n) => `line ${n}`).join("\n") + "\n";
  const unseen = fakeGit({ pathsInBase: [] });
  const seen = fakeGit({
    pathsInBase: [],
    numstat: { [file]: `${40}\t0\t${file}` },
  });
  const read = readFrom({ [file]: source });
  assert.deepEqual(
    rawMovement(file, BASE, unseen, read),
    rawMovement(file, BASE, seen, read),
  );
});

test("a file the baseline had is measured by git's own diff", () => {
  const file = "apps/web-rr/server.ts";
  const git = fakeGit({
    pathsInBase: [file],
    numstat: { [file]: `12\t3\t${file}` },
  });
  const movement = rawMovement(
    file,
    BASE,
    git,
    readFrom({ [file]: "unchanged\n" }),
  );
  assert.deepEqual(movement, { added: 12, deleted: 3 });
});

test("a file the baseline had and never changed counts as no movement", () => {
  const file = "apps/web-rr/server.ts";
  const git = fakeGit({ pathsInBase: [file], numstat: {} });
  const movement = rawMovement(
    file,
    BASE,
    git,
    readFrom({ [file]: "unchanged\n" }),
  );
  assert.deepEqual(movement, { added: 0, deleted: 0 });
});

test("the baseline membership check answers for present and absent paths", () => {
  const git = fakeGit({ pathsInBase: ["scripts/run.ts"] });
  assert.equal(existsAtBase("scripts/run.ts", BASE, git), true);
  assert.equal(existsAtBase("scripts/brand-new.ts", BASE, git), false);
});

test("a new file has every one of its lines marked as changed", () => {
  const file = "scripts/runtime-web-parity.ts";
  const source = "one\ntwo\nthree\n";
  const git = fakeGit({ pathsInBase: [], diff: {} });
  const changed = changedLines(file, BASE, git, readFrom({ [file]: source }));
  assert.deepEqual(
    [...changed].sort((a, b) => a - b),
    [1, 2, 3],
  );
});

test("an existing file is marked by the hunks of its diff", () => {
  const file = "apps/web-rr/server.ts";
  const git = fakeGit({
    pathsInBase: [file],
    show: { [file]: "baseline\n" },
    diff: {
      [file]: ["@@ -10,2 +10,3 @@", " context", "+added line", " context"].join(
        "\n",
      ),
    },
  });
  const changed = changedLines(
    file,
    BASE,
    git,
    readFrom({ [file]: "a\nb\nc\n" }),
  );
  assert.deepEqual(
    [...changed].sort((a, b) => a - b),
    [11],
  );
});

test("a file's line count does not depend on its trailing newline", () => {
  const withNewline = "a\nb\nc\n";
  const withoutNewline = "a\nb\nc";
  const git = fakeGit({ pathsInBase: [] });
  const movement = (source: string) =>
    rawMovement("file.ts", BASE, git, readFrom({ "file.ts": source }));
  assert.equal(movement(withNewline).added, 3);
  assert.equal(movement(withoutNewline).added, 3);
});
