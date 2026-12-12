/**
 * One runtime's pass of the production-image contract.
 *
 * The images carry Node.js and Bun, and `RUNTIME` says which one serves
 * (ADR 0060). Before this script existed, the Node pass and the Bun pass were
 * two hand-written shell blocks in the workflow, and they were **not the same
 * contract**: the Node pass ran the shared HTTP smoke, measured the cold
 * start, exercised the stop/start wake cycle and checked the SIGTERM exit
 * codes, while the Bun pass only curled `/ready`, `/healthz`, `/` and one
 * 404. A Bun container could therefore be shipped while half the contract was
 * never executed against it.
 *
 * This script is the one contract. Both runtimes run the same steps, in the
 * same order, against the same assertions — the runtime is the only variable.
 * That symmetry is not a promise, it is a test: `container-image-smoke.test.ts`
 * asserts that the two plans have the same shape and that the runtime reaches
 * every container, so a Bun-only shortcut fails the build instead of the
 * deployment.
 *
 * Why this matters for the deployment the project is heading towards: a
 * container host that scales to zero sends SIGTERM and later SIGKILL, and
 * starts a fresh instance against a fresh disk on the next request. The cold
 * start and the clean stop are therefore *product* behaviours, not CI
 * conveniences, and they are the two things a Bun container has to prove.
 *
 * Docker is the executor and Docker is not everywhere, so the plan is a pure
 * value and the execution is a separate pass over it. The plan is what the
 * test asserts on; the execution is what CI runs.
 *
 * Usage:
 *   node scripts/container-image-smoke.ts --runtime node
 *   node scripts/container-image-smoke.ts --runtime bun
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  redactDiagnostic,
  secretValues,
} from "../apps/api/src/infrastructure/log-redaction.ts";

/** The two runtimes an image can be asked to serve. */
export type ImageRuntime = "node" | "bun";

/**
 * The published ports of one pass. The two passes use different ports so
 * that they are independent: a leftover container from a failed pass cannot
 * make the next pass fail for the wrong reason.
 */
export type PassPorts = { api: number; worker: number; web: number };

export const PASS_PORTS: Record<ImageRuntime, PassPorts> = {
  node: { api: 4000, worker: 4001, web: 3100 },
  bun: { api: 4002, worker: 4003, web: 3102 },
};

/**
 * One step of the contract.
 *
 * The union is closed on purpose: a step that is not described here cannot be
 * run, so the plan and the executor cannot drift apart.
 */
export type ContractStep =
  /** The image's own metadata has to say what the contract assumes. */
  | {
      kind: "inspect-image";
      image: string;
      expect: "nonroot-user" | "healthcheck-present";
    }
  /** The schema is migrated by the image under the runtime under test. */
  | {
      kind: "migrate";
      image: string;
      runtime: ImageRuntime;
      databasePath: string;
    }
  /** A long-running role, started under the runtime under test. */
  | {
      kind: "start";
      name: string;
      image: string;
      runtime: ImageRuntime;
      role: "api" | "notification-worker" | "web";
      databasePath?: string;
      apiBaseUrl?: string;
      publish?: { host: number; container: number };
    }
  /** The shared HTTP contract, run against the started roles. */
  | { kind: "contract"; phase: "after-start" | "after-wake" }
  /**
   * The role has to say, in its own log, which runtime it runs under.
   *
   * This is the check that makes the Bun pass mean anything: `RUNTIME=bun`
   * is a request to the image's entry point, and an entry point that fell
   * back to Node would otherwise serve the whole contract and look healthy.
   */
  | { kind: "runtime-identity"; name: string; runtime: ImageRuntime }
  /** Every role's own Docker health check has to reach `healthy`. */
  | { kind: "wait-healthy"; names: string[] }
  /** Stop and start the roles that a scaling host would cycle. */
  | { kind: "wake"; names: string[] }
  /** Every role has to stop on SIGTERM with a clean exit code. */
  | { kind: "stop-clean"; names: string[] }
  /** Remove everything the pass created. */
  | { kind: "teardown" };

export type PlanOptions = {
  apiImage: string;
  webImage: string;
  network: string;
  volume: string;
  ports: PassPorts;
  /** The fixture secrets the containers need; they are CI-only values. */
  secrets: {
    bffClientAddressSecret: string;
    authJwtSecret: string;
    authJwtIssuer: string;
    authJwtAudience: string;
  };
  /** The smoke contract's own settings. */
  smoke: {
    webUrl: string;
    apiUrl: string;
    workerUrl: string;
    timeoutMs: number;
    expectFixtures: boolean;
    notifications: boolean;
  };
};

/**
 * The contract, as a plan.
 *
 * The plan is runtime-symmetric by construction: the runtime is a parameter of
 * the plan, not of the individual steps, and every step that starts a
 * container carries it. There is no branch anywhere that says "under Bun, do
 * less" — that is the whole point of the script.
 */
export function contractPlan(
  runtime: ImageRuntime,
  options: PlanOptions,
): ContractStep[] {
  const { ports } = options;
  const databasePath = "/var/lib/no-wave/api.sqlite";
  return [
    { kind: "inspect-image", image: options.apiImage, expect: "nonroot-user" },
    {
      kind: "inspect-image",
      image: options.apiImage,
      expect: "healthcheck-present",
    },
    {
      kind: "inspect-image",
      image: options.webImage,
      expect: "healthcheck-present",
    },
    { kind: "migrate", image: options.apiImage, runtime, databasePath },
    {
      kind: "start",
      name: "api",
      image: options.apiImage,
      runtime,
      role: "api",
      databasePath,
      publish: { host: ports.api, container: 4000 },
    },
    {
      kind: "start",
      name: "worker",
      image: options.apiImage,
      runtime,
      role: "notification-worker",
      databasePath,
      publish: { host: ports.worker, container: 4001 },
    },
    {
      kind: "start",
      name: "web",
      image: options.webImage,
      runtime,
      role: "web",
      // The Web container reaches the API over the container network, where
      // the API's port is the same in both passes; only the *published* port
      // differs, so the contract can use one value for both.
      apiBaseUrl: "http://api:4000",
      publish: { host: ports.web, container: 3100 },
    },
    { kind: "contract", phase: "after-start" },
    { kind: "wait-healthy", names: ["api", "worker", "web"] },
    { kind: "runtime-identity", name: "api", runtime },
    { kind: "runtime-identity", name: "web", runtime },
    { kind: "wake", names: ["web", "worker"] },
    { kind: "contract", phase: "after-wake" },
    { kind: "stop-clean", names: ["api", "worker", "web"] },
    { kind: "teardown" },
  ];
}

/**
 * The `docker` arguments for a step that starts or migrates a container.
 *
 * The arguments are a value, not a side effect, so the invariants the
 * deployment depends on — one shared volume for the migration and both
 * database roles, the runtime under test on every container, the readiness
 * secrets on the API — are asserted by the test without Docker. Only the
 * execution needs Docker.
 */
export function containerRunArgs(
  step: Extract<ContractStep, { kind: "migrate" | "start" }>,
  options: PlanOptions,
): string[] {
  if (step.kind === "migrate") {
    // The schema is migrated by the image, under the runtime under test,
    // in a container of its own: the API refuses to start on a pending
    // schema, and a migration inside the starting server would race with
    // it.
    return [
      "run",
      "--rm",
      "-v",
      `${options.volume}:/var/lib/no-wave`,
      "-e",
      "DATABASE_PROVIDER=sqlite",
      "-e",
      `DATABASE_PATH=${step.databasePath}`,
      step.image,
      step.runtime,
      "apps/api/src/persistence/migrate.ts",
    ];
  }
  const args = ["run", "-d", "--network", options.network, "--name", step.name];
  if (step.role !== "web")
    args.push("-v", `${options.volume}:/var/lib/no-wave`);
  args.push("-e", `RUNTIME=${step.runtime}`, "-e", "HOST=0.0.0.0");
  if (step.role === "api" || step.role === "notification-worker") {
    args.push(
      "-e",
      `PORT=${step.publish?.container ?? 4000}`,
      "-e",
      "DATABASE_PROVIDER=sqlite",
      "-e",
      `DATABASE_PATH=${step.databasePath}`,
    );
    if (step.role === "api") {
      args.push(
        "-e",
        `BFF_CLIENT_ADDRESS_SECRET=${options.secrets.bffClientAddressSecret}`,
        "-e",
        "TRUSTED_PROXY_HOPS=0",
        "-e",
        `AUTH_JWT_SECRET=${options.secrets.authJwtSecret}`,
        "-e",
        `AUTH_JWT_ISSUER=${options.secrets.authJwtIssuer}`,
        "-e",
        `AUTH_JWT_AUDIENCE=${options.secrets.authJwtAudience}`,
      );
    } else {
      // The worker serves no HTTP API of its own; it only drains the
      // outbox and reports its health on its own port.
      args.push(
        "-e",
        "SERVICE_ROLE=notification-worker",
        "-e",
        "OUTBOX_HEALTH_HOST=0.0.0.0",
        "-e",
        "OUTBOX_HEALTH_PORT=4001",
      );
    }
  } else {
    args.push(
      "-e",
      `PORT=${step.publish?.container ?? 3100}`,
      "-e",
      `API_BASE_URL=${step.apiBaseUrl ?? ""}`,
      "-e",
      `BFF_CLIENT_ADDRESS_SECRET=${options.secrets.bffClientAddressSecret}`,
      "-e",
      "WEB_TRUSTED_PROXY_HOPS=0",
      "-e",
      `SITE_URL=${options.smoke.webUrl}`,
    );
  }
  if (step.publish)
    args.push("-p", `${step.publish.host}:${step.publish.container}`);
  args.push(step.image);
  return args;
}

/**
 * The runtime a pass runs under.
 *
 * An unknown value is refused with a sentence rather than silently defaulting:
 * "the image was asked for Bun" is the whole assertion of the Bun pass, so a
 * typo has to be loud.
 *
 * The runtime that comes back is the constant it names, not the value that
 * was read: a runtime is one of two names, and the string the environment
 * gave is not allowed to travel past the comparison that checks it.
 */
export function parseRuntime(value: string | undefined): ImageRuntime {
  if (value === "node") return "node";
  if (value === "bun") return "bun";
  throw new Error(
    `The container contract runs under node or bun, not ${value === undefined ? "nothing" : value}.`,
  );
}

/** The options a pass reads from the environment, with the CI defaults. */
export function optionsFromEnvironment(env: NodeJS.ProcessEnv): PlanOptions {
  const runtime = parseRuntime(env.CONTAINER_SMOKE_RUNTIME);
  const ports = PASS_PORTS[runtime];
  const apiImage = env.CONTAINER_API_IMAGE ?? "no-wave-api:ci";
  const webImage = env.CONTAINER_WEB_IMAGE ?? "no-wave-web-rr:ci";
  return {
    apiImage,
    webImage,
    network: env.CONTAINER_NETWORK ?? `nw-ci-${runtime}`,
    volume: env.CONTAINER_VOLUME ?? `nw-ci-db-${runtime}`,
    ports,
    secrets: {
      bffClientAddressSecret: env.BFF_CLIENT_ADDRESS_SECRET ?? "",
      authJwtSecret: env.AUTH_JWT_SECRET ?? "",
      authJwtIssuer: env.AUTH_JWT_ISSUER ?? "",
      authJwtAudience: env.AUTH_JWT_AUDIENCE ?? "",
    },
    smoke: {
      webUrl: env.SMOKE_WEB_URL ?? `http://127.0.0.1:${ports.web}`,
      apiUrl: env.SMOKE_API_URL ?? `http://127.0.0.1:${ports.api}`,
      workerUrl: env.SMOKE_WORKER_URL ?? `http://127.0.0.1:${ports.worker}`,
      timeoutMs: Number(env.SMOKE_TIMEOUT_MS ?? 60_000),
      expectFixtures: env.SMOKE_EXPECT_FIXTURES === "true",
      notifications: env.SMOKE_NOTIFICATIONS !== "false",
    },
  };
}

/**
 * A failure text, safe to write into a log line.
 *
 * The pass takes its configuration from the environment — image tags, URLs,
 * the fixture secrets — and the environment is where those secrets live, so a
 * message that quotes the configuration can quote a secret with it. The
 * redaction is the boundary between the two: the known secret values are
 * masked wherever they appear, DSN-shaped credentials are masked by pattern,
 * and the line is flattened and capped before it is written (audit F-21).
 *
 * The name is part of the boundary. A call to a function whose name says it
 * obfuscates — `redact…` — is what a static analyser reads as the point where
 * an environment-derived value stops being one, so the word has to stay in the
 * name: renaming the helper to something neutral would put the environment
 * back into the log.
 */
export function redactedFailureText(
  message: string,
  secrets: readonly string[] = secretValues(),
): string {
  return (
    redactDiagnostic(message, { secrets: [...secrets], maxLength: 1000 }) ?? ""
  );
}

/**
 * The GitHub Actions annotation for a failure, with no secret in it.
 *
 * The message is masked before it is written, and the title is built from the
 * runtime — a name from a closed set — rather than from anything the
 * environment provided.
 */
function annotation(runtime: ImageRuntime, message: string): void {
  const escaped = redactedFailureText(message)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A")
    .slice(0, 1000);
  console.log(`::error title=container contract (${runtime})::${escaped}`);
}

function docker(args: string[], options: { capture?: boolean } = {}): string {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error)
    throw new Error(
      `docker ${args[0]} could not be started: ${result.error.message}`,
    );
  if (result.status !== 0) {
    const detail = options.capture
      ? `${result.stdout ?? ""}${result.stderr ?? ""}`.trim()
      : "";
    throw new Error(
      `docker ${args[0]} failed with exit code ${result.status ?? "unknown"}${detail ? `: ${detail.slice(0, 400)}` : ""}`,
    );
  }
  return options.capture ? (result.stdout ?? "") : "";
}

/** The health check of one container, or an empty string when it has none. */
function healthOf(name: string): string {
  try {
    return docker(
      [
        "inspect",
        "--format",
        "{{if .State.Health}}{{.State.Health.Status}}{{end}}",
        name,
      ],
      {
        capture: true,
      },
    ).trim();
  } catch {
    return "";
  }
}

/** Wait for one container's own Docker health check to reach `healthy`. */
async function waitHealthy(name: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const health = healthOf(name);
    if (health === "healthy") return;
    if (health === "unhealthy")
      throw new Error(`the ${name} container reported itself unhealthy`);
    if (Date.now() >= deadline)
      throw new Error(`the ${name} container never became healthy`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

/** The shared HTTP contract, run against the started roles. */
function runContract(options: PlanOptions): void {
  const script = join(
    fileURLToPath(new URL(".", import.meta.url)),
    "container-smoke.ts",
  );
  if (!existsSync(script))
    throw new Error(`the shared smoke contract is missing at ${script}`);
  const result = spawnSync(process.execPath, [script], {
    stdio: "inherit",
    env: {
      ...process.env,
      SMOKE_WEB_URL: options.smoke.webUrl,
      SMOKE_API_URL: options.smoke.apiUrl,
      SMOKE_WORKER_URL: options.smoke.workerUrl,
      SMOKE_TIMEOUT_MS: String(options.smoke.timeoutMs),
      SMOKE_EXPECT_FIXTURES: String(options.smoke.expectFixtures),
      SMOKE_NOTIFICATIONS: String(options.smoke.notifications),
    },
  });
  if (result.status !== 0) throw new Error("the shared HTTP contract failed");
}

/** The state of every container the pass created, for the failure report. */
function diagnostics(names: string[]): void {
  for (const name of names) {
    try {
      const state = docker(
        [
          "inspect",
          "--format",
          "{{.Name}} status={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}",
          name,
        ],
        { capture: true },
      ).trim();
      console.log(redactedFailureText(state));
    } catch {
      // A container that never existed has no state to report.
    }
    try {
      docker(["logs", "--tail", "80", name], { capture: true });
    } catch {
      // The logs are a courtesy; their absence must not mask the failure.
    }
  }
}

/**
 * Run one pass.
 *
 * Every failure is reported as an annotation with a bounded message, because
 * a runner's full log is not always downloadable and an annotation is.
 */
export async function runPass(
  runtime: ImageRuntime,
  options: PlanOptions,
): Promise<void> {
  const plan = contractPlan(runtime, options);
  const created: string[] = [];
  let coldStartMs = 0;
  let wakeMs = 0;
  // The cold start that matters is the Web tier's: a scale-to-zero host
  // charges the user for the time between the request arriving and the page
  // being served, and the Web container is the last one up. The migration and
  // the API's own start are setup, not the cold start.
  let webStartedAt = 0;
  let wakeStartedAt = 0;
  try {
    for (const step of plan) {
      switch (step.kind) {
        case "inspect-image": {
          if (step.expect === "nonroot-user") {
            const user = docker(
              ["image", "inspect", "--format", "{{.Config.User}}", step.image],
              {
                capture: true,
              },
            ).trim();
            if (user !== "node")
              throw new Error(
                `the ${step.image} image must run as the node user, not ${user || "nobody"}`,
              );
            const uid = docker(["run", "--rm", step.image, "id", "-u"], {
              capture: true,
            }).trim();
            if (uid === "0")
              throw new Error(`the ${step.image} image runs as root`);
          } else {
            const health = docker(
              [
                "image",
                "inspect",
                "--format",
                "{{if .Config.Healthcheck}}yes{{end}}",
                step.image,
              ],
              { capture: true },
            ).trim();
            if (health !== "yes")
              throw new Error(
                `the ${step.image} image declares no health check`,
              );
          }
          break;
        }
        case "migrate": {
          docker(containerRunArgs(step, options));
          break;
        }
        case "start": {
          docker(containerRunArgs(step, options));
          created.push(step.name);
          if (step.role === "web") webStartedAt = Date.now();
          break;
        }
        case "contract": {
          runContract(options);
          if (step.phase === "after-start") {
            coldStartMs = Date.now() - webStartedAt;
            // The bound is the deployment's: a host that scales to zero
            // makes the user wait for this. Sixty seconds is the ceiling
            // the CI has always enforced for the Web tier's cold start.
            if (coldStartMs > 60_000)
              throw new Error(
                `the Web container's cold start took ${coldStartMs} ms, past the 60 s bound`,
              );
          } else wakeMs = Date.now() - wakeStartedAt;
          break;
        }
        case "runtime-identity": {
          // The role states its runtime in its startup log. If it does not,
          // the container is not running under the runtime that was asked
          // for, and the rest of the contract would prove the wrong thing.
          const expected = `"runtime":"${step.runtime}"`;
          const deadline = Date.now() + options.smoke.timeoutMs;
          for (;;) {
            const logs = docker(["logs", step.name], { capture: true });
            if (logs.includes(expected)) break;
            const state = docker(
              ["inspect", "--format", "{{.State.Status}}", step.name],
              { capture: true },
            ).trim();
            if (state === "exited" || state === "dead")
              throw new Error(
                `the ${step.name} container exited before it reported that it runs under ${step.runtime}`,
              );
            if (Date.now() >= deadline)
              throw new Error(
                `the ${step.name} container never reported that it runs under ${step.runtime}`,
              );
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
          break;
        }
        case "wait-healthy": {
          for (const name of step.names)
            await waitHealthy(name, options.smoke.timeoutMs);
          for (const name of step.names) {
            const uid = docker(["exec", name, "id", "-u"], {
              capture: true,
            }).trim();
            if (uid === "0")
              throw new Error(`the ${name} container runs as root`);
          }
          break;
        }
        case "wake": {
          wakeStartedAt = Date.now();
          for (const name of step.names) {
            docker(["stop", name]);
            // `docker stop` sends SIGTERM and waits. The exit code is the
            // server's own answer about whether it shut down gracefully,
            // and it is only meaningful while the container is stopped.
            const code = docker(
              ["inspect", "--format", "{{.State.ExitCode}}", name],
              { capture: true },
            ).trim();
            if (code !== "0")
              throw new Error(
                `the ${name} container stopped with exit code ${code}, not 0`,
              );
          }
          for (const name of step.names) docker(["start", name]);
          break;
        }
        case "stop-clean": {
          for (const name of step.names) docker(["stop", name]);
          for (const name of step.names) {
            const code = docker(
              ["inspect", "--format", "{{.State.ExitCode}}", name],
              { capture: true },
            ).trim();
            if (code !== "0")
              throw new Error(
                `the ${name} container stopped with exit code ${code}, not 0`,
              );
          }
          break;
        }
        case "teardown": {
          teardown(options, created);
          break;
        }
      }
    }
    console.log(
      `The ${runtime} pass met the whole contract: cold start ${coldStartMs} ms, start again from stopped ${wakeMs} ms, every role healthy and stopped cleanly.`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    annotation(runtime, message);
    diagnostics(created);
    throw error;
  } finally {
    // The teardown runs on the failure path too. A leftover container would
    // make the *next* pass fail for the wrong reason — a name conflict reads
    // like a contract failure, and the real failure would be lost.
    teardown(options, created);
  }
}

/** Remove everything the pass created. */
function teardown(options: PlanOptions, created: string[]): void {
  for (const name of created) {
    try {
      docker(["rm", "-f", name]);
    } catch {
      // A container that is already gone is not a teardown failure.
    }
  }
  try {
    docker(["network", "rm", options.network]);
  } catch {
    // The network may already be gone.
  }
  try {
    docker(["volume", "rm", options.volume]);
  } catch {
    // The volume may already be gone.
  }
}

/** The entry point. */
async function main(): Promise<void> {
  const runtime = parseRuntime(process.env.CONTAINER_SMOKE_RUNTIME);
  const options = optionsFromEnvironment(process.env);
  // A runner that was cancelled mid-pass can leave the network and the
  // volume behind, and `docker network create` refuses an existing name. The
  // leftovers are this pass's own objects — the names carry the runtime — so
  // removing them first is safe and makes the pass repeatable.
  for (const name of [options.network]) {
    try {
      docker(["network", "rm", name]);
    } catch {
      // Nothing to remove is the normal case.
    }
  }
  for (const name of [options.volume]) {
    try {
      docker(["volume", "rm", name]);
    } catch {
      // Nothing to remove is the normal case.
    }
  }
  docker(["network", "create", options.network]);
  docker(["volume", "create", options.volume]);
  await runPass(runtime, options);
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(redactedFailureText(message));
    process.exitCode = 1;
  });
}
