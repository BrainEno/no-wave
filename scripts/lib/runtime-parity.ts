/**
 * 两个运行时（Node 与 Bun）的行为对照：纯比较逻辑。
 *
 * 这一层不做进程管理，也不发请求：它只回答「这两组观测一样吗」。
 *
 * T4 阶段要回答的问题是「同一个 API 在两个运行时下**说同样的话**吗」。这个问题
 * 只能这样回答：把同一串请求打进两个进程，比对它们的**回答**（状态码、规范化后的
 * 响应体）与它们的**日志**（事件名与关键字段）。
 *
 * 这个模块只做比较，不去发请求、不去起进程。理由和 `perf-stats.ts` 一样：比较逻辑
 * 是最容易悄悄出错的一种代码——把两个不等价的字段当成等价、把顺序差异当成行为
 * 差异、把真实差异当成噪声忽略掉，任何一个都会让「两个运行时行为一致」这句话
 * 变得没有意义。所以它有测试，测试断言的是具体的差异。
 *
 * **规范化（normalization）是什么、为什么必须有。** 同一次请求在两个进程里
 * 本来就该有不同的地方：生成的 id、墙上时钟、时间戳、耗时、端口。这些不是行为
 * 差异。规范化把它们换成占位符，让剩下的差异露出来——那才是行为差异。
 */
import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * The file names Bun is installed under on this platform.
 *
 * On Windows the binary is `bun.exe`, and some package managers add a
 * `bun.cmd` shim next to it. A lookup that only asks for `bun` finds
 * neither, and the caller then reports "Bun is not installed" on a
 * machine where it plainly is.
 */
function bunBinaryNames(platform: NodeJS.Platform): readonly string[] {
  return platform === "win32" ? ["bun.exe", "bun.cmd", "bun"] : ["bun"];
}

/**
 * 找到可用的 Bun。找不到返回 `null`，由调用方决定怎么办。
 *
 * `PATH` 也在搜索范围里：CI 的 `oven-sh/setup-bun` 把 Bun 装进一个临时目录并
 * 把它加进 `PATH`，那个目录既不是 `/usr/local/bin` 也不是 `$HOME/.bun/bin`。
 * 只查固定路径会在 CI 上永远找不到 Bun，然后**安静地**跳过比对——那正是这个脚本
 * 要避免的事。
 *
 * 搜索顺序是固定的：显式路径 → `BUN_PATH` → 常见的安装位置 → `PATH`。前两个是
 * 「有人明确指定了用哪个 Bun」，后两个是「系统里装了哪个 Bun」。
 */
export function findBun(
  explicit?: string | undefined,
  environment: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (explicit) {
    // An explicit path is the **binary** itself. A path that names a
    // directory is not a binary, and answering with it would have the
    // caller try to run a directory.
    if (!existsSync(explicit)) return null;
    try {
      if (statSync(explicit).isDirectory()) {
        // The caller meant a directory. The binary inside it is found
        // the way any other installation is.
        for (const name of bunBinaryNames(platform)) {
          const inside = join(explicit, name);
          if (existsSync(inside)) return inside;
        }
        return null;
      }
    } catch {
      return null;
    }
    return explicit;
  }
  const home = environment["HOME"] ?? "";
  // The file names Bun is installed under on this platform. On Windows
  // the binary is `bun.exe`, and some package managers add a `bun.cmd`
  // shim next to it — a lookup that only asks for `bun` finds neither,
  // and the caller then reports "Bun is not installed" on a machine
  // where it plainly is.
  const names = bunBinaryNames(platform);
  const fixed: string[] = [];
  for (const name of names) {
    fixed.push(
      environment["BUN_PATH"] ? join(environment["BUN_PATH"], name) : "",
    );
    if (home !== "") fixed.push(join(home, ".bun", "bin", name));
    fixed.push(join("/usr/local/bin", name));
    fixed.push(join("/usr/bin", name));
  }
  for (const candidate of fixed) {
    if (!candidate) continue;
    if (existsSync(candidate)) return candidate;
  }
  for (const directory of (environment["PATH"] ?? "").split(delimiter)) {
    if (!directory) continue;
    for (const name of names) {
      const candidate = join(directory, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** 一条请求在某个运行时下的观测结果。 */
export type Observation = {
  /** 请求的标签（用来在报告里指认是哪一条请求）。 */
  label: string;
  /** HTTP 状态码。 */
  status: number;
  /** 响应体（原始文本；JSON 响应会先被解析）。 */
  body: string;
  /** 响应体规范化之后的形式；两个运行时的这一项必须逐字相等。 */
  normalized: string;
  /** 这一条请求的墙钟耗时（毫秒）。 */
  durationMs: number;
  /** 响应头里被选中比较的几个（键小写，值取第一个）。 */
  headers: Readonly<Record<string, string>>;
};

/** 一个进程在一次运行里说过的日志。 */
export type RuntimeLog = {
  /** 进程跑完后收集到的结构化日志行（每行一个 JSON 对象）。 */
  lines: readonly unknown[];
  /** 进程的非零退出码；`null` 表示它还在跑或被信号杀死。 */
  exitCode: number | null;
};

/** 两个运行时之间的一条差异。 */
export type Difference = {
  label: string;
  /** 差异的类别：`status` / `body` / `header` / `log` / `exit`。 */
  kind: "status" | "body" | "header" | "log" | "exit";
  /** 左边的值（Node）。 */
  left: string;
  /** 右边的值（Bun）。 */
  right: string;
};

/** 比较要看的响应头。其余的头（日期、长度、连接）本来就会每次不同。 */
export const COMPARED_HEADERS: readonly string[] = Object.freeze([
  "content-type",
  "cache-control",
  "etag",
  "location",
  "retry-after",
  "www-authenticate",
]);

/**
 * 键名匹配这些模式的字段，其值在两个进程里必然不同。
 *
 * 只收**明确每次都会重新生成**的键。刻意**不收**：`code`（错误码是契约的一部分，
 * 把它抹掉就等于不看契约）、`email` / `username` / `slug`（对照用的输入是固定
 * 的，它们理应相等）、`count` / `total` 之类的计数（数量不同就是行为不同）。
 *
 * 匹配到的键，其**值**被换成占位符而**类型**被保留：数字变成 `"<number>"`，
 * 字符串变成 `"<string>"`。这样「一个 id 从数字变成了字符串」仍然是一条差异，
 * 而「两个 id 的值不同」不是。
 */
const VOLATILE_KEY =
  /^(?:_?id|uuid|.*Id|.*_id|createdAt|updatedAt|publishedAt|deletedAt|timestamp|expiresAt|issuedAt|.*Token|.*Secret|.*Password|durationMs|elapsedMs|latencyMs|port|instanceId|requestId|traceId|correlationId|nonce)$/;

/** UUID（v1-v5 形状的十六进制串）。 */
const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** ISO-8601 时间戳（带 Z 或偏移）。 */
const TIMESTAMP =
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g;
/** ISO-8601 时长。 */
const DURATION = /\bP(?:\d+D)?(?:T(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?\b/g;
/** 纯数字的时长（毫秒）。 */
const NUMERIC_DURATION = /\b\d+(?:\.\d+)?\s?ms\b/g;
/** Bearer 令牌。 */
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/g;

/**
 * 把一段文本里的易变部分换成占位符。
 *
 * 替换是**结构无关**的：先换掉 UUID、时间戳、时长、Bearer 令牌这些自带形状的
 * 东西，剩下的 JSON 再按键名逐字段处理。两步的顺序不能颠倒——UUID 里含有数字，
 * 而「纯数字的时长」会把 `12ms` 这种形状换掉；如果先按键名换，可能会把一个
 * 还没被识别的 UUID 前缀换掉。
 */
export function normalizeText(text: string): string {
  return text
    .replace(UUID, "<uuid>")
    .replace(TIMESTAMP, "<timestamp>")
    .replace(DURATION, "<duration>")
    .replace(NUMERIC_DURATION, "<duration>")
    .replace(BEARER, "Bearer <token>");
}

/**
 * 规范化一个 JSON 值：递归地换掉易变的字段值。
 *
 * 类型被保留：`42` 变成 `"<number>"`，`"abc"` 变成 `"<string>"`，`true` 变成
 * `"<boolean>"`，`null` 变成 `"<null>"`。这样「一个 id 从数字变成了字符串」仍然
 * 是一条差异，而「一个 id 的值不同」不是。
 *
 * **数字不总是被抹掉。** 只有**易变键下的**数字才变成占位符；一个普通字段的
 * 数值不同（`{"value":1}` 对 `{"value":2}`）是货真价实的行为差异，必须看得见。
 * 布尔与 `null` 同理：`author: null` 与 `author: {...}` 是两种不同的回答。
 */
export function normalizeJson(
  value: unknown,
  key: string | null = null,
): unknown {
  const volatile = key !== null && VOLATILE_KEY.test(key);
  if (Array.isArray(value)) return value.map((item) => normalizeJson(item));
  if (value === null) return "<null>";
  if (typeof value === "number") return volatile ? "<number>" : value;
  if (typeof value === "boolean") return volatile ? "<boolean>" : value;
  if (typeof value === "string") {
    if (volatile) {
      // 空的易变字段保持为空：空与空相等，空与非空不等。
      return value === "" ? "" : "<string>";
    }
    return normalizeText(value);
  }
  if (value === undefined) return "<undefined>";
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([childKey, childValue]) => [
        childKey,
        normalizeJson(childValue, childKey),
      ]);
    return Object.fromEntries(entries);
  }
  return "<unknown>";
}

/**
 * 规范化一个响应体。
 *
 * JSON 响应先解析再规范化（因此键的顺序不影响结果）；不是 JSON 的响应按文本
 * 规范化。**解析失败不抛错**：一个不是 JSON 的响应体本身就是一条可比较的事实，
 * 两个运行时都返回它，就该被当成相等的两段文本。
 */
export function normalizeBody(body: string): string {
  const trimmed = body.trim();
  if (trimmed === "") return "";
  try {
    return JSON.stringify(normalizeJson(JSON.parse(trimmed)));
  } catch {
    return normalizeText(trimmed);
  }
}

/** 把一次观测组装成可比较的形式。 */
export function observation(input: {
  label: string;
  status: number;
  body: string;
  durationMs: number;
  headers?: Readonly<Record<string, string | string[] | undefined>>;
}): Observation {
  const headers: Record<string, string> = {};
  for (const name of COMPARED_HEADERS) {
    const value = input.headers?.[name];
    if (value === undefined) continue;
    headers[name] = Array.isArray(value) ? (value[0] ?? "") : value;
  }
  return {
    label: input.label,
    status: input.status,
    body: input.body,
    normalized: normalizeBody(input.body),
    durationMs: input.durationMs,
    headers,
  };
}

/**
 * 比较两次观测。
 *
 * 差异分成三类：**行为差异**（状态码、响应体、关键响应头）与**环境差异**
 * （耗时）。耗时只报告、不算差异——两个进程的时钟与负载本来就不同，把 0.1ms
 * 的抖动报成差异会让这份报告变得没人看。耗时由调用方单独比较。
 */
export function compareObservations(
  left: Observation,
  right: Observation,
): Difference[] {
  const differences: Difference[] = [];
  if (left.status !== right.status) {
    differences.push({
      label: left.label,
      kind: "status",
      left: String(left.status),
      right: String(right.status),
    });
  }
  if (left.normalized !== right.normalized) {
    differences.push({
      label: left.label,
      kind: "body",
      left: left.normalized,
      right: right.normalized,
    });
  }
  for (const name of COMPARED_HEADERS) {
    const leftValue = left.headers[name];
    const rightValue = right.headers[name];
    if (leftValue === undefined && rightValue === undefined) continue;
    if (leftValue !== rightValue) {
      differences.push({
        label: left.label,
        kind: "header",
        left: `${name}: ${leftValue ?? "<absent>"}`,
        right: `${name}: ${rightValue ?? "<absent>"}`,
      });
    }
  }
  return differences;
}

/**
 * 日志里被比较的事件。
 *
 * 只有 `event` 的**名字**被比较：一条日志里的时间戳、实例 id、端口、耗时都必然
 * 不同，比对它们没有意义。事件的**出现次数**也被比较——Node 记了一次而 Bun 记了
 * 两次，是一条真实的行为差异。
 */
export function logEventCounts(log: RuntimeLog): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of log.lines) {
    if (typeof line !== "object" || line === null) continue;
    const event = (line as { event?: unknown }).event;
    if (typeof event !== "string") continue;
    counts.set(event, (counts.get(event) ?? 0) + 1);
  }
  return counts;
}

/** 比较两个运行时的日志：事件名的集合与出现次数必须一致。 */
export function compareLogs(left: RuntimeLog, right: RuntimeLog): Difference[] {
  const differences: Difference[] = [];
  const leftCounts = logEventCounts(left);
  const rightCounts = logEventCounts(right);
  const names = [
    ...new Set([...leftCounts.keys(), ...rightCounts.keys()]),
  ].sort();
  for (const name of names) {
    const leftCount = leftCounts.get(name) ?? 0;
    const rightCount = rightCounts.get(name) ?? 0;
    if (leftCount !== rightCount) {
      differences.push({
        label: `log:${name}`,
        kind: "log",
        left: String(leftCount),
        right: String(rightCount),
      });
    }
  }
  if (left.exitCode !== right.exitCode) {
    differences.push({
      label: "exit-code",
      kind: "exit",
      left: String(left.exitCode),
      right: String(right.exitCode),
    });
  }
  return differences;
}

/**
 * 比较两个运行时的完整行为。
 *
 * 观测按 `label` 配对（不是按顺序）：顺序不同不该被当成行为不同，但**少了一条**
 * 或者**多了一条**观测本身就是差异。
 */
export function compareRuntimes(
  left: { observations: readonly Observation[]; log: RuntimeLog },
  right: { observations: readonly Observation[]; log: RuntimeLog },
): Difference[] {
  const differences: Difference[] = [];
  const leftByLabel = new Map(
    left.observations.map((item) => [item.label, item]),
  );
  const rightByLabel = new Map(
    right.observations.map((item) => [item.label, item]),
  );
  for (const label of [
    ...new Set([...leftByLabel.keys(), ...rightByLabel.keys()]),
  ].sort()) {
    const leftItem = leftByLabel.get(label);
    const rightItem = rightByLabel.get(label);
    if (!leftItem || !rightItem) {
      differences.push({
        label,
        kind: "body",
        left: leftItem ? "<present>" : "<missing>",
        right: rightItem ? "<present>" : "<missing>",
      });
      continue;
    }
    differences.push(...compareObservations(leftItem, rightItem));
  }
  differences.push(...compareLogs(left.log, right.log));
  return differences;
}
