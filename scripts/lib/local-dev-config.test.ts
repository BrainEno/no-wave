import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildLocalEnvFile,
  devRuntimeRequest,
  buildProbeIdentity,
  envTemplateFile,
  evaluateAuthSecret,
  evaluateNodeVersion,
  extractEnvFileKeys,
  extractEnvTemplateKeys,
  isLocalDatabaseUrl,
  loopbackBaseUrl,
  parseCheckArguments,
  parseDevArguments,
  parsePort,
  redactDatabaseUrl,
  resolveLocalDevConfig,
} from "./local-dev-config.ts";

// The local tooling encodes three failure modes that were previously invisible:
// an unsupported Node major, a JWT secret shorter than 32 bytes (surfaced by the
// API only as 503 SERVICE_UNAVAILABLE), and an unusable port setting. These
// tests pin the rules, not the implementation.

test("Node.js support matches the pinned engines range", () => {
  assert.equal(evaluateNodeVersion("v24.16.0").supported, true);
  assert.equal(evaluateNodeVersion("v24.15.0").supported, true);
  assert.equal(evaluateNodeVersion("v25.9.0").supported, true);
  assert.equal(
    evaluateNodeVersion("v24.16.0").message.includes("Release Candidate"),
    true,
  );
  assert.match(evaluateNodeVersion("v24.10.0").message, /24\.15\.0 or newer/);
  assert.equal(evaluateNodeVersion("v22.22.3").supported, false);
  assert.match(
    evaluateNodeVersion("v22.22.3").message,
    /older than the supported 24\.x/,
  );
  assert.equal(evaluateNodeVersion("v26.0.0").supported, false);
  assert.match(
    evaluateNodeVersion("v26.0.0").message,
    /newer than the supported 24\.x/,
  );
  assert.equal(evaluateNodeVersion("not-a-version").supported, false);
});

test("AUTH_JWT_SECRET must be at least 32 bytes", () => {
  const missing = evaluateAuthSecret(undefined);
  assert.equal(missing.ok, false);
  assert.equal(missing.issue?.code, "AUTH_SECRET_MISSING");
  assert.match(missing.issue?.remedy ?? "", /setup:local/);

  const short = evaluateAuthSecret("a".repeat(31));
  assert.equal(short.ok, false);
  assert.equal(short.bytes, 31);
  assert.equal(short.issue?.code, "AUTH_SECRET_TOO_SHORT");

  const exact = evaluateAuthSecret("a".repeat(32));
  assert.equal(exact.ok, true);
  assert.equal(exact.bytes, 32);

  // Multi-byte characters count by bytes, matching Buffer.byteLength in the API.
  assert.equal(evaluateAuthSecret("密".repeat(16)).ok, true);
  assert.equal(evaluateAuthSecret("密".repeat(10)).ok, false);
});

test("port settings fall back and report invalid values", () => {
  assert.deepEqual(parsePort(undefined, 4000, "PORT"), { port: 4000 });
  assert.deepEqual(parsePort("  ", 4000, "PORT"), { port: 4000 });
  assert.deepEqual(parsePort("4100", 4000, "PORT"), { port: 4100 });
  const notANumber = parsePort("40 00", 4000, "PORT");
  assert.equal(notANumber.port, 4000);
  assert.equal(notANumber.issue?.code, "INVALID_PORT");
  assert.equal(parsePort("70000", 4000, "PORT").issue?.code, "INVALID_PORT");
  assert.equal(parsePort("0", 4000, "PORT").issue?.code, "INVALID_PORT");
});

test("local config derives loopback URLs and the persistence description", () => {
  const sqlite = resolveLocalDevConfig({
    DATABASE_PATH: "data/dev.sqlite",
    AUTH_JWT_SECRET: "x".repeat(48),
    PORT: "4100",
  });
  assert.equal(sqlite.api.baseUrl, loopbackBaseUrl(4100));
  assert.equal(sqlite.api.baseUrl, "http://127.0.0.1:4100");
  assert.equal(sqlite.web.baseUrl, "http://127.0.0.1:3000");
  assert.match(
    sqlite.persistence.description,
    /^SQLite \(.*apps[\\/]api[\\/]data[\\/]dev\.sqlite\)$/,
  );
  assert.equal(sqlite.persistence.external, false);
  assert.deepEqual(sqlite.issues, []);
  assert.equal(sqlite.auth.configuredBytes, 48);

  const postgres = resolveLocalDevConfig({
    DATABASE_PROVIDER: "postgres",
    DATABASE_URL: "postgres://user:secret-password@127.0.0.1:5432/no_wave_dev",
    AUTH_JWT_SECRET: "x".repeat(32),
  });
  assert.equal(postgres.persistence.provider, "postgres");
  assert.equal(postgres.persistence.external, false);
  assert.match(
    postgres.persistence.description,
    /^PostgreSQL \(postgres:\/\/user:\*\*\*@127\.0\.0\.1:5432\/no_wave_dev\)$/,
  );
  // The description is printed to the console, so credentials must never leak.
  assert.equal(
    postgres.persistence.description.includes("secret-password"),
    false,
  );

  // A legacy DATABASE_URL without DATABASE_PROVIDER keeps selecting PostgreSQL,
  // matching resolveDatabaseProvider in apps/api.
  const legacy = resolveLocalDevConfig({
    DATABASE_URL: "postgres://127.0.0.1:5432/dev",
    AUTH_JWT_SECRET: "x".repeat(32),
  });
  assert.equal(legacy.persistence.provider, "postgres");

  const neon = resolveLocalDevConfig({
    DATABASE_PROVIDER: "postgres",
    DATABASE_URL:
      "postgres://app:hunter2@ep-example.us-east-2.aws.neon.tech/no_wave?sslmode=require",
    AUTH_JWT_SECRET: "x".repeat(32),
  });
  assert.equal(neon.persistence.external, true);
  assert.equal(
    neon.persistence.description,
    "PostgreSQL (external DATABASE_URL; host withheld)",
  );
  assert.equal(neon.persistence.description.includes("neon.tech"), false);
  assert.equal(neon.persistence.description.includes("hunter2"), false);

  const unpooledOnly = resolveLocalDevConfig({
    DATABASE_PROVIDER: "postgres",
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/no_wave_dev",
    DATABASE_URL_UNPOOLED:
      "postgres://app:hunter2@ep-example.neon.tech/no_wave",
    AUTH_JWT_SECRET: "x".repeat(32),
  });
  assert.equal(unpooledOnly.persistence.external, true);

  const missingSecret = resolveLocalDevConfig({});
  assert.deepEqual(
    missingSecret.issues.map((issue) => issue.code),
    ["AUTH_SECRET_MISSING"],
  );
});

test("local database URLs are recognised without trusting remote hosts", () => {
  assert.equal(isLocalDatabaseUrl("postgres://u:p@127.0.0.1:5432/dev"), true);
  assert.equal(isLocalDatabaseUrl("postgresql://u:p@localhost:5432/dev"), true);
  assert.equal(isLocalDatabaseUrl("postgres://u:p@[::1]:5432/dev"), true);
  assert.equal(
    isLocalDatabaseUrl("postgres:///dev?host=/var/run/postgresql"),
    true,
  );
  assert.equal(
    isLocalDatabaseUrl("postgres://u:p@ep-example.neon.tech/dev"),
    false,
  );
  assert.equal(isLocalDatabaseUrl("not a url"), false);
  assert.equal(isLocalDatabaseUrl(undefined), false);
});

test("database URLs are redacted without becoming unusable", () => {
  assert.equal(
    redactDatabaseUrl(
      "postgres://app:hunter2@db.internal:5432/app?sslmode=require",
    ),
    "postgres://app:***@db.internal:5432/app?sslmode=require",
  );
  assert.equal(redactDatabaseUrl("not a url"), "<unparseable DATABASE_URL>");
  assert.equal(
    redactDatabaseUrl("postgres://db.internal/app"),
    "postgres://db.internal/app",
  );
});

test("generated .env.local documents every key it needs in .env.example", async () => {
  const template = await readFile(envTemplateFile, "utf8");
  const documented = new Set(extractEnvTemplateKeys(template));
  for (const provider of ["sqlite", "postgres"] as const) {
    const generated = buildLocalEnvFile({
      jwtSecret: "s".repeat(32),
      clientAddressSecret: "c".repeat(48),
      provider,
    });
    for (const key of extractEnvFileKeys(generated)) {
      assert.equal(
        documented.has(key),
        true,
        `${key} is generated by setup:local but missing from .env.example`,
      );
    }
    assert.equal(generated.endsWith("\n"), true);
    assert.equal(generated.includes("AUTH_JWT_SECRET="), true);
  }
});

test("generated .env.local carries a separate client-address bridge key", () => {
  const jwtSecret = "s".repeat(32);
  const clientAddressSecret = "c".repeat(48);
  const generated = buildLocalEnvFile({
    jwtSecret,
    clientAddressSecret,
    provider: "sqlite",
  });

  // The bridge key reaches both processes through this one file, so it has to
  // be in it — and it has to be a different value from the session secret.
  assert.match(
    generated,
    new RegExp(`^BFF_CLIENT_ADDRESS_SECRET=${clientAddressSecret}$`, "m"),
  );
  assert.equal(
    generated.includes(`AUTH_JWT_SECRET=${clientAddressSecret}`),
    false,
    "the bridge key must not double as the JWT secret",
  );
  // Bridge mode replaces the legacy positional hop policy on both sides.
  assert.match(generated, /^TRUSTED_PROXY_HOPS=0$/m);
  assert.match(generated, /^WEB_TRUSTED_PROXY_HOPS=0$/m);
});

test("buildLocalEnvFile refuses a bridge key the runtime would reject", () => {
  for (const invalid of ["", "short", "c".repeat(31), "c".repeat(513)]) {
    assert.throws(
      () =>
        buildLocalEnvFile({
          jwtSecret: "s".repeat(32),
          clientAddressSecret: invalid,
          provider: "sqlite",
        }),
      /BFF_CLIENT_ADDRESS_SECRET/,
      `"${invalid}" must not reach the generated file`,
    );
  }
  // A key with whitespace is refused too: the runtime's window is printable
  // ASCII without spaces, because the value travels in an env file.
  assert.throws(
    () =>
      buildLocalEnvFile({
        jwtSecret: "s".repeat(32),
        clientAddressSecret: `${"c".repeat(31)} `,
        provider: "sqlite",
      }),
    /BFF_CLIENT_ADDRESS_SECRET/,
  );
});

test("generated .env.local never persists a remote database URL", () => {
  const remote = buildLocalEnvFile({
    jwtSecret: "s".repeat(32),
    clientAddressSecret: "c".repeat(48),
    provider: "postgres",
    databaseUrl:
      "postgres://app:hunter2@ep-example.neon.tech/no_wave?sslmode=require",
  });
  assert.equal(remote.includes("neon.tech"), false);
  assert.equal(remote.includes("hunter2"), false);
  assert.match(
    remote,
    /^DATABASE_URL=postgres:\/\/postgres:postgres@127\.0\.0\.1:5432\/no_wave_dev$/m,
  );

  const local = buildLocalEnvFile({
    jwtSecret: "s".repeat(32),
    clientAddressSecret: "c".repeat(48),
    provider: "postgres",
    databaseUrl: "postgres://dev:dev@127.0.0.1:5433/custom",
  });
  assert.match(
    local,
    /^DATABASE_URL=postgres:\/\/dev:dev@127\.0\.0\.1:5433\/custom$/m,
  );
});

test("generated .env.local selects exactly one persistence provider", () => {
  const sqlite = buildLocalEnvFile({
    jwtSecret: "s".repeat(32),
    clientAddressSecret: "c".repeat(48),
    provider: "sqlite",
  });
  assert.match(sqlite, /^DATABASE_PROVIDER=sqlite$/m);
  assert.equal(/^DATABASE_URL=/m.test(sqlite), false);

  const postgres = buildLocalEnvFile({
    jwtSecret: "s".repeat(32),
    clientAddressSecret: "c".repeat(48),
    provider: "postgres",
  });
  assert.match(postgres, /^DATABASE_PROVIDER=postgres$/m);
  assert.match(postgres, /^DATABASE_URL=postgres:\/\//m);
  // The integration-test database stays opt-in, so `pnpm test` does not start
  // failing merely because a developer generated a PostgreSQL profile.
  assert.equal(/^TEST_DATABASE_URL=/m.test(postgres), false);
  assert.match(postgres, /^# TEST_DATABASE_URL=postgres:/m);
});

test("dev and check argument parsing rejects unknown options", () => {
  assert.deepEqual(parseDevArguments([]).args, {
    apiOnly: false,
    webOnly: false,
    check: false,
    exit: false,
    runtime: "auto",
  });
  assert.deepEqual(parseDevArguments(["--api-only", "--check"]).args, {
    apiOnly: true,
    webOnly: false,
    check: true,
    exit: false,
    runtime: "auto",
  });
  assert.deepEqual(
    parseDevArguments(["--api-only", "--check", "--exit"]).args,
    {
      apiOnly: true,
      webOnly: false,
      check: true,
      exit: true,
      runtime: "auto",
    },
  );
  assert.match(
    parseDevArguments(["--api-only", "--web-only"]).error ?? "",
    /cannot be combined/,
  );
  assert.match(parseDevArguments(["--exit"]).error ?? "", /requires --check/);
  assert.match(parseDevArguments(["--nope"]).error ?? "", /Unknown option/);
  // The runtime is a development argument like any other: named on the
  // command line, refused when it names a runtime nobody has.
  assert.deepEqual(
    parseDevArguments(["--runtime", "bun"]).args?.runtime,
    "bun",
  );
  assert.deepEqual(parseDevArguments(["--runtime=bun"]).args?.runtime, "bun");
  assert.deepEqual(
    parseDevArguments(["--runtime", "node"]).args?.runtime,
    "node",
  );
  assert.match(parseDevArguments(["--runtime"]).error ?? "", /needs a value/);
  assert.match(
    parseDevArguments(["--runtime", "deno"]).error ?? "",
    /Unknown runtime/,
  );

  // The raw option value is kept, because the chain needs to know whether
  // the runtime was *stated*: a stated option beats `NW_RUNTIME`, and the
  // environment decides only when the command line is silent.
  assert.equal(
    parseDevArguments(["--runtime", "bun"]).args?.runtimeOption,
    "bun",
  );
  assert.equal(parseDevArguments(["--runtime=bun"]).args?.runtimeOption, "bun");
  assert.equal(parseDevArguments([]).args?.runtimeOption, undefined);

  // The chain's runtime decision: the command line speaks first, the
  // environment decides when the command line is silent, and a typo in the
  // environment is refused rather than silently ignored.
  const silent = parseDevArguments([]).args!;
  const stated = parseDevArguments(["--runtime", "node"]).args!;
  assert.equal(
    devRuntimeRequest({ args: silent, environment: { NW_RUNTIME: "bun" } }),
    "bun",
  );
  assert.equal(
    devRuntimeRequest({ args: stated, environment: { NW_RUNTIME: "bun" } }),
    "node",
  );
  assert.equal(devRuntimeRequest({ args: silent, environment: {} }), "auto");
  // `auto` is not a runtime name: it does not silence the environment, and it
  // matches what the launcher does with `--nw-runtime auto`.
  assert.equal(
    devRuntimeRequest({
      args: parseDevArguments(["--runtime", "auto"]).args!,
      environment: { NW_RUNTIME: "bun" },
    }),
    "bun",
  );
  assert.equal(
    devRuntimeRequest({
      args: parseDevArguments(["--runtime", "auto"]).args!,
      environment: {},
    }),
    "auto",
  );
  assert.throws(
    () =>
      devRuntimeRequest({ args: silent, environment: { NW_RUNTIME: "deno" } }),
    /Unknown runtime/,
  );

  const parsed = parseCheckArguments([
    "--api-only",
    "--read-only",
    "--api-url",
    "http://127.0.0.1:4100",
    "--timeout",
    "5000",
  ]);
  assert.deepEqual(parsed.args, {
    apiOnly: true,
    readOnly: true,
    apiBaseUrl: "http://127.0.0.1:4100",
    timeoutMs: 5000,
  });
  assert.match(
    parseCheckArguments(["--api-url"]).error ?? "",
    /requires a value/,
  );
  assert.match(
    parseCheckArguments(["--timeout", "0"]).error ?? "",
    /positive integer/,
  );
  assert.match(
    parseCheckArguments(["--verbose"]).error ?? "",
    /Unknown option/,
  );
});

test("probe identities are valid and unique per run", () => {
  const first = buildProbeIdentity(
    new Date("2026-10-29T06:00:00.000Z"),
    () => 0.5,
  );
  const second = buildProbeIdentity(
    new Date("2026-10-29T06:00:00.000Z"),
    () => 0.25,
  );
  assert.match(first.email, /^local-check-\d{14}[a-z0-9]{6}@example\.test$/);
  assert.notEqual(first.email, second.email);
  assert.notEqual(first.slug, second.slug);
  assert.match(first.email, /^[a-z0-9.-]+@[a-z0-9.-]+\.[a-z]{2,}$/);
  // The API rejects registration passwords shorter than 12 characters.
  assert.equal(first.password.length >= 12, true);
  // Article slugs must satisfy ^[a-z0-9]+(?:-[a-z0-9]+)*$.
  assert.match(first.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test("API-side dev config reserves a worker listener and rejects process-private SQLite or invalid recovery budgets", () => {
  const base = {
    AUTH_JWT_SECRET: "fixture-local-secret-with-at-least-32-bytes",
  };
  const config = resolveLocalDevConfig(base);
  assert.deepEqual(config.worker, {
    host: "127.0.0.1",
    port: 4001,
    listenBaseUrl: "http://127.0.0.1:4001",
  });
  assert.equal(config.supervision.recoveryTimeoutMs, 15_000);
  assert.equal(
    resolveLocalDevConfig({
      ...base,
      OUTBOX_HEALTH_PORT: "4101",
      OUTBOX_HEALTH_HOST: "0.0.0.0",
    }).worker.port,
    4101,
  );
  assert.ok(
    resolveLocalDevConfig({ ...base, OUTBOX_HEALTH_PORT: "0" }).issues.some(
      (issue) => issue.code === "INVALID_WORKER_PORT",
    ),
  );
  assert.ok(
    resolveLocalDevConfig({ ...base, DATABASE_PATH: ":memory:" }).issues.some(
      (issue) => issue.code === "WORKER_REQUIRES_DURABLE_DB",
    ),
  );
  for (const value of [
    "999",
    "120001",
    "1.5",
    "1e4",
    "private-recovery-canary",
  ]) {
    const result = resolveLocalDevConfig({
      ...base,
      DEV_RECOVERY_TIMEOUT_MS: value,
    });
    assert.ok(
      result.issues.some(
        (issue) => issue.code === "INVALID_DEV_RECOVERY_TIMEOUT",
      ),
    );
    assert.doesNotMatch(
      JSON.stringify(result.issues),
      /private-recovery-canary/,
    );
  }
  assert.equal(
    resolveLocalDevConfig({ ...base, DEV_RECOVERY_TIMEOUT_MS: "90000" })
      .supervision.recoveryTimeoutMs,
    90_000,
  );
});
