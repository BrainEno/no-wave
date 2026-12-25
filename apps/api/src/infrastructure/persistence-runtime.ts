import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import {
  assertPersistenceAdapter,
  type PersistenceAdapterContract,
  type PersistenceAdapterMethods,
} from "../application/persistence-ports.ts";
import { resolveDatabaseProvider, resolvePostgresMigrationUrl, resolveSqliteDatabasePath } from "./database-config.ts";
import { describeRuntimeIdentity, type ApiRuntime } from "./runtime-identity.ts";
import {
  inspectSqliteRuntime,
  sqlitePlatform,
  type SqliteRuntimeCapabilities,
} from "./runtime-sqlite.ts";
import { closeSqliteDatabase } from "../persistence/sqlite-lifecycle.ts";
import { NewsletterStudioService } from "../application/newsletter-studio-service.ts";
import { createPostgresNewsletterStore, createSqliteNewsletterStore } from "../persistence/newsletter-store.ts";
import { createPostgresNewsletterStudioStore, createSqliteNewsletterStudioStore } from "../persistence/newsletter-studio-store.ts";

const builtInProviders = Object.freeze({
  sqlite: async ({ env }: { env: NodeJS.ProcessEnv }) => {
    // The driver's surface is measured before the database is opened, and a
    // runtime/platform combination that is known to be broken is refused
    // here rather than at shutdown. See ADR 0061.
    const identity = describeRuntimeIdentity();
    const runtime = identity.runtime;
    const platform = sqlitePlatform();
    const capabilities = inspectSqliteRuntime({ runtime, platform });
    if (!capabilities.usable) {
      throw new Error(
        capabilities.refusal ?? "This runtime's SQLite driver cannot be used here.",
      );
    }
    const filename = resolveSqliteDatabasePath({ env });
    if (filename !== ":memory:") await mkdir(dirname(filename), { recursive: true });
    const { createSqliteClient, getSqliteMigrationStatus, runSqliteMigrations } = await import("../persistence/sqlite.ts");
    const { createSqliteStore } = await import("../persistence/sqlite-store.ts");
    const db = createSqliteClient({ filename });
    try {
      if (env.DATABASE_AUTO_MIGRATE === "true") await runSqliteMigrations(db);
      const status = await getSqliteMigrationStatus(db);
      if (status.pending.length > 0) {
        throw new Error(
          `SQLite schema is not current. Run "pnpm --filter @no-wave/api migrate" before starting the API. Pending: ${status.pending.join(", ")}.`,
        );
      }
      return {
        adapter: createSqliteStore(db),
        newsletterStudio: new NewsletterStudioService({
          store: createSqliteNewsletterStore(db),
          studioStore: createSqliteNewsletterStudioStore(db),
          env,
        }),
        close: () => closeSqliteDatabase({ database: db, runtime, platform }),
        sqliteCapabilities: capabilities,
      };
    } catch (error) {
      // The original failure is the one that matters; a failure to close
      // the half-open database must not replace it.
      try {
        closeSqliteDatabase({ database: db, runtime, platform });
      } catch {
        // The startup error below already says what went wrong.
      }
      throw error;
    }
  },
  postgres: async ({ env }: { env: NodeJS.ProcessEnv }) => {
    if (typeof env.DATABASE_URL !== "string" || env.DATABASE_URL.length === 0) {
      throw new Error("DATABASE_URL is required when DATABASE_PROVIDER=postgres.");
    }
    const { createPostgresClient, createPostgresStore } = await import("../persistence/postgres.ts");
    const { getPostgresMigrationStatus, runMigrations } = await import("../persistence/migrate.ts");
    const client = await createPostgresClient({ connectionString: env.DATABASE_URL });
    try {
      if (env.DATABASE_AUTO_MIGRATE === "true") {
        // Migrations may need the unpooled/direct URL (`DATABASE_URL_UNPOOLED`)
        // while the API itself reads through the pooled one; they reach the same
        // database, so the status check below sees what this applied.
        const migrationUrl = resolvePostgresMigrationUrl({ env });
        const migrationClient = migrationUrl === env.DATABASE_URL
          ? client
          : await createPostgresClient({ connectionString: migrationUrl });
        try {
          await runMigrations(migrationClient);
        } finally {
          if (migrationClient !== client) await migrationClient.end({ timeout: 5 });
        }
      }
      const status = await getPostgresMigrationStatus(client);
      if (status.pending.length > 0) {
        throw new Error(
          `PostgreSQL schema is not current. Run "pnpm db:migrate" before starting the API. Pending: ${status.pending.join(", ")}.`,
        );
      }
      return {
        adapter: createPostgresStore(client),
        newsletterStudio: new NewsletterStudioService({
          store: createPostgresNewsletterStore(client),
          studioStore: createPostgresNewsletterStudioStore(client),
          env,
        }),
        close: () => client.end({ timeout: 5 }),
      };
    } catch (error) {
      await client.end({ timeout: 5 });
      throw error;
    }
  },
});

/**
 * Describe the runtime/provider trade-off once during API startup.
 *
 * Node.js 24.15.0 moved node:sqlite to Stability 1.2 (Release Candidate).
 * It remains a pre-stable API; earlier Node 24 releases still mark it
 * experimental. Keep the supported Node major pinned until the adapter has
 * been re-evaluated against a stable API contract.
 */
export function describePersistenceRuntime({
  provider,
  nodeVersion = process.version,
  runtime = describeRuntimeIdentity().runtime,
}: {
  provider: string;
  nodeVersion?: string;
  runtime?: ApiRuntime;
}) {
  if (provider !== "sqlite") {
    return Object.freeze({
      event: "api.runtime_compatibility",
      level: "info",
      provider,
      runtime,
      nodeVersion,
      deploymentProfile: provider === "postgres" ? "production-recommended" : "provider-specific",
      message: provider === "postgres"
        ? "PostgreSQL is the recommended provider for production/server deployments; SQLite remains intended for local or single-host use."
        : "Review the configured persistence provider's operational and compatibility requirements before production use.",
    });
  }

  // Bun implements `node:sqlite` in its own Node compatibility layer, so the
  // stability of *Node's* Release Candidate API says nothing about this
  // process. Reporting a Node version and an "experimental" warning here would
  // describe a runtime that is not the one serving the request.
  if (runtime === "bun") {
    return Object.freeze({
      event: "api.runtime_compatibility",
      level: "info",
      provider,
      runtime,
      sqliteApiStability: "runtime-provided",
      deploymentProfile: "local-single-host",
      message:
        "node:sqlite is provided by this runtime's own Node compatibility layer, so the Node.js Release Candidate status of that API does not apply to this process. Prefer PostgreSQL for production/server deployments.",
    });
  }

  const version = /^v?(\d+)\.(\d+)\.(\d+)/.exec(nodeVersion);
  const releaseCandidate = version !== null
    && Number(version[1]) === 24
    && Number(version[2]) >= 15;
  const sqliteApiStability = releaseCandidate ? "release-candidate" : "experimental";
  return Object.freeze({
    event: "api.runtime_compatibility",
    level: "warn",
    provider,
    nodeVersion,
    sqliteApiStability,
    deploymentProfile: "local-single-host",
    minimumRecommendedNodeVersion: "24.15.0",
    message: releaseCandidate
      ? "node:sqlite is a Release Candidate (Stability 1.2), not a stable API. Use SQLite for local/single-host deployments and prefer PostgreSQL for production/server deployments."
      : "node:sqlite is still experimental on this Node.js version. Node.js 24.15.0 or newer is recommended for the Release Candidate API; prefer PostgreSQL for production/server deployments.",
  });
}

/**
 * A registered provider factory.
 *
 * It answers `unknown` on purpose. A factory can be supplied by the deployment,
 * so its return value is untrusted input; typing it as the runtime shape would
 * move a runtime check into a compile-time assumption and make "a broken factory
 * throws a useful TypeError" untestable.
 */
export type PersistenceRuntimeFactory = (args: { env: NodeJS.ProcessEnv }) => Promise<unknown> | unknown;

/** The adapter-plus-teardown a provider factory must answer. */
type PersistenceRuntime = {
  adapter: PersistenceAdapterMethods;
  close: (...args: never[]) => unknown;
  /** Present for SQLite: what this runtime's driver offers, measured. */
  sqliteCapabilities?: SqliteRuntimeCapabilities;
  newsletterStudio?: NewsletterStudioService;
};

/**
 * The checked methods, named as the domain contract.
 *
 * `assertPersistenceAdapter` verifies at runtime that every method in the port
 * table exists; TypeScript cannot turn that loop into a structural proof, so the
 * last step is an assertion — the same class of boundary as `JSON.parse`, and the
 * only one on this path.
 */
function checkedAdapter(adapter: PersistenceAdapterMethods): PersistenceAdapterContract {
  assertPersistenceAdapter(adapter);
  return adapter as PersistenceAdapterContract;
}

function isPersistenceRuntime(value: unknown): value is PersistenceRuntime {
  if (!value || typeof value !== "object") return false;
  const candidate = value as {
    adapter?: unknown;
    close?: unknown;
    sqliteCapabilities?: unknown;
  };
  if (typeof candidate.adapter !== "object" || candidate.adapter === null) return false;
  if (typeof candidate.close !== "function") return false;
  // The capabilities are optional, but when they are there they have to be
  // the shape the reporter reads. An untrusted factory that returns
  // something else is refused here instead of at the log line.
  if (candidate.sqliteCapabilities === undefined) return true;
  return typeof candidate.sqliteCapabilities === "object"
    && candidate.sqliteCapabilities !== null;
}

/**
 * SQLite is the fresh-install default. Existing deployments that set only
 * DATABASE_URL keep using PostgreSQL; provider switches are always explicit.
 * MongoDB remains unavailable until its adapter passes the shared contracts.
 */
export async function createPersistenceRuntime({
  provider,
  env = process.env,
  providers = builtInProviders,
}: {
  provider?: string;
  env?: NodeJS.ProcessEnv;
  providers?: Record<string, PersistenceRuntimeFactory>;
} = {}) {
  const selectedProvider = resolveDatabaseProvider({ provider, env });
  const factory = providers[selectedProvider];
  if (typeof factory !== "function") {
    const available = Object.keys(providers).sort();
    throw new Error(
      `DATABASE_PROVIDER "${selectedProvider}" has no registered adapter. Available providers: ${available.join(", ") || "(none)"}.`,
    );
  }
  const runtime = await factory({ env });
  if (!isPersistenceRuntime(runtime)) {
    throw new TypeError(`The "${selectedProvider}" persistence factory must return { adapter, close }.`);
  }
  // The factory is untrusted input (a provider may be registered by a deployment,
  // and the tests register deliberately broken ones to assert this failure), so
  // the shape is checked at runtime and the full contract is asserted here. The
  // explicit type argument is what keeps `adapter` typed as the domain contract
  // instead of the loose "some methods" shape the guard can prove.
  const adapter = checkedAdapter(runtime.adapter);
  return Object.freeze({
    provider: selectedProvider,
    adapter,
    close: runtime.close,
    sqliteCapabilities: runtime.sqliteCapabilities,
    newsletterStudio: runtime.newsletterStudio,
  });
}
