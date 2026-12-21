/**
 * 「私信、评论、关注」的**业务**对照：纯逻辑层。
 *
 * 这一层回答的是「同一个**场景**在两个运行时下是不是同一件事」，而不是
 * 「同一个 URL 在两个运行时下是不是同一个回答」。传输层的对照
 * （`runtime-parity.ts`）打的是一串互不相干的读；那一层看不见的是**顺序**：
 * 先关注再取消、先评论再撤回、先私信再读未读——这些是产品真正在做的事，
 * 而它们只有在**同一个进程、同一份数据、同一串请求**下才成立。
 *
 * **为什么这里要有一个「计划」而不是一堆探针。** 一个业务场景是有状态的：
 * 第二步要用第一步拿到的令牌，第三步要用第二步拿到的会话 id。所以场景
 * 被写成一张**计划**：每一步知道自己要发什么请求，也知道要从前一步的
 * 回答里取走什么。这一层只负责**展开**这张计划，不发请求。
 *
 * **为什么要把「比较」也放在这一层。** 和 `runtime-parity.ts` 一样的理由：
 * 比较逻辑是最容易悄悄出错的一种代码。这里比的不是「两个回答一样吗」，
 * 而是**两个场景走完之后留下的状态**一样吗——关注图、评论表、私信会话与
 * 未读数。回答的字节可能因为 id、时间戳而不同，**留下的状态**不能。
 *
 * **归一化在哪里。** 令牌、会话 id、评论 id、文章 slug 在两个运行时里必然
 * 不同：那不是行为差异。`normalizeText` 把 UUID 与时间戳换掉；场景自己
 * 另外把「这一行属于哪个账号」这种**位置**信息抹平，只留下形状。
 */
import { normalizeText } from "./runtime-parity.ts";

/** 场景里的一步。 */
export type ScenarioStep = {
  /** 报告里的标签。两个运行时必须用同一个标签，否则配不上对。 */
  label: string;
  /**
   * 这一步发什么请求。
   *
   * `path` 与 `body` 可以引用计划里已经拿到的值：`{{token}}`、
   * `{{authorId}}` 这样的占位符在展开时被替换。引用的值不存在时**展开失败**，
   * 而不是发一个带着字面量 `{{token}}` 的请求——那种请求会得到一个看起来
   * 像业务差异、实际上是脚本自己的错的答案。
   */
  request: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    body?: unknown;
    /** 额外的请求头。 */
    headers?: Readonly<Record<string, string>>;
  };
  /**
   * 这一步从回答里取走什么，放进计划的取值表。
   *
   * 取值的名字是场景自己定的；两个运行时各自取自己的值（它们的令牌与 id
   * 本来就不同），而**被比较的不是这些值，是取走之后剩下的状态**。
   */
  capture?: Readonly<Record<string, string>>;
  /**
   * 这一步的「形状」：回答里必须有的几个键，以及它们必须满足的关系。
   *
   * 这是场景的**断言**。形状不满足就是行为差异，哪怕两个回答的字节完全
   * 一样——因为形状说的是「这一步**做到了**什么」，而字节只说了「它回了
   * 什么」。
   */
  expect?: {
    status: number;
    /** 回答体里必须存在的路径，例如 `data.0.userId`。 */
    has?: readonly string[];
    /** 回答体里必须不存在的路径。 */
    lacks?: readonly string[];
    /** 回答体里这些路径的值必须等于这些值。 */
    equals?: Readonly<Record<string, unknown>>;
  };
};

/** 场景展开之后的取值表。 */
export type ScenarioValues = Readonly<Record<string, string>>;

/** 展开一张计划的结果。 */
export type ExpandedStep = {
  label: string;
  method: string;
  path: string;
  body: string | null;
  headers: Readonly<Record<string, string>>;
  /** 这一步从回答里取走的值。 */
  capture: Readonly<Record<string, string>>;
  expect: ScenarioStep["expect"];
};

/**
 * 展开一张计划的一步。
 *
 * 占位符的形状是 `{{name}}`，名字里可以有 `-` 和 `_`。替换是**递归**的：
 * 请求体是一个 JSON 值，里面的字符串也可以带占位符——私信的正文里带一个
 * 会话 id 是很正常的事。
 *
 * **引用不存在的值时抛错。** 场景自己少取了一个值，是脚本的错，不是 API 的
 * 错；把它变成一次请求会让两个运行时的回答一起变得莫名其妙，而报告会把
 * 那当成一条业务差异。
 */
export function expandStep(
  step: ScenarioStep,
  values: ScenarioValues,
): ExpandedStep {
  const missing = new Set<string>();
  const substitute = (text: string): string =>
    text.replace(/\{\{([A-Za-z0-9_-]+)\}\}/g, (whole, name: string) => {
      const value = values[name];
      if (value === undefined) {
        missing.add(name);
        return whole;
      }
      return value;
    });
  const path = substitute(step.request.path);
  const body =
    step.request.body === undefined
      ? null
      : substitute(JSON.stringify(step.request.body));
  if (missing.size > 0) {
    throw new Error(
      `The step "${step.label}" refers to values the plan never captured: ${[...missing].join(", ")}.`,
    );
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(step.request.headers ?? {})) {
    headers[name] = substitute(value);
  }
  // The expectations may name captured values too: "this row's article is the
  // one the plan just published" is written as `equals: { "data.0.articleSlug":
  // "{{slug}}" }`, and the placeholder is resolved here so the comparison
  // itself stays a plain comparison.
  let expect = step.expect;
  if (expect?.equals) {
    const equals: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(expect.equals)) {
      equals[name] = typeof value === "string" ? substitute(value) : value;
    }
    expect = { ...expect, equals };
  }
  return {
    label: step.label,
    method: step.request.method,
    path,
    body,
    headers,
    capture: step.capture ?? {},
    expect,
  };
}

/**
 * 从一个回答里取出一个值。
 *
 * 路径是点分的：`data.0.userId` 取数组的第一项的 `userId`；`data` 取整个
 * `data`。取不到时返回 `null`，**不抛错**——取不到本身就是一条行为差异，
 * 而脚本应该把差异记下来，而不是先崩掉。
 */
export function readPath(body: unknown, path: string): unknown {
  let current: unknown = body;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      const index = Number.parseInt(segment, 10);
      if (!Number.isInteger(index) || index < 0 || index >= current.length)
        return undefined;
      current = current[index];
      continue;
    }
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** 一步的回答，被比较用的形状。 */
export type StepOutcome = {
  label: string;
  status: number;
  body: unknown;
  /** 这一步之后计划里的取值表。 */
  values: ScenarioValues;
  /** 断言的结果。空数组是「全都满足」。 */
  violations: readonly string[];
};

/**
 * 把一步的回答变成一个**可比较的形状**。
 *
 * 形状不是回答本身，而是回答里那些**跨运行时必须一样**的部分：
 *
 *   - **状态码**必须一样：一个场景在两个运行时下的状态码不一样，就是
 *     行为不一样。
 *   - **值的形状**必须一样：`data` 是数组还是对象、每一项有没有那几个键，
 *     必须一样。一个数组在一侧是对象、在另一侧是数组，是行为差异。
 *   - **值的**具体**内容**不比较：id、时间戳、令牌在两个运行时里必然不同。
 *
 * 所以形状是这样算出来的：把回答**按键名**归一化（和
 * `runtime-parity.ts` 的 `normalizeJson` 同一套规则），把 id 类的键换成
 * 占位符，然后比较**剩下的东西**——数组的长度、键的集合、布尔与计数。
 */
export function outcomeShape(outcome: StepOutcome): string {
  const shape = shapeOf(outcome.body);
  return JSON.stringify({ status: outcome.status, shape });
}

/**
 * 一个 JSON 值的「形状」。
 *
 * 形状保留：数组的长度、每个元素的形状、对象有哪些键、布尔值、**数值的值**。
 * 形状不保留：字符串的内容。
 *
 * **字符串一律变成 `"<text>"`。** 这是这里最重要的一条规则。两个运行时的
 * 回答里，「这段文字是什么」常常会不同（一个 id、一个时间戳、一个令牌、
 * 一篇评论的正文），而「这里有一段文字」必须一样。把字符串换成占位符，
 * 差异才会落在真正要紧的地方。
 *
 * **数字保留它自己的值。** 一个数字在这个 API 里是**事实**而不是标识：
 * 未读数、关注数、评论数。一个运行时的未读数是 1 而另一个是 0，就是一条
 * 业务差异——哪怕两边其余的一切都对。把数字抹掉会让这条差异消失，而它恰恰
 * 是私信这条线最要紧的一条。
 *
 * **键的顺序不算差异**，所以对象按键名排序后再算。
 */
export function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => shapeOf(item));
  if (value === null) return null;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return "<text>";
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => [key, shapeOf(child)]);
    return Object.fromEntries(entries);
  }
  return "<unknown>";
}

/**
 * 断言一步的回答满足它该满足的事。
 *
 * 断言是**形状级**的：`has` 说一个路径必须存在，`lacks` 说一个路径必须
 * 不存在，`equals` 说一个路径必须等于某个值。
 *
 * `equals` 的比较是**逐字**的（除了 id 类的值先被归一化），因为「这条评论
 * 属于哪篇文章」这种事实**必须**一样。
 */
export function checkExpectations(
  expect: ScenarioStep["expect"],
  status: number,
  body: unknown,
): string[] {
  if (!expect) return [];
  const violations: string[] = [];
  if (status !== expect.status) {
    violations.push(`status was ${status}, expected ${expect.status}`);
  }
  for (const path of expect.has ?? []) {
    const value = readPath(body, path);
    if (value === undefined) violations.push(`${path} is missing`);
    else if (value === null) violations.push(`${path} is null`);
  }
  for (const path of expect.lacks ?? []) {
    const value = readPath(body, path);
    if (value !== undefined && value !== null)
      violations.push(`${path} is present`);
  }
  for (const [path, expected] of Object.entries(expect.equals ?? {})) {
    const value = readPath(body, path);
    // The expected value may itself name an id, which differs between the
    // runtimes. Comparing the *shape* of the two is the honest comparison:
    // both sides have to be strings, both sides have to be strings, and the
    // content is compared after normalization.
    if (typeof expected === "string" && typeof value === "string") {
      if (normalizeText(expected) !== normalizeText(value)) {
        violations.push(
          `${path} was ${JSON.stringify(value)}, expected ${JSON.stringify(expected)}`,
        );
      }
      continue;
    }
    if (JSON.stringify(value) !== JSON.stringify(expected)) {
      violations.push(
        `${path} was ${JSON.stringify(value)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  return violations;
}

/**
 * 比较两个运行时的场景结果。
 *
 * 按**标签**配对，不按顺序——顺序不同不该被当成行为不同，但**少了一步**
 * 或者**多了一步**本身就是差异。
 */
export function compareOutcomes(
  left: readonly StepOutcome[],
  right: readonly StepOutcome[],
): string[] {
  const differences: string[] = [];
  const leftByLabel = new Map(left.map((item) => [item.label, item]));
  const rightByLabel = new Map(right.map((item) => [item.label, item]));
  for (const label of [
    ...new Set([...leftByLabel.keys(), ...rightByLabel.keys()]),
  ].sort()) {
    const leftItem = leftByLabel.get(label);
    const rightItem = rightByLabel.get(label);
    if (!leftItem || !rightItem) {
      differences.push(
        `${label}: ${leftItem ? "node has it, bun does not" : "bun has it, node does not"}`,
      );
      continue;
    }
    const leftShape = outcomeShape(leftItem);
    const rightShape = outcomeShape(rightItem);
    if (leftShape !== rightShape) {
      differences.push(`${label}: the answers have different shapes`);
    }
    if (leftItem.violations.length > 0 || rightItem.violations.length > 0) {
      const leftViolations = leftItem.violations.map((item) => `node: ${item}`);
      const rightViolations = rightItem.violations.map(
        (item) => `bun: ${item}`,
      );
      differences.push(
        `${label}: the scenario's own expectations were not met — ${[...leftViolations, ...rightViolations].join("; ")}`,
      );
    }
  }
  return differences;
}
