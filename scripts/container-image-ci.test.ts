import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

/**
 * The actual image/HTTP contract runs in CI with Docker. This guard checks the
 * ordering and shared database that contract needs before the runtime starts:
 * a fresh API exits on a pending schema, taking concurrent `docker exec`
 * processes with it. A detached container's id does not mean it is ready.
 */
test("container CI migrates the shared SQLite volume before starting the API", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );
  const start = workflow.indexOf(
    "      - name: Run both images and probe them over HTTP",
  );
  const end = workflow.indexOf("      - name: Stop the containers", start);
  assert.ok(
    start >= 0 && end > start,
    "the required image smoke and cleanup steps must exist",
  );
  const step = workflow.slice(start, end).replace(/\\\r?\n\s*/g, " ");
  const commands = step
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("docker run "));
  const migration = commands.findIndex(
    (line) =>
      line.includes("no-wave-api:ci") &&
      line.includes("apps/api/src/persistence/migrate.ts"),
  );
  const api = commands.findIndex(
    (line) => /--name\s+api\b/.test(line) && line.includes("no-wave-api:ci"),
  );
  const web = commands.findIndex(
    (line) => /--name\s+web\b/.test(line) && line.includes("no-wave-web-rr:ci"),
  );
  assert.ok(
    migration >= 0,
    "migrate in a separate API-image container, not via exec in the starting server",
  );
  assert.ok(
    api > migration && web > api,
    "migrate, then start the API, then start the Web image",
  );

  const migrateCommand = commands[migration]!;
  const apiCommand = commands[api]!;
  assert.match(
    step,
    /^\s*set -eu\s*$/m,
    "a failed migration must stop the smoke step",
  );
  assert.doesNotMatch(
    migrateCommand,
    /\|\|/,
    "migration errors must not be suppressed",
  );
  assert.match(
    migrateCommand,
    /(?:^|\s)--rm(?:\s|$)/,
    "the one-off migration container must be removed",
  );
  assert.match(migrateCommand, /-e\s+DATABASE_PROVIDER=sqlite\b/);
  assert.match(apiCommand, /-e\s+DATABASE_PROVIDER=sqlite\b/);
  for (const field of [
    "AUTH_JWT_SECRET",
    "AUTH_JWT_ISSUER",
    "AUTH_JWT_AUDIENCE",
  ]) {
    assert.match(
      apiCommand,
      new RegExp(`-e\\s+${field}=[^\\s]+`),
      `${field} must be set for API readiness`,
    );
  }
  const mount = (command: string) =>
    command.match(/(?:^|\s)(?:-v|--volume)\s+(\S+)/)?.[1];
  const dbPath = (command: string) =>
    command.match(/(?:^|\s)-e\s+DATABASE_PATH=(\S+)/)?.[1];
  const migrationMount = mount(migrateCommand);
  const database = dbPath(migrateCommand);
  assert.ok(
    migrationMount && database,
    "the migration must use a mounted SQLite file",
  );
  assert.equal(
    mount(apiCommand),
    migrationMount,
    "both containers must use the same mounted volume",
  );
  assert.equal(
    dbPath(apiCommand),
    database,
    "both containers must use the same database file",
  );
  const [volume, target] = migrationMount.split(":");
  assert.ok(
    volume && target && database.startsWith(`${target}/`),
    "the database must live on the shared volume",
  );
  assert.ok(
    step.includes(`docker volume create ${volume}`),
    "the disposable volume must be created explicitly",
  );
  assert.ok(
    workflow.slice(end).includes(`docker volume rm ${volume}`),
    "the disposable volume must be cleaned up",
  );

  assert.ok(
    (step.match(/pnpm test:container-smoke/g) ?? []).length >= 2,
    "both cold-start and restart HTTP probes remain required",
  );
  assert.match(step, /docker stop web/);
  assert.match(step, /docker start web/);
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
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );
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
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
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
  assert.match(
    workflow,
    /docker image inspect --format '\{\{\.Config.User\}\}' no-wave-api:ci/,
  );
  assert.match(workflow, /docker run --rm no-wave-api:ci id -u/);
  assert.match(workflow, /docker exec api id -u/);
  assert.match(workflow, /\.State.Health.Status/);
  assert.match(workflow, /\[ "\$health" != healthy \]/);
  assert.match(workflow, /-p 4000:4000 no-wave-api:ci/);
  assert.match(workflow, /API_BASE_URL=http:\/\/api:4000/);
});

test("the required image smoke runs a separate worker from the API image against the migrated shared database", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );
  const normalized = workflow.replace(/\\\r?\n\s*/g, " ");
  const worker = normalized
    .split("\n")
    .find((line) => /docker run .*--name\s+worker\b/.test(line));
  assert.ok(
    worker,
    "an actual worker container, not a one-shot fake drain, is required",
  );
  assert.match(worker, /SERVICE_ROLE=notification-worker/);
  assert.match(worker, /no-wave-api:ci\s*$/);
  assert.match(worker, /-v nw-ci-db:\/var\/lib\/no-wave/);
  assert.match(worker, /DATABASE_PATH=\/var\/lib\/no-wave\/api\.sqlite/);
  assert.match(worker, /OUTBOX_HEALTH_HOST=0\.0\.0\.0/);
  assert.match(workflow, /SMOKE_NOTIFICATIONS:\s*"true"/);
  assert.match(workflow, /SMOKE_WORKER_URL:\s*http:\/\/127\.0\.0\.1:4001/);
  assert.match(workflow, /docker stop worker/);
  assert.match(workflow, /docker start worker/);
  assert.match(workflow, /docker rm -f api worker web/);
});

test("the API image can serve under either runtime, and CI proves the Bun half", async () => {
  const dockerfile = await readFile(
    new URL("../apps/api/Dockerfile", import.meta.url),
    "utf8",
  );
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );
  // The image carries both runtimes and the deployment chooses one.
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
  // The same image is started under Bun in CI, and the run is checked rather
  // than assumed: the API has to say it runs under Bun, has to answer
  // /ready, and the image's own health check has to pass.
  assert.match(workflow, /--name api-bun/);
  assert.match(workflow, /-e RUNTIME=bun/);
  assert.match(workflow, /no-wave-api:ci/);
  assert.match(workflow, /"runtime":"bun"/);
  assert.match(workflow, /127\.0\.0\.1:4002\/ready/);
  assert.match(workflow, /\{\{\.State\.Health\.Status\}\}'? api-bun/);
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

test("the Web image can serve under either runtime, and CI proves the Bun half", async () => {
  const dockerfile = await readFile(
    new URL("../apps/web-rr/Dockerfile", import.meta.url),
    "utf8",
  );
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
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
  // CI starts the same Web image under Bun and probes it from outside.
  assert.match(workflow, /--name web-bun/);
  assert.match(workflow, /-e RUNTIME=bun/);
  assert.match(workflow, /no-wave-web-rr:ci/);
  assert.match(workflow, /127\.0\.0\.1:3102\/healthz/);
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
  for (const patch of ["vite@8.3.6", "prettier@3.10.0", "playwright@1.65.0"])
    assert.ok(existsSync(`patches/${patch}.patch`));
});
