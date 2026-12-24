/**
 * Shared, dependency-free configuration helpers for the local development
 * tooling (`pnpm setup:local`, `pnpm dev`, `pnpm check:local`).
 *
 * Design boundary: this module never imports application code from `apps/*`.
 * The scripts talk to the running system through its public interfaces (HTTP
 * for the API and the Web dev server, process exit codes for child processes),
 * so the tooling keeps working when an adapter, store or framework changes, and
 * so it cannot silently drift from a production code path it does not own.
 *
 * Everything here is pure so it can be unit tested without Docker, a database,
 * a browser or an HTTP server.
 */
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseRuntimeRequest,
  RUNTIME_VARIABLE,
  type RuntimeRequest,
} from "./runtime-target.ts";

const thisDirectory = dirname(fileURLToPath(import.meta.url));

export const repositoryRoot = resolve(thisDirectory, "../..");
export const localEnvFile = resolve(repositoryRoot, ".env.local");
export const envTemplateFile = resolve(repositoryRoot, ".env.example");
export const apiPackageDirectory = resolve(repositoryRoot, "apps/api");
export const webPackageDirectory = resolve(repositoryRoot, "apps/web-rr");

/** The runtime range pinned by `package.json#engines` and CI. */
export const MIN_SUPPORTED_NODE_MAJOR = 24;
export const MAX_SUPPORTED_NODE_MAJOR = 25;

/**
 * `apps/api` rejects a shorter JWT secret by throwing during sign-in, which the
 * REST layer reports as `503 SERVICE_UNAVAILABLE` "Identity is not configured."
 * The cause is invisible to a client, so the tooling checks the length up front.
 */
export const MIN_AUTH_SECRET_BYTES = 32;

/**
 * The signed client-address bridge accepts a key of 32 to 512 non-whitespace
 * ASCII characters. Both runtime validators enforce exactly this window
 * (`packages/web-http/src/client-address.node.ts` and
 * `apps/api/src/transport/rest/bff-client-address.ts`); the tooling repeats
 * the rule so an unusable key is a sentence at generation time instead of a
 * startup crash in one of the two processes.
 */
export const MIN_CLIENT_ADDRESS_SECRET_LENGTH = 32;
export const MAX_CLIENT_ADDRESS_SECRET_LENGTH = 512;
export const BFF_CLIENT_ADDRESS_SECRET_PATTERN = new RegExp(
  `^[\\x21-\\x7e]{${MIN_CLIENT_ADDRESS_SECRET_LENGTH},${MAX_CLIENT_ADDRESS_SECRET_LENGTH}}$`,
);

export const DEFAULT_API_PORT = 4000;
export const DEFAULT_WEB_PORT = 3000;
export const DEFAULT_WORKER_HEALTH_PORT = 4001;
export const DEFAULT_LISTEN_HOST = "0.0.0.0";
export const DEFAULT_LOOPBACK_HOST = "127.0.0.1";
export const DEFAULT_SQLITE_PATH = "data/no-wave.sqlite";
export const DEFAULT_POSTGRES_URL =
  "postgres://postgres:postgres@127.0.0.1:5432/no_wave_dev";
export const DEFAULT_POSTGRES_TEST_URL =
  "postgres://postgres:postgres@127.0.0.1:5432/no_wave_test";

export type LocalDevIssue = {
  code: string;
  message: string;
  remedy: string;
};

export type LocalDevConfig = {
  /**
   * `listenBaseUrl` is always this machine's loopback address for the port the
   * API will bind. `baseUrl` honours an explicit API_BASE_URL, which may point
   * at a different (for example containerised or remote) API.
   */
  api: { host: string; port: number; listenBaseUrl: string; baseUrl: string };
  web: { host: string; port: number; listenBaseUrl: string; baseUrl: string };
  worker: { host: string; port: number; listenBaseUrl: string };
  supervision: { recoveryTimeoutMs: number };
  persistence: { provider: string; description: string; external: boolean };
  auth: { configuredBytes: number };
  issues: LocalDevIssue[];
};

/**
 * Load `<repository>/.env.local` into `process.env` when it exists.
 *
 * `process.loadEnvFile` never overwrites a variable that is already set, so an
 * explicit shell export keeps precedence over the file. That matches the
 * workspace launcher's behaviour and the Web app's environment loader.
 */
export function loadLocalEnvFile(path = localEnvFile): boolean {
  if (typeof process.loadEnvFile !== "function") return false;
  try {
    process.loadEnvFile(path);
    return true;
  } catch {
    // A missing file is the normal case in CI and container builds.
    return false;
  }
}

export function parseNodeVersion(
  version: string,
): { major: number; minor: number; patch: number } | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function evaluateNodeVersion(version: string): {
  supported: boolean;
  message: string;
} {
  const parsed = parseNodeVersion(version);
  if (!parsed) {
    return {
      supported: false,
      message: `Unable to parse the Node.js version "${version}". Expected ${MIN_SUPPORTED_NODE_MAJOR}.x.`,
    };
  }
  if (
    parsed.major >= MIN_SUPPORTED_NODE_MAJOR &&
    parsed.major <= MAX_SUPPORTED_NODE_MAJOR
  ) {
    if (parsed.major > 24 || (parsed.major === 24 && parsed.minor >= 15)) {
      return {
        supported: true,
        message: `Node.js ${version} is supported; node:sqlite is a Release Candidate API on this minor.`,
      };
    }
    return {
      supported: true,
      message: `Node.js ${version} is supported; Node.js 24.15.0 or newer is recommended for the SQLite provider.`,
    };
  }
  if (parsed.major < MIN_SUPPORTED_NODE_MAJOR) {
    return {
      supported: false,
      message: `Node.js ${version} is older than the supported ${MIN_SUPPORTED_NODE_MAJOR}.x line.`,
    };
  }
  return {
    supported: false,
    message: `Node.js ${version} is newer than the supported ${MIN_SUPPORTED_NODE_MAJOR}.x–${MAX_SUPPORTED_NODE_MAJOR}.x line.`,
  };
}

export function evaluateAuthSecret(secret: string | undefined): {
  ok: boolean;
  bytes: number;
  issue?: LocalDevIssue;
} {
  if (typeof secret !== "string" || secret.length === 0) {
    return {
      ok: false,
      bytes: 0,
      issue: {
        code: "AUTH_SECRET_MISSING",
        message: "AUTH_JWT_SECRET is not set.",
        remedy:
          "Run `pnpm setup:local` to generate .env.local, or export a secret of at least 32 bytes.",
      },
    };
  }
  const bytes = Buffer.byteLength(secret, "utf8");
  if (bytes < MIN_AUTH_SECRET_BYTES) {
    return {
      ok: false,
      bytes,
      issue: {
        code: "AUTH_SECRET_TOO_SHORT",
        message: `AUTH_JWT_SECRET is ${bytes} bytes; the API requires at least ${MIN_AUTH_SECRET_BYTES}.`,
        remedy:
          "Run `pnpm setup:local --force` to regenerate .env.local, or export a longer secret.",
      },
    };
  }
  return { ok: true, bytes };
}

/**
 * The bridge key is a separate secret from the JWT one, and it is shared with
 * the Web server, so it is checked before it is written anywhere: a key the
 * runtime would reject is a broken local stack, not a warning.
 */
export function evaluateClientAddressSecret(secret: string | undefined): {
  ok: boolean;
  length: number;
  issue?: LocalDevIssue;
} {
  if (typeof secret !== "string" || secret.length === 0) {
    return {
      ok: false,
      length: 0,
      issue: {
        code: "BFF_CLIENT_ADDRESS_SECRET_MISSING",
        message: "BFF_CLIENT_ADDRESS_SECRET is not set.",
        remedy:
          "Run `pnpm setup:local` to generate .env.local, or set a separate key of at least 32 non-whitespace ASCII characters.",
      },
    };
  }
  if (!BFF_CLIENT_ADDRESS_SECRET_PATTERN.test(secret)) {
    return {
      ok: false,
      length: secret.length,
      issue: {
        code: "BFF_CLIENT_ADDRESS_SECRET_INVALID",
        message: `BFF_CLIENT_ADDRESS_SECRET is ${secret.length} characters; the bridge requires ${MIN_CLIENT_ADDRESS_SECRET_LENGTH} to ${MAX_CLIENT_ADDRESS_SECRET_LENGTH} non-whitespace ASCII characters.`,
        remedy:
          "Use >=32 random bytes encoded as base64url or hex; never reuse AUTH_JWT_SECRET.",
      },
    };
  }
  return { ok: true, length: secret.length };
}

export function parsePort(
  value: string | undefined,
  fallback: number,
  name: string,
): { port: number; issue?: LocalDevIssue } {
  if (value === undefined || value.trim() === "") return { port: fallback };
  const trimmed = value.trim();
  if (!/^\d{1,5}$/.test(trimmed)) {
    return {
      port: fallback,
      issue: {
        code: "INVALID_PORT",
        message: `${name}="${value}" is not a port number.`,
        remedy: `Set ${name} to an integer between 1 and 65535.`,
      },
    };
  }
  const port = Number(trimmed);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return {
      port: fallback,
      issue: {
        code: "INVALID_PORT",
        message: `${name}="${value}" is outside 1-65535.`,
        remedy: `Set ${name} to an integer between 1 and 65535.`,
      },
    };
  }
  return { port };
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const LOCAL_DATABASE_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "0.0.0.0",
  "postgres",
  "host.docker.internal",
]);

/**
 * True only for connection URLs that resolve to a developer machine or the
 * local compose service. A Neon/managed host is external even if its password
 * would be redacted: routine local development must not spend remote quota.
 */
export function isLocalDatabaseUrl(value: string | undefined): boolean {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return hostname === "" || LOCAL_DATABASE_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

function hasExternalDatabaseUrl(env: NodeJS.ProcessEnv): boolean {
  for (const name of ["DATABASE_URL", "DATABASE_URL_UNPOOLED"] as const) {
    const value = nonEmpty(env[name]);
    if (value && !isLocalDatabaseUrl(value)) return true;
  }
  return false;
}

/**
 * Build the origin used by *this machine* to reach a local process. Loopback is
 * spelled `127.0.0.1` rather than `localhost` on purpose: `localhost` may
 * resolve to `::1` while the server listens on IPv4 only, which produces an
 * `ECONNREFUSED` that looks like "the API is not running".
 */
export function loopbackBaseUrl(port: number): string {
  return `http://${DEFAULT_LOOPBACK_HOST}:${port}`;
}

/** Strip credentials from a connection URL so it is safe to print. */
export function redactDatabaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "<unparseable DATABASE_URL>";
  }
  if (url.password) url.password = "***";
  return url.toString();
}

export function resolveLocalDevConfig(
  env: NodeJS.ProcessEnv = process.env,
): LocalDevConfig {
  const issues: LocalDevIssue[] = [];

  const apiPort = parsePort(
    nonEmpty(env.API_PORT) ?? nonEmpty(env.PORT),
    DEFAULT_API_PORT,
    "PORT",
  );
  if (apiPort.issue) issues.push(apiPort.issue);
  const webPort = parsePort(
    nonEmpty(env.WEB_PORT),
    DEFAULT_WEB_PORT,
    "WEB_PORT",
  );
  if (webPort.issue) issues.push(webPort.issue);

  const apiHost = nonEmpty(env.HOST) ?? DEFAULT_LISTEN_HOST;
  const webHost = nonEmpty(env.WEB_HOST) ?? DEFAULT_LISTEN_HOST;
  const workerPort = parsePort(
    nonEmpty(env.OUTBOX_HEALTH_PORT),
    DEFAULT_WORKER_HEALTH_PORT,
    "OUTBOX_HEALTH_PORT",
  );
  if (workerPort.issue)
    issues.push({ ...workerPort.issue, code: "INVALID_WORKER_PORT" });
  const workerHost = nonEmpty(env.OUTBOX_HEALTH_HOST) ?? DEFAULT_LOOPBACK_HOST;
  const recoveryInput = nonEmpty(env.DEV_RECOVERY_TIMEOUT_MS) ?? "15000";
  const recoveryTimeoutMs = Number(recoveryInput);
  if (
    !/^\d+$/.test(recoveryInput) ||
    !Number.isSafeInteger(recoveryTimeoutMs) ||
    recoveryTimeoutMs < 1000 ||
    recoveryTimeoutMs > 120_000
  ) {
    issues.push({
      code: "INVALID_DEV_RECOVERY_TIMEOUT",
      message: "DEV_RECOVERY_TIMEOUT_MS is not a bounded recovery deadline.",
      remedy:
        "Use an integer between 1000 and 120000 milliseconds; the default is 15000.",
    });
  }
  const configuredApiBaseUrl = nonEmpty(env.API_BASE_URL);
  const configuredWebBaseUrl = nonEmpty(env.WEB_BASE_URL);

  const auth = evaluateAuthSecret(env.AUTH_JWT_SECRET);
  if (auth.issue) issues.push(auth.issue);

  const provider =
    nonEmpty(env.DATABASE_PROVIDER) ??
    (nonEmpty(env.DATABASE_URL) ? "postgres" : "sqlite");
  const external = provider === "postgres" && hasExternalDatabaseUrl(env);
  let description: string;
  if (provider === "sqlite") {
    const configuredPath = nonEmpty(env.DATABASE_PATH) ?? DEFAULT_SQLITE_PATH;
    if (configuredPath === ":memory:")
      issues.push({
        code: "WORKER_REQUIRES_DURABLE_DB",
        message:
          "An in-memory SQLite database cannot be shared by the API and notification worker.",
        remedy:
          "Use a file in DATABASE_PATH (for example data/no-wave.sqlite), then run `pnpm db:migrate`.",
      });
    const absolutePath =
      configuredPath === ":memory:"
        ? configuredPath
        : resolve(apiPackageDirectory, configuredPath);
    // A repository-relative path is enough to find the file and avoids leaking
    // the developer's home directory into copied terminal output.
    const label =
      configuredPath === ":memory:"
        ? ":memory:"
        : relative(repositoryRoot, absolutePath).replaceAll("\\", "/");
    description = `SQLite (${label})`;
  } else if (provider === "postgres") {
    const url = nonEmpty(env.DATABASE_URL);
    if (external)
      description = "PostgreSQL (external DATABASE_URL; host withheld)";
    else if (url) description = `PostgreSQL (${redactDatabaseUrl(url)})`;
    else description = "PostgreSQL (DATABASE_URL is not set)";
  } else {
    description = `${provider} (no adapter is registered for this provider)`;
  }

  return {
    api: {
      host: apiHost,
      port: apiPort.port,
      listenBaseUrl: loopbackBaseUrl(apiPort.port),
      baseUrl: configuredApiBaseUrl ?? loopbackBaseUrl(apiPort.port),
    },
    web: {
      host: webHost,
      port: webPort.port,
      listenBaseUrl: loopbackBaseUrl(webPort.port),
      baseUrl: configuredWebBaseUrl ?? loopbackBaseUrl(webPort.port),
    },
    worker: {
      host: workerHost,
      port: workerPort.port,
      listenBaseUrl: loopbackBaseUrl(workerPort.port),
    },
    supervision: { recoveryTimeoutMs },
    persistence: { provider, description, external },
    auth: { configuredBytes: auth.bytes },
    issues,
  };
}

export type LocalEnvFileOptions = {
  jwtSecret: string;
  /**
   * The signed client-address bridge key. It is required, not optional: the
   * local file feeds the API and the Web at the same time, and a file without
   * a bridge key silently merges every visitor into the Web's own socket
   * address — one shared identity bucket and one shared anonymous view count
   * for the whole machine.
   */
  clientAddressSecret: string;
  provider: "sqlite" | "postgres";
  databaseUrl?: string;
  testDatabaseUrl?: string;
  apiPort?: number;
  webPort?: number;
};

/**
 * Render a `.env.local` for local development only. Kept pure so the generated
 * contract is asserted by tests instead of by a manual copy of the template.
 */
export function buildLocalEnvFile(options: LocalEnvFileOptions): string {
  const apiPort = options.apiPort ?? DEFAULT_API_PORT;
  const webPort = options.webPort ?? DEFAULT_WEB_PORT;
  const bridgeSecret = evaluateClientAddressSecret(options.clientAddressSecret);
  if (!bridgeSecret.ok) {
    // A key the runtime would reject is written nowhere: the file is the
    // contract for both processes, so a broken key has to stop the generation
    // instead of producing a local stack that fails in a stranger way later.
    throw new Error(
      `${bridgeSecret.issue?.message} ${bridgeSecret.issue?.remedy}`,
    );
  }
  // Never persist a remote/Neon URL inherited from the shell into a local file.
  const databaseUrl =
    options.databaseUrl && isLocalDatabaseUrl(options.databaseUrl)
      ? options.databaseUrl
      : DEFAULT_POSTGRES_URL;
  const persistence =
    options.provider === "postgres"
      ? [
          "DATABASE_PROVIDER=postgres",
          `DATABASE_URL=${databaseUrl}`,
          "# `pnpm --filter @no-wave/api migrate` uses DATABASE_URL_UNPOOLED first when set.",
          "# DATABASE_URL_UNPOOLED=",
          "# Uncomment after `pnpm db:up` if you also want the PostgreSQL integration tests",
          "# to run as part of `pnpm test`:",
          `# TEST_DATABASE_URL=${options.testDatabaseUrl ?? DEFAULT_POSTGRES_TEST_URL}`,
        ]
      : [
          "DATABASE_PROVIDER=sqlite",
          `DATABASE_PATH=${DEFAULT_SQLITE_PATH}`,
          "# Optional: apply SQLite migrations at API startup (local/test convenience only).",
          "# DATABASE_AUTO_MIGRATE=true",
        ];

  return [
    "# Generated by `pnpm setup:local` for local development only.",
    "# This file is git-ignored. Never put shared, staging or production",
    "# credentials in it, and never point it at a database you cannot destroy.",
    "# Full option reference: .env.example",
    "",
    "# --- Persistence -----------------------------------------------------------",
    ...persistence,
    "",
    "# --- API process -----------------------------------------------------------",
    `HOST=${DEFAULT_LISTEN_HOST}`,
    `PORT=${apiPort}`,
    `AUTH_JWT_SECRET=${options.jwtSecret}`,
    "AUTH_JWT_ISSUER=http://localhost:4000",
    "AUTH_JWT_AUDIENCE=no-wave",
    "AUTH_JWT_MAX_TTL_SECONDS=900",
    "# Bridge mode: the signed client-address key replaces the legacy positional",
    "# hop policy, and the API refuses to start with a non-zero hop count.",
    "TRUSTED_PROXY_HOPS=0",
    "",
    "# --- Visitor address provenance (Web + API, ADR 0027) -------------------------",
    "# The signed client-address bridge. The Web signs each upstream request with",
    "# the visitor's address and the API verifies it, so every visitor keeps its",
    "# own identity, quota and anonymous-view bucket instead of sharing the Web's",
    "# socket address. Generated here because this file feeds both processes;",
    "# it is a separate key from AUTH_JWT_SECRET and must never be reused as one.",
    `BFF_CLIENT_ADDRESS_SECRET=${options.clientAddressSecret}`,
    "",
    "# --- Web dev server --------------------------------------------------------",
    "# Read by apps/web-rr/vite.config.ts, so one root file configures both processes.",
    `API_BASE_URL=${loopbackBaseUrl(apiPort)}`,
    `WEB_PORT=${webPort}`,
    "# The browser is observed directly in local development: no proxy in front.",
    "WEB_TRUSTED_PROXY_HOPS=0",
    "",
  ].join("\n");
}

/**
 * Extract `KEY` names from an env template. A commented placeholder such as
 * `# DATABASE_URL=...` documents an optional variable, so it counts.
 */
export function extractEnvTemplateKeys(template: string): string[] {
  const keys: string[] = [];
  for (const line of template.split(/\r?\n/)) {
    const match = /^(?:#\s*)?(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(
      line.trim(),
    );
    if (match && !keys.includes(match[1])) keys.push(match[1]);
  }
  return keys;
}

/** Extract the active `KEY` names from a rendered `.env` document. */
export function extractEnvFileKeys(document: string): string[] {
  const keys: string[] = [];
  for (const line of document.split(/\r?\n/)) {
    const match = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(line.trim());
    if (match && !keys.includes(match[1])) keys.push(match[1]);
  }
  return keys;
}

export type DevArguments = {
  apiOnly: boolean;
  webOnly: boolean;
  check: boolean;
  exit: boolean;
  /**
   * Which runtime the API and the worker run under.
   *
   * `auto` keeps the runtime that runs the development chain, which is what
   * every command did before the runtime became selectable.
   */
  runtime: RuntimeRequest;
  /**
   * The raw value of `--runtime`, when the option was given.
   *
   * The development chain needs to know whether the runtime was *stated* or
   * merely defaulted, because a stated option is more specific than the
   * environment: `NW_RUNTIME` decides the runtime when the command line is
   * silent, and the command line decides it when it speaks.
   */
  runtimeOption?: string;
};

/**
 * The runtime the development chain should use.
 *
 * The command line speaks first; `NW_RUNTIME` decides when the command line
 * is silent. `auto` is not a runtime name, so it does not silence the
 * environment: it means "whatever the configuration says, and if the
 * configuration says nothing, the runtime that runs this chain".
 *
 * The value is validated here, so a typo in the environment is a sentence
 * rather than a silent fallback to the runtime that happens to be running.
 */
export function devRuntimeRequest({
  args,
  environment = process.env,
}: {
  readonly args: Pick<DevArguments, "runtime" | "runtimeOption">;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}): RuntimeRequest {
  if (args.runtimeOption !== undefined) {
    const stated = parseRuntimeRequest(args.runtimeOption);
    if (stated !== "auto") return stated;
  }
  return parseRuntimeRequest(environment[RUNTIME_VARIABLE]);
}

export function parseDevArguments(argv: readonly string[]): {
  args?: DevArguments;
  error?: string;
} {
  const args: DevArguments = {
    apiOnly: false,
    webOnly: false,
    check: false,
    exit: false,
    runtime: "auto",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--api-only") args.apiOnly = true;
    else if (argument === "--web-only") args.webOnly = true;
    else if (argument === "--check") args.check = true;
    else if (argument === "--exit") args.exit = true;
    else if (argument === "--runtime" || argument.startsWith("--runtime=")) {
      const value = argument.startsWith("--runtime=")
        ? argument.slice("--runtime=".length)
        : argv[index + 1];
      if (value === undefined) {
        return {
          error: "--runtime needs a value: --runtime node or --runtime bun.",
        };
      }
      try {
        args.runtime = parseRuntimeRequest(value);
        args.runtimeOption = value;
      } catch (cause) {
        return {
          error: cause instanceof Error ? cause.message : "Unknown runtime.",
        };
      }
      if (!argument.startsWith("--runtime=")) index += 1;
    } else
      return {
        error: `Unknown option "${argument}". Supported: --api-only, --web-only, --check, --exit, --runtime.`,
      };
  }
  if (args.apiOnly && args.webOnly) {
    return { error: "--api-only and --web-only cannot be combined." };
  }
  if (args.exit && !args.check) {
    return {
      error:
        "--exit requires --check: it stops the processes after the connectivity probe.",
    };
  }
  return { args };
}

export type CheckArguments = {
  apiOnly: boolean;
  readOnly: boolean;
  apiBaseUrl?: string;
  webBaseUrl?: string;
  timeoutMs?: number;
};

export function parseCheckArguments(argv: readonly string[]): {
  args?: CheckArguments;
  error?: string;
} {
  const args: CheckArguments = { apiOnly: false, readOnly: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--api-only") args.apiOnly = true;
    else if (argument === "--read-only") args.readOnly = true;
    else if (
      argument === "--api-url" ||
      argument === "--web-url" ||
      argument === "--timeout"
    ) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        return { error: `Option "${argument}" requires a value.` };
      }
      index += 1;
      if (argument === "--api-url") args.apiBaseUrl = value;
      if (argument === "--web-url") args.webBaseUrl = value;
      if (argument === "--timeout") {
        const parsed = Number(value);
        if (!Number.isSafeInteger(parsed) || parsed <= 0) {
          return {
            error: `Option "--timeout" expects a positive integer number of milliseconds.`,
          };
        }
        args.timeoutMs = parsed;
      }
    } else {
      return {
        error: `Unknown option "${argument}". Supported: --api-only, --read-only, --api-url <url>, --web-url <url>, --timeout <ms>.`,
      };
    }
  }
  return { args };
}

/**
 * Disposable identity for the write probes. The API rate-limits registration by
 * IP (20 per hour) and by email (5 per hour), so each run uses a fresh email.
 */
export function buildProbeIdentity(
  now: Date = new Date(),
  random: () => number = Math.random,
): {
  email: string;
  password: string;
  slug: string;
  title: string;
} {
  const stamp = now
    .toISOString()
    .replace(/[-:.TZ]/g, "")
    .slice(0, 14);
  const suffix = Math.floor(random() * 36 ** 6)
    .toString(36)
    .padStart(6, "0");
  const token = `${stamp}${suffix}`.toLowerCase();
  return {
    email: `local-check-${token}@example.test`,
    password: "local-dev-check-password",
    slug: `local-dev-check-${stamp}-${suffix}`,
    title: `本地联调探针 ${stamp}`,
  };
}

/** Normalize a base URL to its origin so request `Origin` headers can match. */
export function originOf(baseUrl: string): string {
  const url = new URL(baseUrl);
  return url.origin;
}
