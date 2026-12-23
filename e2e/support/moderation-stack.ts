import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isolatedEnvironment } from "../../scripts/e2e-runner.ts";
import { freePort } from "../../scripts/portable-stack.ts";
import { BROWSER_PASSWORD, uniqueEmail } from "./accounts.ts";

export type ModerationStack = {
  apiBaseUrl: string;
  webBaseUrl: string;
  adminEmail: string;
  adminPassword: string;
  adminUserId: string;
  close(): Promise<void>;
};

/**
 * Disposable production-build stack with `MODERATION_ENABLED=true` and a real
 * registered administrator in `ADMIN_USER_IDS`. Production defaults remain
 * strictly default-off (`MODERATION_ENABLED=false`).
 */
export async function startModerationStack(): Promise<ModerationStack> {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), "no-wave-moderation-"));
  const databasePath = join(directory, "moderation.sqlite");
  const children: ChildProcess[] = [];
  const errors: string[] = [];
  let output = "";

  const apiPort = await freePort();
  let webPort = await freePort();
  while (webPort === apiPort) webPort = await freePort();

  const baseEnv = isolatedEnvironment(process.env, {
    apiPort,
    webPort,
    databasePath,
    secret: randomBytes(32).toString("hex"),
    clientAddressSecret: randomBytes(32).toString("hex"),
  });
  const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
  const webBaseUrl = `http://127.0.0.1:${webPort}`;

  const stop = (child: ChildProcess) =>
    new Promise<void>((resolve) => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGTERM");
    });

  const close = async () => {
    try {
      await Promise.all(children.map(stop));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };

  const spawnChild = (
    file: string,
    cwd: string,
    settings: NodeJS.ProcessEnv,
  ): ChildProcess => {
    const child = spawn(process.execPath, [file], {
      cwd,
      env: settings,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    child.on("error", (error) => errors.push(error.message));
    const capture = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-6000);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    return child;
  };

  const waitReady = async (url: string, watched: readonly ChildProcess[]) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (
        errors.length ||
        watched.some(
          (child) => child.exitCode !== null || child.signalCode !== null,
        )
      ) {
        throw new Error(
          `Moderation fixture process exited: ${errors.join("; ")}\n${output}`,
        );
      }
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(1000),
        });
        await response.text();
        if (response.status === 200) return;
      } catch {
        /* wait for startup */
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(
      `Moderation fixture did not become ready: ${url}\n${output}`,
    );
  };

  try {
    await promisify(execFile)(
      process.execPath,
      ["apps/api/src/persistence/migrate.ts"],
      { cwd: root, env: baseEnv, timeout: 30_000 },
    );

    // Bootstrap one real admin account so ADMIN_USER_IDS binds to its real user ID.
    const bootstrapApi = spawnChild("apps/api/src/server.ts", root, baseEnv);
    await waitReady(`${apiBaseUrl}/ready`, [bootstrapApi]);

    const adminEmail = uniqueEmail("mod-admin");
    const regResp = await fetch(`${apiBaseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: adminEmail, password: BROWSER_PASSWORD }),
    });
    if (regResp.status !== 201) {
      throw new Error(
        `Admin bootstrap registration failed (${regResp.status}): ${await regResp.text()}`,
      );
    }
    const regJson = (await regResp.json()) as {
      data?: { accessToken?: string; user?: { id?: string }; userId?: string };
    };
    const tokenParts = (regJson.data?.accessToken ?? "").split(".");
    const jwtPayload =
      tokenParts.length === 3
        ? (JSON.parse(
            Buffer.from(tokenParts[1]!, "base64url").toString("utf8"),
          ) as {
            sub?: string;
          })
        : {};
    const adminUserId =
      regJson.data?.user?.id ?? regJson.data?.userId ?? jwtPayload.sub ?? "";
    if (!adminUserId) {
      throw new Error(
        `Admin bootstrap registration returned no user ID: ${JSON.stringify(regJson)}`,
      );
    }

    await stop(bootstrapApi);
    children.length = 0;

    const enabledEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      MODERATION_ENABLED: "true",
      ADMIN_USER_IDS: adminUserId,
    };

    const apiProc = spawnChild("apps/api/src/server.ts", root, enabledEnv);
    const webProc = spawnChild("server.ts", join(root, "apps/web-rr"), {
      ...enabledEnv,
      PORT: String(webPort),
    });

    await Promise.all([
      waitReady(`${apiBaseUrl}/ready`, [apiProc]),
      waitReady(`${webBaseUrl}/healthz`, [webProc]),
    ]);

    return {
      apiBaseUrl,
      webBaseUrl,
      adminEmail,
      adminPassword: BROWSER_PASSWORD,
      adminUserId,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
