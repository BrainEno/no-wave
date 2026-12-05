/**
 * 那些**关于 Node 本身**的测试，要用哪一个 Node 二进制。
 *
 * 仓库里有一批测试断言的是 **Node 的行为**，而不是仓库的代码：
 *
 * - `node --test` 的发现规则与 reporter 输出；
 * - `node --watch` 在被监视的程序崩溃后的行为；
 * - `preflight.cjs` 对 Node 版本的要求。
 *
 * 这些测试用 `process.execPath` 去起子进程。在 Node 下那是对的；在 Bun 下
 * `process.execPath` 是 **Bun**，于是测试变成了「用 Bun 的行为去断言 Node 的
 * 契约」——它不是「Bun 跑不起来」，而是**这个测试在 Bun 下问了一个不该问的
 * 问题**。
 *
 * 所以这里给出一个明确的名字：需要 Node 的测试去问它要 Node，而不是问
 * 「我现在跑在什么上面」。
 *
 * **找不到 Node 时必须大声失败。** 安静地跳过会让「Bun 下整套测试都跑过了」
 * 这句话在没有 Node 的机器上成立——而那正是这个仓库要防的那类假绿。
 */
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** 当前进程是不是 Bun。 */
export function isBun(): boolean {
  return typeof process.versions.bun === "string";
}

/**
 * 返回 Node 可执行文件的路径。
 *
 * 顺序：显式指定 → PATH → 失败。**不**返回当前运行时的路径：当前运行时可能
 * 就是 Bun，而调用方要的是 Node。
 */
export function nodeBinary(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const explicit = environment["NW_NODE_BINARY"];
  if (explicit) {
    if (!existsSync(explicit)) {
      throw new Error(
        `NW_NODE_BINARY points at ${explicit}, which does not exist. It must name a Node executable.`,
      );
    }
    return explicit;
  }
  if (!isBun()) return process.execPath;
  for (const directory of (environment["PATH"] ?? "").split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, "node");
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "This test asserts Node's own behaviour, so it needs a Node executable. Put node on PATH, or point NW_NODE_BINARY at one.",
  );
}
