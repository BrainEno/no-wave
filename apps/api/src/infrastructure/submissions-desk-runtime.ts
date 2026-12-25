/**
 * Dedicated runtime initializer for the Editorial Submissions & Double-Blind Review Desk.
 *
 * Mirrors `newsletter-studio-runtime.ts` so the core runtime migration baseline
 * stays untouched while the HTTP server lazily acquires and cleanly closes the
 * Submissions SQLite/PostgreSQL store alongside core persistence.
 */

import { existsSync } from 'node:fs';
import { SubmissionsRuntimeService } from '../application/submissions-runtime-service.ts';
import {
  createPostgresSubmissionsStore,
  createSqliteSubmissionsStore,
} from '../persistence/submissions-store.ts';
import { closeSqliteDatabase } from '../persistence/sqlite-lifecycle.ts';
import { resolveDatabaseProvider, resolveSqliteDatabasePath } from './database-config.ts';
import { describeRuntimeIdentity } from './runtime-identity.ts';
import { sqlitePlatform } from './runtime-sqlite.ts';

export interface SubmissionsDeskRuntime {
  readonly service: SubmissionsRuntimeService;
  readonly close: () => Promise<void> | void;
}

const attachedServices = new WeakMap<NodeJS.ProcessEnv, SubmissionsRuntimeService>();

export function attachSubmissionsDesk(
  env: NodeJS.ProcessEnv,
  service: SubmissionsRuntimeService,
): void {
  attachedServices.set(env, service);
}

export function getAttachedSubmissionsDesk(
  env: NodeJS.ProcessEnv,
): SubmissionsRuntimeService | null {
  return attachedServices.get(env) ?? null;
}

export async function createSubmissionsDeskRuntime({
  env = process.env,
  provider,
}: {
  env?: NodeJS.ProcessEnv;
  provider?: string;
} = {}): Promise<SubmissionsDeskRuntime | null> {
  const resolvedProvider = provider ?? resolveDatabaseProvider({ env });

  if (resolvedProvider === 'sqlite') {
    const filename = resolveSqliteDatabasePath({ env });
    if (filename === ':memory:' || !existsSync(filename)) {
      return null;
    }
    const { createSqliteClient } = await import('../persistence/sqlite.ts');
    const db = createSqliteClient({ filename });
    const runtime = describeRuntimeIdentity().runtime;
    const platform = sqlitePlatform();
    return Object.freeze({
      service: new SubmissionsRuntimeService({
        store: createSqliteSubmissionsStore(db),
      }),
      close: () => closeSqliteDatabase({ database: db, runtime, platform }),
    });
  }

  if (resolvedProvider === 'postgres') {
    const connectionString = env.DATABASE_URL;
    if (typeof connectionString !== 'string' || connectionString.length === 0) {
      return null;
    }
    const { createPostgresClient } = await import('../persistence/postgres.ts');
    const client = await createPostgresClient({ connectionString });
    return Object.freeze({
      service: new SubmissionsRuntimeService({
        store: createPostgresSubmissionsStore(client),
      }),
      close: async () => {
        await client.end({ timeout: 5 });
      },
    });
  }

  return null;
}
