import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPersistenceRuntime, describePersistenceRuntime } from "./persistence-runtime.ts";
import { runConfiguredMigrations } from "../persistence/migrate.ts";
import { persistencePortMethods } from "../application/persistence-ports.ts";
import { resolveDatabaseProvider, resolvePostgresMigrationUrl, resolveSqliteDatabasePath } from "./database-config.ts";

function completeFakeAdapter() {
  const adapter = {};
  for (const methods of Object.values(persistencePortMethods)) {
    for (const method of methods) adapter[method] = async () => true;
  }
  return adapter;
}

test("provider registry selects the configured adapter explicitly", async () => {
  let observed = null;
  const adapter = completeFakeAdapter();
  const runtime = await createPersistenceRuntime({
    provider: "sqlite",
    env: { DATABASE_URL: "file:test.db" },
    providers: {
      sqlite: async ({ env }) => {
        observed = env.DATABASE_URL;
        return { adapter, close: async () => {} };
      },
    },
  });
  assert.equal(runtime.provider, "sqlite");
  assert.equal(runtime.adapter, adapter);
  assert.equal(observed, "file:test.db");
});

test("fresh configuration defaults to SQLite and legacy DATABASE_URL continues to select Postgres", () => {
  assert.equal(resolveDatabaseProvider({ env: {} }), "sqlite");
  assert.equal(resolveDatabaseProvider({ env: { DATABASE_URL: "postgresql://localhost/no-wave" } }), "postgres");
  assert.equal(resolveDatabaseProvider({ env: { DATABASE_PROVIDER: "mongodb" } }), "mongodb");
  assert.throws(() => resolveDatabaseProvider({ env: { DATABASE_PROVIDER: " sqlite " } }), /non-empty provider name/i);
  assert.equal(resolveSqliteDatabasePath({ env: { DATABASE_PATH: ":memory:" } }), ":memory:");
  assert.match(resolveSqliteDatabasePath({ env: {} }), /data[\\/]no-wave\.sqlite$/);
});

test("PostgreSQL migrations prefer Neon's direct URL and fall back to the application URL", () => {
  assert.equal(
    resolvePostgresMigrationUrl({
      env: {
        DATABASE_URL: "postgres://pooled.example/no-wave",
        DATABASE_URL_UNPOOLED: "postgres://direct.example/no-wave",
      },
    }),
    "postgres://direct.example/no-wave",
  );
  assert.equal(
    resolvePostgresMigrationUrl({ env: { DATABASE_URL: "postgres://pooled.example/no-wave" } }),
    "postgres://pooled.example/no-wave",
  );
  assert.throws(() => resolvePostgresMigrationUrl({ env: {} }), /DATABASE_URL_UNPOOLED or DATABASE_URL is required/i);
});

test("the built-in SQLite provider migrates explicitly, validates full port shape and closes cleanly", async () => {
  const runtime = await createPersistenceRuntime({
    env: { DATABASE_PATH: ":memory:", DATABASE_AUTO_MIGRATE: "true" },
  });
  try {
    assert.equal(runtime.provider, "sqlite");
    assert.equal(await runtime.adapter.health(), true);
    for (const methods of Object.values(persistencePortMethods)) {
      for (const method of methods) assert.equal(typeof runtime.adapter[method], "function", `missing ${method}`);
    }
  } finally {
    runtime.close();
  }
});

test("SQLite runtime refuses an uninitialized database and explains the migration command", async () => {
  await assert.rejects(
    createPersistenceRuntime({ env: { DATABASE_PATH: ":memory:" } }),
    /SQLite schema is not current.*pnpm --filter @no-wave\/api migrate/i,
  );
});

test("a file-backed SQLite runtime starts only after an explicit migration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nw-ci-sqlite-"));
  const env = { DATABASE_PROVIDER: "sqlite", DATABASE_PATH: join(directory, "api.sqlite") };
  try {
    await assert.rejects(createPersistenceRuntime({ env }), /SQLite schema is not current/);
    const migrated = await runConfiguredMigrations({ env });
    assert.equal(migrated.provider, "sqlite");
    assert.ok(migrated.applied.length > 0);
    const runtime = await createPersistenceRuntime({ env });
    try {
      assert.equal(await runtime.adapter.health(), true);
    } finally {
      await runtime.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("unimplemented providers fail closed and never fall back to PostgreSQL", async () => {
  await assert.rejects(
    createPersistenceRuntime({
      provider: "mongodb",
      env: {},
      providers: { postgres: async () => ({ adapter: completeFakeAdapter(), close: async () => {} }) },
    }),
    /DATABASE_PROVIDER "mongodb" has no registered adapter/,
  );
});

test("provider runtime rejects adapters that do not implement the full persistence contract", async () => {
  await assert.rejects(
    createPersistenceRuntime({
      provider: "incomplete",
      providers: { incomplete: async () => ({ adapter: { health: async () => true }, close: async () => {} }) },
    }),
    /Persistence adapter is missing required operations: content\.listPublishedArticles/,
  );
});

test("provider factory results must include a close function", async () => {
  await assert.rejects(
    createPersistenceRuntime({
      provider: "broken",
      providers: { broken: async () => ({ adapter: {} }) },
    }),
    /must return \{ adapter, close \}/,
  );
});

test("SQLite startup notice identifies experimental Node 24 minors and the release-candidate floor", () => {
  // The runtime is stated, because the stability levels below describe
  // **Node's** Release Candidate API: under Bun the same call reports the
  // runtime's own compatibility layer instead.
  const oldNode24 = describePersistenceRuntime({
    provider: "sqlite",
    nodeVersion: "v24.11.0",
    runtime: "node",
  });
  assert.equal(oldNode24.event, "api.runtime_compatibility");
  assert.equal(oldNode24.level, "warn");
  assert.equal(oldNode24.sqliteApiStability, "experimental");
  assert.equal(oldNode24.deploymentProfile, "local-single-host");
  assert.match(oldNode24.message, /experimental/i);
  assert.match(oldNode24.message, /24\.15\.0/);

  const releaseCandidate = describePersistenceRuntime({
    provider: "sqlite",
    nodeVersion: "v24.15.0",
    runtime: "node",
  });
  assert.equal(releaseCandidate.sqliteApiStability, "release-candidate");
  assert.match(releaseCandidate.message, /not a stable API/i);
  assert.equal(
    describePersistenceRuntime({
      provider: "sqlite",
      nodeVersion: "v24.22.1",
      runtime: "node",
    }).sqliteApiStability,
    "release-candidate",
  );
});

test("a process under Bun does not claim a Node.js stability level", () => {
  // Bun implements `node:sqlite` in its own compatibility layer, so Node's
  // Release Candidate status describes a runtime that is not serving.
  const notice = describePersistenceRuntime({
    provider: "sqlite",
    runtime: "bun",
    nodeVersion: "v26.3.0",
  });
  assert.equal(notice.level, "info");
  assert.equal(notice.sqliteApiStability, "runtime-provided");
  assert.equal("nodeVersion" in notice, false);
  assert.match(notice.message, /compatibility layer/);
  assert.doesNotMatch(notice.message, /experimental/i);
});

test("PostgreSQL startup notice recommends the production deployment profile without SQLite warnings", () => {
  const notice = describePersistenceRuntime({ provider: "postgres", nodeVersion: "v24.15.0" });
  assert.equal(notice.level, "info");
  assert.equal(notice.deploymentProfile, "production-recommended");
  assert.equal("sqliteApiStability" in notice, false);
  assert.match(notice.message, /recommended provider for production/i);
});
