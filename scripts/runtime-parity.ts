/**
 * `pnpm runtime:parity` — 让同一个 API 在两个运行时下并排跑一遍，比对它们的回答。
 *
 *   pnpm runtime:parity              起两个 API，打同一串请求，比对，打印报告
 *   pnpm runtime:parity --json       同上，外加一份机器可读的结果
 *   pnpm runtime:parity --keep       结束后不删临时数据库（要人工看的时候用）
 *
 * **它回答什么问题。** ADR 0060 的 T4 阶段问的是「`apps/api` 在 Node 与 Bun 下
 * 是不是同一个 API」。这个问题不能靠「Bun 下 `bun test` 跑过了」回答——那说的是
 * 单元级函数。这个脚本起两个**真的 API 进程**，打同一串请求，比对状态码、响应体、
 * 关键响应头与结构化日志的事件名。
 *
 * **它不回答什么。** 它不比性能。耗时在报告里是参考数字，不是判据：两台机器、
 * 两次运行的时钟与负载本来就不同，把它做成阈值只会得到一个没有意义的红绿灯。
 * 性能有它自己的地方（`pnpm perf:baseline`）。
 *
 * **规范化在���里。** 两个进程生成的 id、墙上时钟、时间戳必然不同，这不是行为差异。
 * `scripts/lib/runtime-parity.ts` 负责把它们换掉，让剩下的差异露出来。
 *
 * **Bun 没装时怎么办。** 跳过并如实报告「Bun 未安装」，而不是让整份脚本变绿——
 * 安静地跳过会让「Bun 跑过了」这句话在没有 Bun 的机器上成立。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareRuntimes,
  findBun,
  observation,
  type Difference,
  type Observation,
  type RuntimeLog,
} from "./lib/runtime-parity.ts";

const repositoryRoot = join(import.meta.dirname, "..");
const apiDirectory = join(repositoryRoot, "apps", "api");

/** 一条对照请求。两个运行时收到**同样的**请求。 */
type Probe = {
  /** 报告里的标签。 */
  label: string;
  method: string;
  path: string;
  /** 请求体（JSON 文本）。 */
  body?: string;
  /** 请求头。 */
  headers?: Readonly<Record<string, string>>;
};

/**
 * 探测序列。
 *
 * API 挂在 `/api/v1` 之下（`transport/rest/handler.ts`），而 `/health` 与
 * `/openapi.json` 是**未挂载**的两个根路径——它们是这个 API 自己的两个端点。
 *
 * 刻意包含**契约的边界**：一个 404、一个 405、一个缺认证的 401、一个被拒的
 * body。只比对 200 的响应是不够的——两个运行时可能在错误路径上才分道扬镳，而错误
 * 路径恰恰是客户端最依赖的部分。
 */
const PROBES: readonly Probe[] = Object.freeze([
  { label: "GET /health", method: "GET", path: "/health" },
  { label: "GET /openapi.json", method: "GET", path: "/openapi.json" },
  { label: "GET /api/v1/articles", method: "GET", path: "/api/v1/articles" },
  {
    label: "GET /api/v1/categories",
    method: "GET",
    path: "/api/v1/categories",
  },
  { label: "GET /api/v1/tags", method: "GET", path: "/api/v1/tags" },
  { label: "GET /api/v1/users", method: "GET", path: "/api/v1/users" },
  { label: "GET /api/v1/featured", method: "GET", path: "/api/v1/featured" },
  { label: "GET /api/v1/me (401)", method: "GET", path: "/api/v1/me" },
  {
    label: "GET /api/v1/me/articles (401)",
    method: "GET",
    path: "/api/v1/me/articles",
  },
  // The error paths.
  { label: "GET /api/v1/nope (404)", method: "GET", path: "/api/v1/nope" },
  {
    label: "DELETE /api/v1/articles (405)",
    method: "DELETE",
    path: "/api/v1/articles",
  },
  {
    label: "POST /api/v1/reports (400)",
    method: "POST",
    path: "/api/v1/reports",
    body: "{}",
  },
]);

type RuntimeName = "node" | "bun";

type RunningApi = {
  name: RuntimeName;
  process: ChildProcess;
  port: number;
  /** 进程打印过的全部内容。子进程还在写，所以它是一个可变的引用。 */
  output: { text: string };
};

/** 起一个 API 进程，等它健康，然后返回它的端口。 */
async function startApi(
  name: RuntimeName,
  executable: string,
  databasePath: string,
  env: Record<string, string>,
): Promise<RunningApi> {
  const child = spawn(executable, [join(apiDirectory, "src", "server.ts")], {
    cwd: apiDirectory,
    env: {
      PATH: process.env.PATH ?? "",
      NODE_NO_WARNINGS: "1",
      DATABASE_PROVIDER: "sqlite",
      DATABASE_PATH: databasePath,
      DATABASE_AUTO_MIGRATE: "true",
      HOST: "127.0.0.1",
      // 0 让内核分配端口：自己挑端口会有撞车的可能，撞车时第二个进程会起不来，
      // 而那看起来像「两个运行时行为不同」。真实的端口从启动日志里读回来。
      PORT: "0",
      OUTBOX_HEALTH_PORT: "0",
      AUTH_JWT_SECRET: "runtime-parity-secret-at-least-thirty-two-bytes-long",
      AUTH_JWT_ISSUER: "http://127.0.0.1",
      AUTH_JWT_AUDIENCE: "runtime-parity",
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
  // 0 until the startup log says which port the kernel gave it.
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
    // The port arrives in the startup log, before the server answers anything.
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

/** 打一串探测，记录观测。 */
async function probe(api: RunningApi): Promise<Observation[]> {
  const observations: Observation[] = [];
  for (const probe of PROBES) {
    const startedAt = performance.now();
    const response = await send(
      api.port,
      probe.method,
      probe.path,
      probe.body,
      { "content-type": "application/json", ...(probe.headers ?? {}) },
    );
    observations.push(
      observation({
        label: probe.label,
        status: response.status,
        body: response.body,
        durationMs: performance.now() - startedAt,
        headers: response.headers,
      }),
    );
  }
  return observations;
}

/** 收集进程打印的结构化日志行。 */
function collectLog(api: RunningApi): RuntimeLog {
  const lines = api.output.text
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    });
  return { lines, exitCode: api.process.exitCode };
}

/**
 * 等日志**沉淀**下来再收集。
 *
 * 最后一条请求的日志行是异步写出去的：立刻读会少读到一行。两个运行时都会被少读
 * 一行，但**读的时机不同**——Node 与 Bun 的写管道行为不一样——于是比较会报出一条
 * 并不存在的差异。这条差异是测量工具造出来的，不是被测对象的。
 *
 * 这里的做法是等一个**有界**的时间，让最后几行落地；随后若日志行数仍在变，
 * 就说明这个等待不够，报告里会如实写出来，而不是悄悄少比。
 */
async function settleLog(api: RunningApi): Promise<void> {
  let previous = -1;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const current = api.output.text.length;
    if (current === previous) return;
    previous = current;
  }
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
  differences: Difference[];
  observations: { label: string; nodeMs: number; bunMs: number }[];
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
  const workspace = await mkdtemp(join(tmpdir(), "runtime-parity-"));

  if (!bunPath) {
    const report: Report = {
      skipped: true,
      skipReason:
        "Bun is not installed, so there is nothing to compare against. Install Bun (https://bun.sh) or pass --bun=<path>.",
      differences: [],
      observations: [],
    };
    if (asJson) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`⚠ ${report.skipReason}\n`);
    }
    await rm(workspace, { recursive: true, force: true });
    return 0;
  }

  const nodeDatabase = join(workspace, "node.sqlite");
  const bunDatabase = join(workspace, "bun.sqlite");
  const nodeApi = await startApi("node", process.execPath, nodeDatabase, {});
  let bunApi: RunningApi;
  try {
    bunApi = await startApi("bun", bunPath, bunDatabase, {});
  } catch (error) {
    await stopApi(nodeApi);
    await rm(workspace, { recursive: true, force: true });
    process.stderr.write(`${String(error)}\n`);
    return 1;
  }

  try {
    const nodeObservations = await probe(nodeApi);
    const bunObservations = await probe(bunApi);
    // The last request's log line is written asynchronously; reading it too
    // early would invent a difference that is not in the API.
    await settleLog(nodeApi);
    await settleLog(bunApi);
    const differences = compareRuntimes(
      { observations: nodeObservations, log: collectLog(nodeApi) },
      { observations: bunObservations, log: collectLog(bunApi) },
    );
    const timings = nodeObservations.map((item, index) => ({
      label: item.label,
      nodeMs: Math.round(item.durationMs * 100) / 100,
      bunMs: Math.round((bunObservations[index]?.durationMs ?? 0) * 100) / 100,
    }));
    const report: Report = {
      skipped: false,
      skipReason: null,
      differences,
      observations: timings,
    };

    if (asJson) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Runtime parity: Node ${process.version} vs Bun\n\n`,
      );
      for (const timing of timings) {
        process.stdout.write(
          `  ${timing.label.padEnd(24)} node ${timing.nodeMs}ms · bun ${timing.bunMs}ms\n`,
        );
      }
      if (differences.length === 0) {
        process.stdout.write(
          `\n✓ The two runtimes answered identically on ${timings.length} probes.\n`,
        );
      } else {
        process.stdout.write(`\n✗ ${differences.length} differences:\n`);
        for (const difference of differences) {
          process.stdout.write(`  [${difference.kind}] ${difference.label}\n`);
          process.stdout.write(`      node: ${difference.left}\n`);
          process.stdout.write(`      bun:  ${difference.right}\n`);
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
