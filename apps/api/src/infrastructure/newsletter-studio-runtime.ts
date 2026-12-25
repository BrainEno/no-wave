/**
 * Dedicated runtime initializer for the Newsletter Studio & Double Opt-In Outbox service.
 *
 * Kept separate from `persistence-runtime.ts` so the core runtime migration
 * baseline stays untouched while the HTTP server still acquires and cleanly
 * closes the Newsletter SQLite/PostgreSQL stores alongside core persistence.
 */

import { NewsletterStudioService } from "../application/newsletter-studio-service.ts";
import {
  createPostgresNewsletterStore,
  createSqliteNewsletterStore,
} from "../persistence/newsletter-store.ts";
import {
  createPostgresNewsletterStudioStore,
  createSqliteNewsletterStudioStore,
} from "../persistence/newsletter-studio-store.ts";
import { closeSqliteDatabase } from "../persistence/sqlite-lifecycle.ts";
import {
  resolveDatabaseProvider,
  resolveSqliteDatabasePath,
} from "./database-config.ts";
import { describeRuntimeIdentity } from "./runtime-identity.ts";
import { sqlitePlatform } from "./runtime-sqlite.ts";

export interface NewsletterStudioRuntime {
  readonly service: NewsletterStudioService;
  readonly close: () => Promise<void> | void;
}

export async function createNewsletterStudioRuntime({
  env = process.env,
  provider,
}: {
  env?: NodeJS.ProcessEnv;
  provider?: string;
} = {}): Promise<NewsletterStudioRuntime | null> {
  const resolvedProvider = provider ?? resolveDatabaseProvider({ env });

  if (resolvedProvider === "sqlite") {
    const filename = resolveSqliteDatabasePath({ env });
    if (filename === ":memory:") {
      // An independent `:memory:` connection would not share tables with the
      // primary runtime connection; tests using `:memory:` inject the service directly.
      return null;
    }
    const { createSqliteClient } = await import("../persistence/sqlite.ts");
    const db = createSqliteClient({ filename });
    const runtime = describeRuntimeIdentity().runtime;
    const platform = sqlitePlatform();
    return Object.freeze({
      service: new NewsletterStudioService({
        store: createSqliteNewsletterStore(db),
        studioStore: createSqliteNewsletterStudioStore(db),
        env,
      }),
      close: () => closeSqliteDatabase({ database: db, runtime, platform }),
    });
  }

  if (resolvedProvider === "postgres") {
    const connectionString = env.DATABASE_URL;
    if (typeof connectionString !== "string" || connectionString.length === 0) {
      return null;
    }
    const { createPostgresClient } = await import("../persistence/postgres.ts");
    const client = await createPostgresClient({ connectionString });
    return Object.freeze({
      service: new NewsletterStudioService({
        store: createPostgresNewsletterStore(client),
        studioStore: createPostgresNewsletterStudioStore(client),
        env,
      }),
      close: async () => {
        await client.end({ timeout: 5 });
      },
    });
  }

  return null;
}
