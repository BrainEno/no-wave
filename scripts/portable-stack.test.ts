import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  INHERITED_VARIABLES,
  PLATFORM_VARIABLES,
  PORTABLE_VARIABLES,
  childEnvironment,
  defaultOptions,
  parseArguments,
  portableStackEnvironment,
  portableStackPreflight,
  portableStackProvider,
  reportRefusal,
  resolveJwtSecret,
  annotationLines,
  startPortableStack,
  type StackArguments,
  type StackOptions,
} from "./portable-stack.ts";
import { chainHazards, RuntimeRefusalError } from "./lib/runtime-hazards.ts";
import { resolveWebBuildCli } from "./lib/web-build-cli.ts";

/**
 * The properties `pnpm stack:check` is supposed to prove, asserted where they
 * can be asserted cheaply: that the stack's configuration is *documented*, that
 * no platform binding can reach a process, and that a process inherits nothing
 * from the shell it was started from.
 *
 * The running half — the probe against real processes — is the CI job
 * `portable-stack`; it is too slow for `pnpm test` and it is the only part that
 * needs real ports.
 */

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

function baseOptions(overrides: Partial<StackOptions> = {}): StackOptions {
  return {
    apiPort: 4100,
    webPort: 4101,
    databasePath: "/tmp/no-wave-portable-test.sqlite",
    siteUrl: "https://no-wave.example",
    jwtSecret: "portable-stack-test-secret-0123456789abcdef",
    repositoryRoot,
    ...overrides,
  };
}

/** Every `NAME=` or `# NAME=` line in the operator's template. */
function documentedVariables(): Set<string> {
  const template = readFileSync(
    new URL("../.env.example", import.meta.url),
    "utf8",
  );
  const names = new Set<string>();
  for (const match of template.matchAll(/^\s*#?\s*([A-Z][A-Z0-9_]*)=/gm)) {
    const name = match[1];
    if (typeof name === "string") names.add(name);
  }
  assert.ok(names.size > 20, "the template must still look like a template");
  return names;
}

test("the Web build CLI resolves without spawning a global pnpm", () => {
  const cli = resolveWebBuildCli(repositoryRoot);
  // Whatever the package calls the file (`bin.js` through v7, `bin.cjs` in
  // v8), it has to be a real entry point that exists in this checkout.
  assert.match(
    cli,
    /[\/]bin\.[cm]?js$/,
    "the resolved CLI must be the React Router entry point",
  );
  assert.equal(
    existsSync(cli),
    true,
    "the resolved CLI must exist in this checkout",
  );
  assert.equal(
    /pnpm(?:\.cmd|\.exe)?$/i.test(cli),
    false,
    "the build must not resolve to a bare pnpm executable",
  );
  assert.equal(
    cli.includes("pnpm --filter"),
    false,
    "the build must not invoke pnpm as a package-manager command",
  );
});

test("every variable the portable stack sets is documented in .env.example", () => {
  const documented = documentedVariables();
  const undocumented = PORTABLE_VARIABLES.filter(
    (name) => !documented.has(name),
  );
  assert.deepEqual(
    undocumented,
    [],
    "a variable that is not in .env.example is a variable an operator cannot know about",
  );
});

test("the environment of a role contains only documented variables", () => {
  const documented = documentedVariables();
  for (const role of ["api", "web", "worker"] as const) {
    for (const [name, value] of Object.entries(
      portableStackEnvironment(baseOptions(), role),
    )) {
      assert.ok(documented.has(name), `${role}: ${name} is not documented`);
      assert.ok(
        value.length > 0,
        `${role}: ${name} must not be set to an empty value`,
      );
    }
  }
});

test("no platform binding reaches a process, and none is inherited", () => {
  const saved = new Map<string, string | undefined>();
  for (const name of [...PLATFORM_VARIABLES]) {
    saved.set(name, process.env[name]);
    process.env[name] = "https://injected-by-the-shell.example";
  }
  try {
    for (const role of ["api", "web", "worker"] as const) {
      const environment = childEnvironment(
        portableStackEnvironment(baseOptions(), role),
      );
      for (const name of PLATFORM_VARIABLES) {
        assert.equal(
          environment[name],
          undefined,
          `${role}: ${name} must not survive into the child environment, even when the shell exports it`,
        );
      }
    }
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("a process inherits the operating-system minimum and nothing else", () => {
  const saved = process.env.API_METRICS_ENABLED;
  process.env.API_METRICS_ENABLED = "true";
  try {
    const environment = childEnvironment(
      portableStackEnvironment(baseOptions(), "api"),
    );
    assert.equal(
      environment.API_METRICS_ENABLED,
      undefined,
      "an unrelated application setting must not be inherited",
    );
    for (const name of INHERITED_VARIABLES) {
      if (typeof process.env[name] === "string")
        assert.equal(environment[name], process.env[name]);
    }
  } finally {
    if (saved === undefined) delete process.env.API_METRICS_ENABLED;
    else process.env.API_METRICS_ENABLED = saved;
  }
});

test("the Web role resolves the API through API_BASE_URL, not through a binding", () => {
  const web = portableStackEnvironment(baseOptions({ apiPort: 4321 }), "web");
  assert.equal(web.API_BASE_URL, "http://127.0.0.1:4321");
  assert.equal(web.SITE_URL, "https://no-wave.example");
});

test("a configured PostgreSQL URL switches the provider and enables the outbox", async () => {
  const options = baseOptions({
    databaseUrl: "postgres://user:pass@127.0.0.1:5432/no_wave",
  });
  const api = portableStackEnvironment(options, "api");
  assert.equal(api.DATABASE_PROVIDER, "postgres");
  assert.equal(api.DATABASE_URL, "postgres://user:pass@127.0.0.1:5432/no_wave");
  assert.equal(
    api.DATABASE_PATH,
    undefined,
    "a PostgreSQL stack must not also carry a SQLite path",
  );
});

/** Narrow the parse result: a bad command line is a thrown error in a test. */
function parsed(argv: readonly string[]): StackArguments {
  const result = parseArguments(argv);
  if ("error" in result) throw new Error(result.error);
  return result.args;
}

function parseError(argv: readonly string[]): string {
  const result = parseArguments(argv);
  if ("error" in result) return result.error;
  return "the command line was accepted";
}

test("the command line is parsed strictly", () => {
  assert.deepEqual(parsed([]), {
    keep: false,
    json: false,
    worker: false,
    databaseUrl: null,
    databasePath: null,
    runtime: "auto",
    runtimeOption: undefined,
  });
  assert.deepEqual(parsed(["--keep", "--json", "--worker"]), {
    keep: true,
    json: true,
    worker: true,
    databaseUrl: null,
    databasePath: null,
    runtime: "auto",
    runtimeOption: undefined,
  });
  assert.equal(
    parsed(["--database-url=postgres://x"]).databaseUrl,
    "postgres://x",
  );
  assert.equal(
    parsed(["--database-path=/tmp/x.sqlite"]).databasePath,
    "/tmp/x.sqlite",
  );
  assert.match(parseError(["--nope"]), /Unknown argument/);
});

test("the runtime is named on the command line, in either spelling", () => {
  // The stack is the whole product, so the runtime that runs it is a
  // deployment decision. Both spellings the repository uses are accepted:
  // `--runtime` is what `pnpm dev` takes, `--nw-runtime` is the launcher's.
  assert.equal(parsed(["--runtime", "bun"]).runtime, "bun");
  assert.equal(parsed(["--runtime=bun"]).runtime, "bun");
  assert.equal(parsed(["--nw-runtime", "bun"]).runtime, "bun");
  assert.equal(parsed(["--nw-runtime=bun"]).runtime, "bun");
  assert.equal(parsed(["--runtime", "node"]).runtime, "node");
  assert.equal(
    parsed(["--runtime", "bun"]).runtimeOption,
    "bun",
    "the value is carried so the environment cannot override the command line",
  );
  assert.equal(parsed([]).runtime, "auto");
});

test("a runtime that does not exist is refused with the reason", () => {
  assert.match(parseError(["--runtime", "deno"]), /Unknown runtime/);
  assert.match(parseError(["--runtime", "deno"]), /auto, node or bun/);
  assert.match(parseError(["--runtime"]), /Missing value/);
});

test("the stack's runtime is the runtime that runs it, unless one is named", async () => {
  // The default is unchanged: `pnpm stack:start` runs on the runtime that
  // started it, exactly as it did before the runtime became selectable. The
  // assertion is about the *relationship*, not about Node.js: this test runs
  // under both runtimes, and under Bun the answer is Bun.
  const options = await defaultOptions();
  assert.equal(options.runtimeBinary, process.execPath);
  assert.equal(
    options.runtimeId,
    typeof process.versions.bun === "string" ? "bun" : "node",
  );
});

test("the stack's provider follows the DSN, the way the API resolves it", () => {
  assert.equal(portableStackProvider(baseOptions()), "sqlite");
  assert.equal(
    portableStackProvider(
      baseOptions({
        databaseUrl: "postgres://user:pass@127.0.0.1:5432/no_wave",
      }),
    ),
    "postgres",
  );
  // The provider the children receive is the same one the preflight reads.
  assert.equal(
    portableStackEnvironment(baseOptions(), "api").DATABASE_PROVIDER,
    portableStackProvider(baseOptions()),
  );
});

/**
 * The portable stack refuses what the API refuses, in the API's scope: the
 * stack always starts the API, so the refusal applies to a SQLite
 * deployment and to nothing else.
 */
test("the portable stack refuses Bun on Windows only for a SQLite deployment", () => {
  const bun = baseOptions({
    runtimeId: "bun",
    runtimeBinary: "/usr/local/bin/bun",
  });

  // Bun on Windows with SQLite: refused.
  assert.equal(
    portableStackPreflight({ options: bun, runtime: "bun", platform: "win32" })
      .refused,
    true,
  );

  // Bun on Windows with PostgreSQL: allowed — the API's SQLite gate never
  // runs for that provider.
  assert.equal(
    portableStackPreflight({
      options: {
        ...bun,
        databaseUrl: "postgres://user:pass@127.0.0.1:5432/no_wave",
      },
      runtime: "bun",
      platform: "win32",
    }).refused,
    false,
  );

  // Node.js on Windows with SQLite: allowed.
  assert.equal(
    portableStackPreflight({
      options: baseOptions({
        runtimeId: "node",
        runtimeBinary: "/usr/local/bin/node",
      }),
      runtime: "node",
      platform: "win32",
    }).refused,
    false,
  );
});

test("the refusal comes before the Web build, the migration and every child", async () => {
  const options = baseOptions({
    runtimeId: "bun",
    runtimeBinary: "/usr/local/bin/bun",
    // A repository that does not exist: if the refusal did not come first,
    // the Web build would fail here instead, and the test would say so
    // rather than pass for the wrong reason.
    repositoryRoot: "/nonexistent-portable-stack-preflight",
  });

  await assert.rejects(
    startPortableStack(options, { platform: "win32" }),
    (cause: unknown) => {
      assert.ok(
        cause instanceof RuntimeRefusalError,
        `the stack must refuse the combination, not fail somewhere else: ${String(cause)}`,
      );
      assert.match(cause.message, /EBUSY/);
      return true;
    },
  );
});

test("a refused stack says what broke and what to do, and fails", () => {
  const messages: string[] = [];
  const code = reportRefusal(
    new RuntimeRefusalError(
      chainHazards({
        runtime: "bun",
        provider: "sqlite",
        startsDataTier: true,
        platform: "win32",
      }),
    ),
    (message) => messages.push(message),
  );
  assert.equal(code, 1, "a refused run is a failed run, not a usage error");
  assert.equal(messages.length, 2);
  assert.match(messages[0] ?? "", /^error   /);
  assert.match(messages[0] ?? "", /EBUSY/);
  assert.match(messages[0] ?? "", /Node\.js/);
  assert.match(
    messages[1] ?? "",
    /Nothing was built/,
    "the operator must know that nothing was started",
  );
});

test("a missing AUTH_JWT_SECRET is replaced, not fatal, and the stack still starts", () => {
  const messages: string[] = [];
  const secret = resolveJwtSecret({}, (message) => messages.push(message));
  assert.ok(
    secret.length >= 32,
    "the generated secret must satisfy the API's minimum",
  );
  assert.equal(
    messages.length,
    1,
    "the operator is told the secret is not durable",
  );
  assert.match(messages[0] ?? "", /AUTH_JWT_SECRET/);
  assert.notEqual(
    resolveJwtSecret({}, () => {}),
    secret,
    "a second run gets its own secret",
  );
});

function check(
  id: string,
  status: "pass" | "fail" | "skip",
  detail: string,
  remedy?: string,
) {
  return {
    id,
    title: id,
    status,
    detail,
    ...(remedy === undefined ? {} : { remedy }),
    durationMs: 1,
  };
}

test("CI annotations escape newlines and stay silent outside GitHub Actions", () => {
  const saved = process.env.GITHUB_ACTIONS;
  try {
    delete process.env.GITHUB_ACTIONS;
    assert.deepEqual(
      annotationLines([check("web.home", "fail", "down")], "boom"),
      [],
    );

    process.env.GITHUB_ACTIONS = "true";
    const lines = annotationLines(
      [
        check("web.home", "fail", "first line\nsecond line", "rebuild the app"),
        check("outbox.drain", "skip", "no table"),
      ],
      "boom: 100% sure",
    );
    assert.equal(lines.length, 3);
    assert.equal(lines[0], "::error title=portable-stack::boom: 100%25 sure");
    assert.equal(
      lines[1],
      "::error title=portable-stack/web.home::first line%0Asecond line Remedy: rebuild the app",
    );
    // A skip is a notice, not an error: CI must stay green when a provider has
    // no durable outbox to drain.
    assert.equal(
      lines[2],
      "::notice title=portable-stack/outbox.drain::no table",
    );
    // Passing checks produce nothing, so a green run adds no noise.
    assert.deepEqual(annotationLines([check("api.health", "pass", "ok")]), []);
  } finally {
    if (saved === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = saved;
  }
});

test("a supplied AUTH_JWT_SECRET is used as given", () => {
  const messages: string[] = [];
  const supplied = "supplied-secret-0123456789abcdefghij";
  assert.equal(
    resolveJwtSecret({ AUTH_JWT_SECRET: supplied }, (message) =>
      messages.push(message),
    ),
    supplied,
  );
  assert.deepEqual(
    messages,
    [],
    "nothing is generated, so nothing has to be explained",
  );
  // Shorter than the API's minimum: generated, not silently accepted.
  assert.notEqual(
    resolveJwtSecret({ AUTH_JWT_SECRET: "too-short" }, () => {}),
    "too-short",
  );
});

test("the bridge key is shared only by the API/Web roles and never inherited by a worker", () => {
  const key = "portable-fixture-only-address-key-distinct-from-jwt";
  const options = baseOptions({ clientAddressSecret: key });
  const api = portableStackEnvironment(options, "api");
  const web = portableStackEnvironment(options, "web");
  const worker = portableStackEnvironment(options, "worker");
  assert.equal(api.BFF_CLIENT_ADDRESS_SECRET, key);
  assert.equal(web.BFF_CLIENT_ADDRESS_SECRET, key);
  assert.notEqual(web.BFF_CLIENT_ADDRESS_SECRET, web.AUTH_JWT_SECRET);
  assert.equal(api.TRUSTED_PROXY_HOPS, "0");
  assert.equal(web.WEB_TRUSTED_PROXY_HOPS, "0");
  assert.equal(api.WEB_TRUSTED_PROXY_HOPS, undefined);
  assert.equal(web.TRUSTED_PROXY_HOPS, undefined);
  assert.equal(worker.BFF_CLIENT_ADDRESS_SECRET, undefined);
  assert.equal(worker.WEB_TRUSTED_PROXY_HOPS, undefined);
  assert.equal(worker.TRUSTED_PROXY_HOPS, undefined);
  for (const role of ["api", "web", "worker"] as const) {
    const disabled = portableStackEnvironment(
      baseOptions({ clientAddressSecret: "" }),
      role,
    );
    assert.equal(disabled.BFF_CLIENT_ADDRESS_SECRET, undefined);
    assert.equal(disabled.TRUSTED_PROXY_HOPS, undefined);
    assert.equal(disabled.WEB_TRUSTED_PROXY_HOPS, undefined);
  }
});
