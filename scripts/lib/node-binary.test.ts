/**
 * `nodeBinary()` 的测试。
 *
 * 这个助手决定「那些断言 Node 行为的测试」去用哪一个 Node。它错的方向有两个，
 * 都很难靠肉眼发现：
 *
 * - 找不到 Node 时**安静地**跳过——那样「Bun 下整套测试都跑过了」这句话在没有
 *   Node 的机器上也成立，而那正是这个仓库要防的那类假绿；
 * - 在 Bun 上返回了 Bun——那样测试会用 Bun 的行为去断言 Node 的契约。
 *
 * 这些测试本身在 Node 与 Bun 下都要成立，所以它们用 `isBun()` 说清楚自己在
 * 哪个运行时下，并按那个前提断言。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { isBun, nodeBinary } from "./node-binary.ts";

test("under Node the helper is the current process", () => {
  if (isBun()) {
    // The suite also runs under Bun; then this helper must NOT answer with
    // Bun, because the callers assert Node's behaviour.
    assert.notEqual(nodeBinary(), process.execPath);
    return;
  }
  assert.equal(nodeBinary(), process.execPath);
});

test("an explicit path is honoured and validated", () => {
  const directory = mkdtempSync(join(tmpdir(), "node-lookup-"));
  try {
    const executable = join(directory, "node");
    writeFileSync(executable, "");
    assert.equal(nodeBinary({ NW_NODE_BINARY: executable }), executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an explicit path that does not exist fails loudly", () => {
  assert.throws(
    () => nodeBinary({ NW_NODE_BINARY: "/nonexistent/node" }),
    /does not exist/,
  );
});

test("Node is looked for on PATH when the process is not Node", () => {
  if (!isBun()) return;
  const directory = mkdtempSync(join(tmpdir(), "node-lookup-"));
  try {
    const executable = join(directory, "node");
    writeFileSync(executable, "");
    assert.equal(nodeBinary({ PATH: directory }), executable);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("no Node anywhere is an error, not a guess", () => {
  if (!isBun()) return;
  // An empty PATH means there is no Node to be found. The helper must say so
  // rather than answer with the current (Bun) process.
  assert.throws(() => nodeBinary({ PATH: "" }), /needs a Node executable/);
});
