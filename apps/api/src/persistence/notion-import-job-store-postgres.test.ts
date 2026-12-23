import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_NOTION_RETRY_POLICY } from "../domain/notion-import-queue.ts";
import { SqliteNotionImportJobStore } from "./notion-import-job-store.ts";
import { runNotionJobStoreContractSuite } from "./notion-import-job-store-contract.ts";
import {
  POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL,
  PostgresNotionImportJobStore,
  type PgQueryClient,
  type PgQueryResult,
  type PgTransactionRunner,
} from "./notion-import-job-store-postgres.ts";

const PAGE_A = "11111111-2222-3333-4444-555555555555";

test("SQLite durable Notion import store passes the shared provider-neutral contract suite", () => {
  const { casesPassed } = runNotionJobStoreContractSuite((opts) => {
    return new SqliteNotionImportJobStore(":memory:", {
      ...DEFAULT_NOTION_RETRY_POLICY,
      maxAttempts: opts?.maxAttempts ?? DEFAULT_NOTION_RETRY_POLICY.maxAttempts,
      maxActiveJobsPerOwner:
        opts?.maxActiveJobsPerOwner ?? DEFAULT_NOTION_RETRY_POLICY.maxActiveJobsPerOwner,
      baseDelayMs: opts?.baseDelayMs ?? DEFAULT_NOTION_RETRY_POLICY.baseDelayMs,
    });
  });
  assert.equal(casesPassed, 4);
});

test("POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL defines required tables, FKs, and indexes", () => {
  assert.ok(POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL.includes("CREATE TABLE IF NOT EXISTS notion_import_jobs"));
  assert.ok(POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL.includes("CREATE TABLE IF NOT EXISTS notion_import_job_items"));
  assert.ok(POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL.includes("ON DELETE CASCADE"));
  assert.ok(POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL.includes("UNIQUE(owner_id, idempotency_key)"));
  assert.ok(POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL.includes("idx_pg_notion_jobs_runnable"));
});

test("PostgresNotionImportJobStore emits FOR UPDATE SKIP LOCKED, crash-loop dead-letter sweep, and GREATEST releaseLease SQL", async () => {
  const recorded: Array<{ sql: string; params?: readonly unknown[] }> = [];

  const mockRow = {
    id: "pg-job-1",
    owner_id: "owner-pg",
    idempotency_key: "pg-k1",
    state: "queued",
    version: 0,
    completed: 0,
    failed: 0,
    total: 1,
    attempts: 0,
    max_attempts: 3,
    lease_token: null,
    lease_expires_at: null,
    next_run_at: "1760000000000",
    last_error_code: null,
    created_at: "1760000000000",
    updated_at: "1760000000000",
    finished_at: null,
  };

  const client: PgQueryClient = {
    async query<Row = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<PgQueryResult<Row>> {
      recorded.push({ sql, params });
      if (sql.includes("FOR UPDATE SKIP LOCKED")) {
        return { rows: [mockRow as unknown as Row], rowCount: 1 };
      }
      if (sql.includes("SET state = 'running'")) {
        return {
          rows: [
            {
              ...mockRow,
              state: "running",
              version: 1,
              attempts: 1,
              lease_token: params?.[0],
              lease_expires_at: params?.[1],
            } as unknown as Row,
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("FROM notion_import_job_items")) {
        return {
          rows: [
            {
              job_id: "pg-job-1",
              seq: 0,
              page_id: PAGE_A,
              title_hint: "PG Page",
              state: "pending",
              article_id: null,
              failure_code: null,
              attempts: 0,
              updated_at: "1760000000000",
            } as unknown as Row,
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("GREATEST(0, attempts - 1)")) {
        return {
          rows: [
            {
              ...mockRow,
              state: "queued",
              version: 2,
              attempts: 0,
              lease_token: null,
              lease_expires_at: null,
            } as unknown as Row,
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const runner: PgTransactionRunner = {
    async withTransaction<T>(fn: (c: PgQueryClient) => Promise<T>): Promise<T> {
      return fn(client);
    },
  };

  const store = new PostgresNotionImportJobStore(runner);
  await store.ensureSchema();

  const claimed = await store.claimNextRunnable(1_760_000_000_000, 10_000, "pg-tok-1");
  assert.ok(claimed);
  assert.equal(claimed.job.state, "running");
  assert.equal(claimed.job.attempts, 1);
  assert.equal(claimed.items.length, 1);

  assert.ok(
    recorded.some(
      (q) => q.sql.includes("SET state = 'dead_letter'") && q.sql.includes("attempts >= max_attempts"),
    ),
    "claimNextRunnable must sweep expired crash-looped leases before claiming",
  );
  assert.ok(
    recorded.some((q) => q.sql.includes("FOR UPDATE SKIP LOCKED")),
    "claimNextRunnable must use FOR UPDATE SKIP LOCKED for multi-worker PostgreSQL safety",
  );

  const released = await store.releaseLease(
    claimed.job.id,
    "pg-tok-1",
    claimed.job.version,
    1_760_000_001_000,
  );
  assert.ok(released);
  assert.equal(released.state, "queued");
  assert.equal(released.attempts, 0);
  assert.ok(recorded.some((q) => q.sql.includes("GREATEST(0, attempts - 1)")));
});
