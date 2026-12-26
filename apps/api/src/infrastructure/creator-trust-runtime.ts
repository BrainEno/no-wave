/**
 * Dedicated runtime initializer for the Creator Writing Trust, Revisions &
 * Originality Rights service.
 *
 * Mirrors `submissions-desk-runtime.ts` so the core runtime migration baseline
 * stays untouched while the HTTP server lazily acquires and cleanly closes the
 * Creator Trust SQLite/PostgreSQL store alongside core persistence.
 */

import { existsSync } from 'node:fs';
import { CreatorTrustService } from '../application/creator-trust-service.ts';
import {
  createPostgresCreatorTrustStore,
  createSqliteCreatorTrustStore,
} from '../persistence/creator-trust-store.ts';
import { closeSqliteDatabase } from '../persistence/sqlite-lifecycle.ts';
import { resolveDatabaseProvider, resolveSqliteDatabasePath } from './database-config.ts';
import { describeRuntimeIdentity } from './runtime-identity.ts';
import { sqlitePlatform } from './runtime-sqlite.ts';

export interface CreatorTrustRuntime {
  readonly service: CreatorTrustService;
  readonly close: () => Promise<void> | void;
}

const attachedServices = new WeakMap<NodeJS.ProcessEnv, CreatorTrustService>();

export function attachCreatorTrust(
  env: NodeJS.ProcessEnv,
  service: CreatorTrustService,
): void {
  attachedServices.set(env, service);
}

export function getAttachedCreatorTrust(
  env: NodeJS.ProcessEnv,
): CreatorTrustService | null {
  return attachedServices.get(env) ?? null;
}

export async function createCreatorTrustRuntime({
  env = process.env,
  provider,
}: {
  env?: NodeJS.ProcessEnv;
  provider?: string;
} = {}): Promise<CreatorTrustRuntime | null> {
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
      service: new CreatorTrustService({
        store: createSqliteCreatorTrustStore(db),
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
      service: new CreatorTrustService({
        store: createPostgresCreatorTrustStore(client),
      }),
      close: async () => {
        await client.end({ timeout: 5 });
      },
    });
  }

  return null;
}
