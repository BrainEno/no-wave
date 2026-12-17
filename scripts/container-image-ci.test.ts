import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  containerRunArgs,
  contractPlan,
  optionsFromEnvironment,
  type ContractStep,
} from "./container-image-smoke.ts";
import { readWorkspacePatches } from "./check-patches.ts";

/**
 * The contract that used to be two hand-written shell blocks in the workflow.
 *
 * The shell blocks are gone: `scripts/container-image-smoke.ts` is the one
 * contract, and the workflow runs it once per runtime. The invariants this
 * file used to read out of the workflow's shell text are therefore read out
 * of the contract's *plan* and its *Docker arguments* — the same facts, in a
 * form that can be checked without Docker and without a shell.
 */
const workflow = await readFile(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);
const scriptSource = await readFile(
  new URL("./container-image-smoke.ts", import.meta.url),
  "utf8",
);

const runtimes = ["node", "bun"] as const;

function planFor(runtime: (typeof runtimes)[number]): ContractStep[] {
  return contractPlan(runtime, optionsFor(runtime));
}

function startStep(
  runtime: (typeof runtimes)[number],
  name: string,
): Extract<ContractStep, { kind: "start" }> {
  const step = planFor(runtime).find(
    (candidate): candidate is Extract<ContractStep, { kind: "start" }> =>
      candidate.kind === "start" && candidate.name === name,
  );
  assert.ok(step, `the ${runtime} plan must start a ${name} container`);
  return step;
}

function migrateStep(
  runtime: (typeof runtimes)[number],
): Extract<ContractStep, { kind: "migrate" }> {
  const step = planFor(runtime).find(
    (candidate): candidate is Extract<ContractStep, { kind: "migrate" }> =>
      candidate.kind === "migrate",
  );
  assert.ok(step, `the ${runtime} plan must migrate the schema`);
  return step;
}

/**
 * The options a pass runs with, with the same fixture values CI provides.
 *
 * The secrets are CI-only fixtures. They are here so the assertions can see
 * that the contract *passes them through* to the containers.
 */
function optionsFor(runtime: (typeof runtimes)[number]) {
  return optionsFromEnvironment({
    CONTAINER_SMOKE_RUNTIME: runtime,
    BFF_CLIENT_ADDRESS_SECRET:
      "ci-fixture-only-bff-address-key-not-a-production-secret",
    AUTH_JWT_SECRET: "container-image-ci-secret-0123456789abcdef",
    AUTH_JWT_ISSUER: "http://127.0.0.1:4000",
    AUTH_JWT_AUDIENCE: "no-wave",
  });
}

/** The value of one `-e NAME=VALUE` argument. */
function envOf(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-e" && args[i + 1]?.startsWith(`${name}=`))
      return args[i + 1]!.slice(name.length + 1);
  }
  return undefined;
}

/** The value of one `--volume`/`-v` argument. */
function volumeOf(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if ((args[i] === "-v" || args[i] === "--volume") && args[i + 1])
      return args[i + 1];
  }
  return undefined;
}

/**
 * The schema is migrated before anything that reads it.
 *
 * The API refuses to start on a pending schema, and a migration inside the
 * starting server races with it: the server can exit while the migration is
 * still running and take the migration with it. So the migration is a
 * container of its own, before the API and the worker.
 */
test("the container contract migrates the shared database before starting the API", () => {
  for (const runtime of runtimes) {
    const options = optionsFor(runtime);
    const plan = contractPlan(runtime, options);
    const migrate = plan.find(
      (candidate): candidate is Extract<ContractStep, { kind: "migrate" }> =>
        candidate.kind === "migrate",
    );
    const api = plan.find(
      (candidate): candidate is Extract<ContractStep, { kind: "start" }> =>
        candidate.kind === "start" && candidate.name === "api",
    );
    const worker = plan.find(
      (candidate): candidate is Extract<ContractStep, { kind: "start" }> =>
        candidate.kind === "start" && candidate.name === "worker",
    );
    const web = plan.find(
      (candidate): candidate is Extract<ContractStep, { kind: "start" }> =>
        candidate.kind === "start" && candidate.name === "web",
    );
    assert.ok(migrate && api && worker && web);
    const order = (step: ContractStep) => plan.indexOf(step);
    assert.ok(
      order(migrate) < order(api) &&
        order(api) < order(worker) &&
        order(worker) < order(web),
      `the ${runtime} contract must migrate, then start the API, the worker and the Web`,
    );

    const migrateArgs = containerRunArgs(migrate, options);
    const apiArgs = containerRunArgs(api, options);
    const workerArgs = containerRunArgs(worker, options);

    // The migration runs in a container of its own and is removed with it.
    assert.ok(
      migrateArgs.includes("--rm"),
      "the one-off migration container must be removed",
    );
    assert.equal(
      migrateArgs[migrateArgs.length - 1],
      "apps/api/src/persistence/migrate.ts",
    );
    // Both database roles read the same file on the same volume.
    assert.equal(
      volumeOf(migrateArgs),
      `${options.volume}:/var/lib/no-wave`,
      "the migration must write to the shared volume",
    );
    assert.equal(
      volumeOf(apiArgs),
      `${options.volume}:/var/lib/no-wave`,
      "the API must read the same volume the migration wrote",
    );
    assert.equal(
      volumeOf(workerArgs),
      `${options.volume}:/var/lib/no-wave`,
      "the worker must read the same volume the migration wrote",
    );
    assert.equal(
      envOf(apiArgs, "DATABASE_PATH"),
      envOf(migrateArgs, "DATABASE_PATH"),
      "the API and the migration must use the same database file",
    );
    assert.equal(
      envOf(workerArgs, "DATABASE_PATH"),
      envOf(migrateArgs, "DATABASE_PATH"),
      "the worker and the migration must use the same database file",
    );
    assert.equal(envOf(migrateArgs, "DATABASE_PROVIDER"), "sqlite");
    assert.equal(envOf(apiArgs, "DATABASE_PROVIDER"), "sqlite");
  }
});

/**
 * The API's readiness needs its own secrets.
 *
 * The API answers `/ready` only when it can verify the request's origin, so
 * the contract has to give it the three values it needs.
 */
test("the container contract gives the API the secrets its readiness needs", () => {
  for (const runtime of runtimes) {
    const options = optionsFor(runtime);
    const apiArgs = containerRunArgs(startStep(runtime, "api"), options);
    for (const field of [
      "AUTH_JWT_SECRET",
      "AUTH_JWT_ISSUER",
      "AUTH_JWT_AUDIENCE",
    ])
      assert.ok(
        envOf(apiArgs, field),
        `${field} must be set for API readiness under ${runtime}`,
      );
    assert.ok(
      envOf(apiArgs, "BFF_CLIENT_ADDRESS_SECRET"),
      "the API needs the client-address secret to serve the Web tier",
    );
  }
});

/**
 * The disposable volume is created explicitly and removed afterwards.
 *
 * A volume that is created implicitly by `docker run` is not removable by
 * name, and a leftover volume makes the next pass fail for the wrong reason.
 */
test("the container contract creates its disposable volume explicitly and removes it", () => {
  assert.match(
    scriptSource,
    /docker\(\["volume", "create", options\.volume\]\)/,
  );
  assert.match(scriptSource, /docker\(\["volume", "rm", options\.volume\]\)/);
  assert.match(
    scriptSource,
    /docker\(\["network", "create", options\.network\]\)/,
  );
  assert.match(scriptSource, /docker\(\["network", "rm", options\.network\]\)/);
});

/**
 * The worker is a real container from the API image, not a one-shot fake.
 *
 * It shares the migrated database with the API, and it is the role that
 * delivers the notification the HTTP contract asks for.
 */
test("the required image smoke runs a separate worker from the API image against the migrated database", () => {
  for (const runtime of runtimes) {
    const options = optionsFor(runtime);
    const worker = startStep(runtime, "worker");
    assert.equal(worker.role, "notification-worker");
    assert.equal(
      worker.image,
      options.apiImage,
      "the worker comes from the API image",
    );
    const args = containerRunArgs(worker, options);
    assert.equal(envOf(args, "SERVICE_ROLE"), "notification-worker");
    assert.equal(envOf(args, "OUTBOX_HEALTH_HOST"), "0.0.0.0");
    assert.ok(args.includes(options.apiImage), "the worker runs the API image");
  }
});

/**
 * The image's own metadata is checked, and the container is not root.
 */
test("the container contract checks the image's own user and health check", () => {
  for (const runtime of runtimes) {
    const inspections = planFor(runtime).filter(
      (step) => step.kind === "inspect-image",
    );
    assert.deepEqual(
      inspections.map((step) =>
        step.kind === "inspect-image" ? step.expect : "",
      ),
      ["nonroot-user", "healthcheck-present", "healthcheck-present"],
      `the ${runtime} contract must check the nonroot user and both health checks`,
    );
  }
  assert.match(scriptSource, /\["run", "--rm", step\.image, "id", "-u"\]/);
  assert.match(scriptSource, /\["exec", name, "id", "-u"\]/);
  assert.match(scriptSource, /\.State\.Health\.Status/);
});

/**
 * The workflow runs the one contract, once per runtime.
 *
 * This is the guard against the regression that started this work: two
 * hand-written shell blocks where the Bun block met less than the Node one.
 * The workflow must now contain exactly two invocations of the same script,
 * one per runtime, and no Docker command of its own that starts a container.
 */
test("the workflow meets the same contract under both runtimes, and starts no container of its own", () => {
  const invocations = [
    ...workflow.matchAll(/run: node scripts\/container-image-smoke\.ts/g),
  ];
  assert.equal(
    invocations.length,
    2,
    "the contract must run exactly twice: once per runtime",
  );
  const runtimes = workflow.match(/CONTAINER_SMOKE_RUNTIME: (\w+)/g) ?? [];
  assert.deepEqual(
    runtimes.map((line) => line.split(": ")[1]),
    ["node", "bun"],
    "the two passes must be the Node pass and the Bun pass",
  );
  // The workflow must not start a container itself any more: a container the
  // workflow starts is a container the contract does not know about.
  assert.doesNotMatch(
    workflow,
    /docker run/,
    "the workflow must not start containers; the contract owns that",
  );
  // Both passes need the same fixture secrets, or the API's readiness differs
  // between the two runs and the comparison is not a comparison.
  const start = workflow.indexOf(
    "      - name: Meet the whole contract under Node",
  );
  const end = workflow.indexOf(
    "      - name: Diagnose failed containers",
    start,
  );
  assert.ok(start >= 0 && end > start, "the two contract steps must exist");
  const contract = workflow.slice(start, end);
  for (const secret of [
    "AUTH_JWT_SECRET",
    "AUTH_JWT_ISSUER",
    "AUTH_JWT_AUDIENCE",
    "BFF_CLIENT_ADDRESS_SECRET",
  ])
    assert.equal(
      [...contract.matchAll(new RegExp(`${secret}:`, "g"))].length,
      2,
      `${secret} must be set for both passes`,
    );
  // The shared HTTP contract runs on both passes, twice each.
  assert.match(contract, /SMOKE_NOTIFICATIONS: "true"/);
  assert.match(contract, /SMOKE_EXPECT_FIXTURES: "false"/);
});

/**
 * Every `docker build -f <file>` in the workflow names a file that exists.
 *
 * The repository ships no platform manifest (ADR 0029), so the Dockerfiles are
 * the only build definition there is: a `-f` path that no longer exists is a
 * deployment path nobody can take, and CI would report it as a red build with a
 * message about a missing file rather than about a missing image.
 */
test("the container CI job builds Dockerfiles that exist", async () => {
  const root = new URL("..", import.meta.url).pathname;
  const buildFiles = [...workflow.matchAll(/docker build -f (\S+)/g)].map(
    (match) => match[1]!,
  );
  assert.deepEqual(
    buildFiles.map((file) => file.replace(/\/$/, "")),
    ["apps/api/Dockerfile", "apps/web-rr/Dockerfile"],
    "the workflow must build the API and Web images, by their real paths",
  );
  const missing = buildFiles.filter((file) => !existsSync(join(root, file)));
  assert.deepEqual(missing, [], "a Dockerfile named in CI must exist");
});

test("API image and CI require an unprivileged user and working readiness probe", async () => {
  const dockerfile = await readFile(
    new URL("../apps/api/Dockerfile", import.meta.url),
    "utf8",
  );
  assert.match(dockerfile, /^ENV PORT=4000$/m);
  assert.match(
    dockerfile,
    /^ENV DATABASE_PATH=\/var\/lib\/no-wave\/no-wave\.sqlite$/m,
  );
  assert.match(dockerfile, /chown node:node \/var\/lib\/no-wave/);
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^HEALTHCHECK\b/m);
  assert.match(dockerfile, /apps\/api\/healthcheck\.mjs/);
  // The probe itself is a file both runtimes execute, so its rules are
  // checked here rather than read out of the Dockerfile.
  const probe = await readFile(
    new URL("../apps/api/healthcheck.mjs", import.meta.url),
    "utf8",
  );
  assert.match(probe, /127\.0\.0\.1:/);
  assert.match(probe, /\/ready/);
  assert.match(probe, /AbortSignal\.timeout/);
});

test("the Web runtime image declares a bounded dependency-free healthcheck", async () => {
  const dockerfile = await readFile(
    new URL("../apps/web-rr/Dockerfile", import.meta.url),
    "utf8",
  );
  assert.match(dockerfile, /^HEALTHCHECK\b/m);
  // The probe is a file now, so the rules it keeps live in that file and
  // are checked there (scripts/web-container-health.test.ts).
  assert.match(dockerfile, /healthcheck\.mjs/);
  assert.match(dockerfile, /exec "\$\{RUNTIME:-node\}" healthcheck\.mjs/);
});

test("the Web image fetches over TLS with a CA bundle the slim base lacks", async () => {
  const dockerfile = await readFile(
    new URL("../apps/web-rr/Dockerfile", import.meta.url),
    "utf8",
  );
  // The slim Debian base ships no CA bundle, and curl does not depend on
  // ca-certificates there: without it the download of the Bun release fails
  // with "error setting certificate file" before it reaches the network.
  // The failure is silent in the source and only shows up as a build error.
  assert.match(dockerfile, /apt-get install[^\n]*ca-certificates/);
});

test("frozen image installs include the genuine workspace glob engine and all pinned patches", async () => {
  const api = await readFile("apps/api/Dockerfile", "utf8");
  const web = await readFile("apps/web-rr/Dockerfile", "utf8");
  const webStages = web.split(/^FROM \S+ AS (?:build|runtime)\s*$/m).slice(1);
  assert.equal(
    webStages.length,
    2,
    "both Web build and runtime stages must be checked",
  );
  for (const stage of [api, ...webStages]) {
    const install = stage.indexOf("RUN pnpm install --frozen-lockfile");
    assert.ok(install > 0, "the stage must still use frozen installs");
    const beforeInstall = stage.slice(0, install);
    assert.match(
      beforeInstall,
      /COPY packages\/glob-match\/package\.json \.\/packages\/glob-match\//,
    );
    assert.match(beforeInstall, /COPY patches \.\/patches/);
  }
  assert.match(
    webStages[0]!.split("RUN pnpm --filter @no-wave/web-rr build")[0]!,
    /COPY packages\/glob-match \.\/packages\/glob-match/,
  );
  assert.match(
    webStages[1]!.split(/^CMD /m)[0]!,
    /COPY packages\/glob-match\/src \.\/packages\/glob-match\/src/,
  );
  // The patches the images copy, read from the workspace file rather than
  // written out here: a hard-coded list goes stale on the first dependency
  // bump, and a stale list would keep asserting about a patch the image no
  // longer carries.
  const patches = readWorkspacePatches();
  assert.ok(
    patches.length > 0,
    "the workspace declares the patches the images copy",
  );
  for (const { package: specifier, patch } of patches) {
    // The workspace names each patch by the package it belongs to, so a
    // renamed patch cannot quietly stop being applied.
    assert.ok(
      patch.endsWith(`/${specifier}.patch`),
      `the patch for ${specifier} is named ${patch}`,
    );
    assert.ok(
      existsSync(patch),
      `${specifier} names a patch that is not in the tree`,
    );
  }
});

/**
 * The API image can serve under either runtime, and CI proves the Bun half.
 *
 * The image carries both runtimes and the deployment chooses one, so the
 * image has to be able to *say* which runtime it is running under and the
 * contract has to check that the answer is the one that was requested.
 */
test("the API image can serve under either runtime, and the contract proves the Bun half", async () => {
  const dockerfile = await readFile(
    new URL("../apps/api/Dockerfile", import.meta.url),
    "utf8",
  );
  assert.match(dockerfile, /^ENV RUNTIME=node$/m);
  assert.match(dockerfile, /bun-linux-x64-musl\.zip/);
  assert.match(dockerfile, /bun-linux-aarch64-musl\.zip/);
  // The download is pinned by the checksum of the official release artifact.
  assert.match(dockerfile, /sha256sum -c -/);
  assert.match(
    dockerfile,
    /9b6bdba1fa0914b6adfe48e4438212e2c106d9199b77ba642a9b8a3968a49a59/,
  );
  assert.match(
    dockerfile,
    /d655765d3a0c0fdf707e27c7aa1a4f2c84f1bbc1f759db7e6e3d3c5be414396c/,
  );
  // The migration runs under the runtime under test, so the Bun pass
  // migrates with Bun rather than inheriting a Node-built schema.
  const bunMigrate = containerRunArgs(migrateStep("bun"), optionsFor("bun"));
  assert.ok(
    bunMigrate.includes("bun"),
    "the Bun pass must migrate the schema under Bun",
  );
  assert.match(scriptSource, /"runtime":"\$\{step\.runtime\}"/);
});

/**
 * The Web image can serve under either runtime, and the contract proves the
 * Bun half.
 */
test("the Web image can serve under either runtime, and the contract proves the Bun half", async () => {
  const dockerfile = await readFile(
    new URL("../apps/web-rr/Dockerfile", import.meta.url),
    "utf8",
  );
  assert.match(dockerfile, /^ENV RUNTIME=node$/m);
  // The glibc build, because this base image is glibc.
  assert.match(dockerfile, /bun-linux-x64\.zip/);
  assert.match(dockerfile, /bun-linux-aarch64\.zip/);
  assert.match(dockerfile, /sha256sum -c -/);
  assert.match(
    dockerfile,
    /94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb/,
  );
  assert.match(
    dockerfile,
    /18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84/,
  );
  // The entry point serves the chosen runtime, and refuses an unknown one.
  assert.match(dockerfile, /RUNTIME must be node or bun/);
  assert.match(dockerfile, /exec .*server\.ts/);
  // The Web container is started under the runtime under test too.
  for (const runtime of runtimes) {
    const args = containerRunArgs(
      startStep(runtime, "web"),
      optionsFor(runtime),
    );
    assert.equal(envOf(args, "RUNTIME"), runtime);
  }
});
