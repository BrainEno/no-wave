/**
 * `pnpm runtime:business-parity` — 「私信、评论、关注」在两个运行时下并排走一遍。
 *
 *   pnpm runtime:business-parity                    两边各走一遍场景，比对留下的状态
 *   pnpm runtime:business-parity --json             同上，外加一份机器可读的结果
 *   pnpm runtime:business-parity --keep             结束后不删临时数据库
 *   pnpm runtime:business-parity --provider=postgres 同上，但走 PostgreSQL 那条路径
 *
 * **它和 `pnpm runtime:parity` 的分工。** `runtime:parity` 打的是一串互不相干
 * 的**传输层**读：同一个 URL 在两个运行时下回得一样吗。这个脚本问的是另一个
 * 问题：**同一个业务场景**在两个运行时下留下**同样的状态**吗。
 *
 * **为什么后者才是产品真正承诺的东西。** 关注、评论、私信都不是一次读的
 * 结果，而是**一串写**的结果：关注之后列表里有人，取消之后列表里没人；评论
 * 被撤回之后作品还在而评论不在；私信被读过之后未读数是零。传输层的对照看不见
 * 任何一件——它打的每一发都是独立的。
 *
 * **怎么做到「同场景」。** 两个运行时各起一个**真的 API 进程**，各连**自己
 * 的一份** SQLite 文件（互不干扰），然后按同一张计划走一遍。计划里的每一步
 * 都知道自己要发什么、要从上一步的回答里取走什么（令牌、账号 id、作品、
 * 评论、会话）。
 *
 * **比的是什么。** 不是字节：令牌、时间戳、id 在两个运行时里必然不同。比的
 * 是**形状**与**断言**：
 *
 *   - **形状** —— 状态码、数组的长度、键的集合、布尔与计数必须一样。
 *   - **断言** —— 场景自己声明的那些事实（「取消关注之后列表是空的」「读过
 *     之后未读数是零」）必须成立。
 *
 * 两者任一不成立，就是一条**业务差异**，报告会指名道姓地说出来。
 *
 * **Bun 没装时怎么办。** 跳过并如实报告「Bun 未安装」，而不是让整份脚本变绿。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkExpectations,
  compareOutcomes,
  expandStep,
  type ScenarioStep,
  type ScenarioValues,
  type StepOutcome,
} from "./lib/business-parity.ts";
import { findBun } from "./lib/runtime-parity.ts";
import { buildInteractionScenario } from "./lib/interaction-scenario.ts";

const repositoryRoot = join(import.meta.dirname, "..");
const apiDirectory = join(repositoryRoot, "apps", "api");

/** 场景的固定输入。两次运行用同样的输入，差异只可能来自运行时。 */
const SCENARIO_TITLE = "对照用的作品";
const SCENARIO_COMMENT = "这是一条对照用的评论。";
const SCENARIO_MESSAGE = "这是一条对照用的私信。";

type RuntimeName = "node" | "bun";

/** 一个 API 进程要连的数据库。 */
type DatabaseTarget =
  | { provider: "sqlite"; path: string }
  | { provider: "postgres"; url: string; schema: string };

/** 把一个数据库目标翻译成 API 认识的环境变量。 */
function databaseEnv(database: DatabaseTarget): Record<string, string> {
  if (database.provider === "sqlite") {
    return {
      DATABASE_PROVIDER: "sqlite",
      DATABASE_PATH: database.path,
      DATABASE_AUTO_MIGRATE: "true",
    };
  }
  const url = new URL(database.url);
  url.searchParams.set("search_path", `${database.schema},public`);
  return {
    DATABASE_PROVIDER: "postgres",
    DATABASE_URL: url.toString(),
    DATABASE_AUTO_MIGRATE: "true",
  };
}

/** 为两个运行时各准备一个数据库目标。 */
async function prepareDatabases(
  provider: "sqlite" | "postgres",
  workspace: string,
  urls: { node?: string | undefined; bun?: string | undefined },
): Promise<{ node: DatabaseTarget; bun: DatabaseTarget }> {
  if (provider === "sqlite") {
    return {
      node: { provider: "sqlite", path: join(workspace, "node.sqlite") },
      bun: { provider: "sqlite", path: join(workspace, "bun.sqlite") },
    };
  }
  const nodeUrl = urls.node;
  const bunUrl = urls.bun ?? nodeUrl;
  if (!nodeUrl || !bunUrl) {
    throw new Error(
      "Comparing the PostgreSQL path needs a database. Pass --database-url=<url>.",
    );
  }
  // Two schemas inside one database, so each runtime owns its own data and
  // the two runs cannot write to each other's rows.
  const nodeSchema = "business_parity_node";
  const bunSchema = "business_parity_bun";
  for (const schema of [nodeSchema, bunSchema]) {
    await runPostgres(databaseUrl(nodeUrl), schema);
  }
  return {
    node: { provider: "postgres", url: nodeUrl, schema: nodeSchema },
    bun: { provider: "postgres", url: bunUrl, schema: bunSchema },
  };
}

/** 一个不带 search_path 的连接串，用来建 schema。 */
function databaseUrl(raw: string): string {
  const url = new URL(raw);
  url.searchParams.delete("search_path");
  return url.toString();
}

/**
 * 建一个 schema（幂等）。
 *
 * 扩展装进 `public`：迁移 0009 里的 `CREATE EXTENSION IF NOT EXISTS pg_trgm`
 * 没有写 schema，PostgreSQL 会把它装进**当前** schema，于是第一个迁移的运行时
 * 会独占 pg_trgm，第二个运行时在自己的 search_path 上找不到 `gin_trgm_ops`。
 */
async function runPostgres(url: string, schema: string): Promise<void> {
  const sql = await postgresClient(url);
  try {
    await sql.unsafe(
      "CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public",
    );
    await sql.unsafe(
      "CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public",
    );
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** 一个连到给定 URL 的 postgres 客户端（仓库自己的驱动）。 */
async function postgresClient(url: string) {
  const { default: postgres } = await import(
    join(apiDirectory, "node_modules", "postgres", "src", "index.js")
  );
  return postgres(url, { max: 1 });
}

type RunningApi = {
  name: RuntimeName;
  process: ChildProcess;
  port: number;
  output: { text: string };
};

/** 起一个 API 进程，等它健康，然后返回它的端口。 */
async function startApi(
  name: RuntimeName,
  executable: string,
  database: DatabaseTarget,
  env: Record<string, string>,
): Promise<RunningApi> {
  const child = spawn(executable, [join(apiDirectory, "src", "server.ts")], {
    cwd: apiDirectory,
    env: {
      PATH: process.env.PATH ?? "",
      NODE_NO_WARNINGS: "1",
      ...databaseEnv(database),
      HOST: "127.0.0.1",
      // 0 让内核分配端口：自己挑端口会有撞车的可能，撞车时第二个进程会起不来，
      // 而那看起来像「两个运行时行为不同」。
      PORT: "0",
      OUTBOX_HEALTH_PORT: "0",
      AUTH_JWT_SECRET: "business-parity-secret-at-least-thirty-two-bytes",
      AUTH_JWT_ISSUER: "http://127.0.0.1",
      AUTH_JWT_AUDIENCE: "business-parity",
      // The scenario registers accounts and comments on works. The default
      // register limit is per IP and per address, and both runtimes share
      // this machine's address — so the limit is raised rather than letting
      // the second run be refused for the first run's registrations.
      AUTH_REGISTER_IP_LIMIT: "200",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = { text: "" };
  child.stdout?.on("data", (chunk: Buffer) => {
    output.text += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output.text += chunk.toString();
  });
  const running: RunningApi = { name, process: child, port: 0, output };
  running.port = await waitForHealth(running);
  return running;
}

/** 从启动日志里读回内核分配的端口。 */
function portFromLog(output: { text: string }): number | null {
  for (const line of output.text.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const record = JSON.parse(line) as { event?: unknown; port?: unknown };
      if (record.event !== "api.runtime_compatibility") continue;
      const port = Number(record.port);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // Not a log line we can read; keep looking.
    }
  }
  return null;
}

/** 等 API 回答 `/health`，并返回它真正监听的端口。 */
async function waitForHealth(running: RunningApi): Promise<number> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (running.process.exitCode !== null) {
      throw new Error(
        `The ${running.name} API exited with ${running.process.exitCode} before becoming healthy.\n${running.output.text}`,
      );
    }
    const port = portFromLog(running.output);
    if (port !== null) {
      running.port = port;
      try {
        const response = await send(port, "GET", "/health");
        if (response.status === 200) return port;
      } catch {
        // Not up yet.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    `The ${running.name} API did not become healthy within 30s.\n${running.output.text}`,
  );
}

/** 发一个请求，返回状态码、响应体与响应头。 */
function send(
  port: number,
  method: string,
  path: string,
  body?: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<{
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, method, path, headers },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: text,
            headers: response.headers,
          }),
        );
      },
    );
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

/**
 * 走一遍场景。
 *
 * 每一步都从上一步的取值表出发：请求展开之后发出去，回答里的值被取走放进
 * 取值表，下一步再用它。一张计划在两个运行时下走的是**同一张**计划，所以
 * 「第几步该做什么」这件事本身是不会分叉的。
 */
async function runScenario(
  api: RunningApi,
  steps: readonly ScenarioStep[],
  run: string,
): Promise<StepOutcome[]> {
  const outcomes: StepOutcome[] = [];
  let values: ScenarioValues = { run };
  for (const step of steps) {
    const expanded = expandStep(step, values);
    const response = await send(
      api.port,
      expanded.method,
      expanded.path,
      expanded.body ?? undefined,
      { "content-type": "application/json", ...expanded.headers },
    );
    let parsed: unknown = null;
    try {
      parsed = response.body.trim() === "" ? null : JSON.parse(response.body);
    } catch {
      parsed = response.body;
    }
    const next: Record<string, string> = { ...values };
    for (const [name, path] of Object.entries(expanded.capture)) {
      const captured = readCaptured(parsed, path);
      if (captured !== null) next[name] = captured;
    }
    values = next;
    outcomes.push({
      label: expanded.label,
      status: response.status,
      body: parsed,
      values,
      violations: checkExpectations(expanded.expect, response.status, parsed),
    });
  }
  return outcomes;
}

/** 从回答里取一个字符串值。取不到时返回 `null`。 */
function readCaptured(body: unknown, path: string): string | null {
  let current: unknown = body;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      const index = Number.parseInt(segment, 10);
      if (!Number.isInteger(index) || index < 0 || index >= current.length)
        return null;
      current = current[index];
      continue;
    }
    if (typeof current !== "object" || current === null) return null;
    current = (current as Record<string, unknown>)[segment];
  }
  return typeof current === "string" ? current : null;
}

async function stopApi(api: RunningApi): Promise<void> {
  if (api.process.exitCode !== null || api.process.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    api.process.once("exit", () => resolve());
    api.process.kill("SIGTERM");
    setTimeout(() => {
      api.process.kill("SIGKILL");
      resolve();
    }, 5_000).unref();
  });
}

type Report = {
  skipped: boolean;
  skipReason: string | null;
  differences: string[];
  steps: { label: string; node: number; bun: number }[];
};

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const asJson = argv.includes("--json");
  const keep = argv.includes("--keep");
  const bunPath = findBun(
    argv
      .find((argument) => argument.startsWith("--bun="))
      ?.slice("--bun=".length),
  );
  const provider =
    argv.find((argument) => argument === "--provider=postgres") !== undefined
      ? "postgres"
      : "sqlite";
  const postgresUrl =
    argv
      .find((argument) => argument.startsWith("--database-url="))
      ?.slice("--database-url=".length) ?? process.env.TEST_DATABASE_URL;
  const workspace = await mkdtemp(join(tmpdir(), "business-parity-"));

  if (!bunPath) {
    const report: Report = {
      skipped: true,
      skipReason:
        "Bun is not installed, so there is nothing to compare against. Install Bun (https://bun.sh) or pass --bun=<path>.",
      differences: [],
      steps: [],
    };
    if (asJson) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`⚠ ${report.skipReason}\n`);
    }
    await rm(workspace, { recursive: true, force: true });
    return 0;
  }

  let databases: { node: DatabaseTarget; bun: DatabaseTarget };
  try {
    databases = await prepareDatabases(provider, workspace, {
      node: postgresUrl,
      bun: postgresUrl,
    });
  } catch (error) {
    await rm(workspace, { recursive: true, force: true });
    process.stderr.write(`${String(error)}\n`);
    return 1;
  }

  // The two runs get the same scenario and the same inputs. The `run` marker
  // differs per runtime only so a database that somehow holds both runs'
  // rows cannot make one run read the other's.
  const nodeSteps = buildInteractionScenario({
    run: "node",
    title: SCENARIO_TITLE,
    comment: SCENARIO_COMMENT,
    message: SCENARIO_MESSAGE,
  });
  const bunSteps = buildInteractionScenario({
    run: "bun",
    title: SCENARIO_TITLE,
    comment: SCENARIO_COMMENT,
    message: SCENARIO_MESSAGE,
  });

  const nodeApi = await startApi("node", process.execPath, databases.node, {});
  let bunApi: RunningApi;
  try {
    bunApi = await startApi("bun", bunPath, databases.bun, {});
  } catch (error) {
    await stopApi(nodeApi);
    await rm(workspace, { recursive: true, force: true });
    process.stderr.write(`${String(error)}\n`);
    return 1;
  }

  try {
    const nodeOutcomes = await runScenario(nodeApi, nodeSteps, "node");
    const bunOutcomes = await runScenario(bunApi, bunSteps, "bun");
    const differences = compareOutcomes(nodeOutcomes, bunOutcomes);
    const report: Report = {
      skipped: false,
      skipReason: null,
      differences,
      steps: nodeOutcomes.map((item, index) => ({
        label: item.label,
        node: item.status,
        bun: bunOutcomes[index]?.status ?? 0,
      })),
    };

    if (asJson) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(
        "Business parity: 私信、评论、关注 under Node and Bun\n\n",
      );
      for (const step of report.steps) {
        process.stdout.write(
          `  ${step.label.padEnd(40)} node ${step.node} · bun ${step.bun}\n`,
        );
      }
      if (differences.length === 0) {
        process.stdout.write(
          `\n✓ The two runtimes left the same state after ${report.steps.length} steps.\n`,
        );
      } else {
        process.stdout.write(`\n✗ ${differences.length} differences:\n`);
        for (const difference of differences) {
          process.stdout.write(`  ${difference}\n`);
        }
      }
    }
    if (!keep) await rm(workspace, { recursive: true, force: true });
    return differences.length === 0 ? 0 : 1;
  } finally {
    await stopApi(nodeApi);
    await stopApi(bunApi);
    if (!keep) await rm(workspace, { recursive: true, force: true });
  }
}

process.exitCode = await main();
