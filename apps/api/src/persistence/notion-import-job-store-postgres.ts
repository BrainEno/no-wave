/**
 * PostgreSQL durable Notion import job store & SQL schema/query builder (#331).
 *
 * Mirrors `SqliteNotionImportJobStore` with PostgreSQL-native concurrency
 * primitives (`FOR UPDATE SKIP LOCKED`, parameterized `$1..$N` placeholders,
 * optimistic `version` + `lease_token` fencing, crash-loop dead-letter sweep,
 * and graceful `releaseLease`).
 */

import { randomUUID } from "node:crypto";

import {
  DEFAULT_NOTION_RETRY_POLICY,
  computeRetryBackoffMs,
  sanitizeNotionImportItemRef,
  toOwnerVisibleJob,
  type DurableNotionImportItem,
  type DurableNotionImportJob,
  type DurableNotionJobState,
  type NotionImportFailureCode,
  type NotionImportItemState,
  type NotionImportRetryPolicy,
} from "../domain/notion-import-queue.ts";
import type {
  ClaimedNotionJob,
  EnqueueNotionJobInput,
  EnqueueNotionJobResult,
} from "./notion-import-job-store.ts";

export interface PgQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number;
}

export interface PgQueryClient {
  query<Row = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PgQueryResult<Row>>;
}

export interface PgTransactionRunner {
  withTransaction<T>(fn: (client: PgQueryClient) => Promise<T>): Promise<T>;
}

export const POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS notion_import_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  lease_token TEXT,
  lease_expires_at BIGINT,
  next_run_at BIGINT NOT NULL,
  last_error_code TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  finished_at BIGINT,
  UNIQUE(owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_pg_notion_jobs_runnable
  ON notion_import_jobs(state, next_run_at, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_pg_notion_jobs_owner
  ON notion_import_jobs(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notion_import_job_items (
  job_id TEXT NOT NULL REFERENCES notion_import_jobs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  page_id TEXT NOT NULL,
  title_hint TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  article_id TEXT,
  failure_code TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (job_id, seq)
);
`.trim();

type PgJobRow = {
  id: string;
  owner_id: string;
  idempotency_key: string;
  state: DurableNotionJobState;
  version: number;
  completed: number;
  failed: number;
  total: number;
  attempts: number;
  max_attempts: number;
  lease_token: string | null;
  lease_expires_at: string | number | null;
  next_run_at: string | number;
  last_error_code: NotionImportFailureCode | null;
  created_at: string | number;
  updated_at: string | number;
  finished_at: string | number | null;
};

type PgItemRow = {
  job_id: string;
  seq: number;
  page_id: string;
  title_hint: string;
  state: NotionImportItemState;
  article_id: string | null;
  failure_code: NotionImportFailureCode | null;
  attempts: number;
  updated_at: string | number;
};

function toNum(value: string | number): number {
  return typeof value === "number" ? value : Number(value);
}

function toNullableNum(value: string | number | null): number | null {
  return value === null ? null : toNum(value);
}

function mapPgJob(row: PgJobRow): DurableNotionImportJob {
  return {
    id: row.id,
    ownerId: row.owner_id,
    idempotencyKey: row.idempotency_key,
    state: row.state,
    version: row.version,
    completed: row.completed,
    failed: row.failed,
    total: row.total,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    leaseToken: row.lease_token,
    leaseExpiresAt: toNullableNum(row.lease_expires_at),
    nextRunAt: toNum(row.next_run_at),
    lastErrorCode: row.last_error_code,
    createdAt: toNum(row.created_at),
    updatedAt: toNum(row.updated_at),
    finishedAt: toNullableNum(row.finished_at),
  };
}

function mapPgItem(row: PgItemRow): DurableNotionImportItem {
  return {
    jobId: row.job_id,
    seq: row.seq,
    pageId: row.page_id,
    titleHint: row.title_hint,
    state: row.state,
    articleId: row.article_id,
    failureCode: row.failure_code,
    attempts: row.attempts,
    updatedAt: toNum(row.updated_at),
  };
}

export class PostgresNotionImportJobStore {
  private readonly runner: PgTransactionRunner;
  private readonly policy: NotionImportRetryPolicy;

  constructor(
    runner: PgTransactionRunner,
    policy: NotionImportRetryPolicy = DEFAULT_NOTION_RETRY_POLICY,
  ) {
    this.runner = runner;
    this.policy = policy;
  }

  async ensureSchema(): Promise<void> {
    await this.runner.withTransaction(async (client) => {
      await client.query(POSTGRES_NOTION_IMPORT_QUEUE_SCHEMA_SQL);
    });
  }

  async enqueue(input: EnqueueNotionJobInput): Promise<EnqueueNotionJobResult> {
    const ownerId = input.ownerId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    if (!ownerId || !idempotencyKey) {
      throw new Error("ownerId and idempotencyKey are required");
    }
    if (input.items.length === 0 || input.items.length > this.policy.maxItemsPerJob) {
      throw new Error(
        `Notion import job must contain 1..${this.policy.maxItemsPerJob} items`,
      );
    }
    const sanitized = input.items.map((item) => sanitizeNotionImportItemRef(item));
    const maxAttempts = input.maxAttempts ?? this.policy.maxAttempts;

    return this.runner.withTransaction(async (client) => {
      const existing = await client.query<PgJobRow>(
        "SELECT * FROM notion_import_jobs WHERE owner_id = $1 AND idempotency_key = $2",
        [ownerId, idempotencyKey],
      );
      if (existing.rows[0]) {
        return { kind: "existing", job: mapPgJob(existing.rows[0]) };
      }

      const active = await client.query<{ count: string | number }>(
        "SELECT COUNT(*) AS count FROM notion_import_jobs WHERE owner_id = $1 AND state IN ('queued', 'running')",
        [ownerId],
      );
      const activeCount = toNum(active.rows[0]?.count ?? 0);
      if (activeCount >= this.policy.maxActiveJobsPerOwner) {
        return {
          kind: "quota_exceeded",
          activeCount,
          limit: this.policy.maxActiveJobsPerOwner,
        };
      }

      const jobId = randomUUID();
      const inserted = await client.query<PgJobRow>(
        `INSERT INTO notion_import_jobs (
          id, owner_id, idempotency_key, state, version, completed, failed, total,
          attempts, max_attempts, lease_token, lease_expires_at, next_run_at,
          last_error_code, created_at, updated_at, finished_at
        ) VALUES ($1, $2, $3, 'queued', 0, 0, 0, $4, 0, $5, NULL, NULL, $6, NULL, $7, $8, NULL)
        RETURNING *`,
        [
          jobId,
          ownerId,
          idempotencyKey,
          sanitized.length,
          maxAttempts,
          input.nowMs,
          input.nowMs,
          input.nowMs,
        ],
      );

      for (let seq = 0; seq < sanitized.length; seq += 1) {
        const item = sanitized[seq]!;
        await client.query(
          `INSERT INTO notion_import_job_items (
            job_id, seq, page_id, title_hint, state, article_id, failure_code, attempts, updated_at
          ) VALUES ($1, $2, $3, $4, 'pending', NULL, NULL, 0, $5)`,
          [jobId, seq, item.pageId, item.titleHint, input.nowMs],
        );
      }

      return { kind: "created", job: mapPgJob(inserted.rows[0]!) };
    });
  }

  async getVisibleJob(jobId: string, actorId: string): Promise<DurableNotionImportJob | null> {
    return this.runner.withTransaction(async (client) => {
      const res = await client.query<PgJobRow>(
        "SELECT * FROM notion_import_jobs WHERE id = $1",
        [jobId],
      );
      return toOwnerVisibleJob(res.rows[0] ? mapPgJob(res.rows[0]) : null, actorId);
    });
  }

  async claimNextRunnable(
    nowMs: number,
    leaseMs: number,
    leaseToken: string = randomUUID(),
  ): Promise<ClaimedNotionJob | null> {
    if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(leaseMs) || leaseMs <= 0) {
      throw new Error("Invalid lease timing");
    }
    return this.runner.withTransaction(async (client) => {
      // Dead-letter crash-looped running jobs whose lease expired at max_attempts.
      await client.query(
        `UPDATE notion_import_jobs
         SET state = 'dead_letter',
             version = version + 1,
             lease_token = NULL,
             lease_expires_at = NULL,
             last_error_code = COALESCE(last_error_code, 'lease_lost'),
             updated_at = $1,
             finished_at = $1
         WHERE state = 'running'
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at <= $1
           AND attempts >= max_attempts`,
        [nowMs],
      );

      const candidateRes = await client.query<PgJobRow>(
        `SELECT * FROM notion_import_jobs
         WHERE (state = 'queued' AND next_run_at <= $1)
            OR (state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= $1 AND attempts < max_attempts)
         ORDER BY next_run_at ASC, created_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [nowMs],
      );
      const candidate = candidateRes.rows[0];
      if (!candidate) return null;

      if (candidate.state === "running" && candidate.lease_token === leaseToken) {
        throw new Error("Reclaiming an expired lease requires a fresh lease token");
      }

      const updated = await client.query<PgJobRow>(
        `UPDATE notion_import_jobs
         SET state = 'running',
             version = version + 1,
             attempts = attempts + 1,
             lease_token = $1,
             lease_expires_at = $2,
             updated_at = $3
         WHERE id = $4 AND version = $5
         RETURNING *`,
        [leaseToken, nowMs + leaseMs, nowMs, candidate.id, candidate.version],
      );
      if (!updated.rows[0]) return null;

      const itemsRes = await client.query<PgItemRow>(
        "SELECT * FROM notion_import_job_items WHERE job_id = $1 ORDER BY seq ASC",
        [candidate.id],
      );
      return {
        job: mapPgJob(updated.rows[0]),
        items: itemsRes.rows.map(mapPgItem),
      };
    });
  }

  async releaseLease(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
  ): Promise<DurableNotionImportJob | null> {
    return this.runner.withTransaction(async (client) => {
      const updated = await client.query<PgJobRow>(
        `UPDATE notion_import_jobs
         SET state = 'queued',
             version = version + 1,
             attempts = GREATEST(0, attempts - 1),
             lease_token = NULL,
             lease_expires_at = NULL,
             next_run_at = $1,
             updated_at = $1
         WHERE id = $2
           AND state = 'running'
           AND version = $3
           AND lease_token = $4
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at > $1
         RETURNING *`,
        [nowMs, jobId, expectedVersion, leaseToken],
      );
      return updated.rows[0] ? mapPgJob(updated.rows[0]) : null;
    });
  }

  async scheduleRetry(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
    errorCode: NotionImportFailureCode,
    jitterRatio = 0,
  ): Promise<DurableNotionImportJob | null> {
    return this.runner.withTransaction(async (client) => {
      const currentRes = await client.query<PgJobRow>(
        "SELECT * FROM notion_import_jobs WHERE id = $1 FOR UPDATE",
        [jobId],
      );
      const row = currentRes.rows[0];
      if (!row) return null;
      const job = mapPgJob(row);
      if (
        job.state !== "running" ||
        job.version !== expectedVersion ||
        job.leaseToken !== leaseToken ||
        job.leaseExpiresAt === null ||
        nowMs >= job.leaseExpiresAt
      ) {
        return null;
      }

      if (job.attempts >= job.maxAttempts) {
        const dl = await client.query<PgJobRow>(
          `UPDATE notion_import_jobs
           SET state = 'dead_letter',
               version = version + 1,
               lease_token = NULL,
               lease_expires_at = NULL,
               last_error_code = $1,
               updated_at = $2,
               finished_at = $2
           WHERE id = $3 AND version = $4 AND lease_token = $5
           RETURNING *`,
          [errorCode, nowMs, jobId, expectedVersion, leaseToken],
        );
        return dl.rows[0] ? mapPgJob(dl.rows[0]) : null;
      }

      const delayMs = computeRetryBackoffMs(job.attempts, this.policy, jitterRatio);
      const retried = await client.query<PgJobRow>(
        `UPDATE notion_import_jobs
         SET state = 'queued',
             version = version + 1,
             lease_token = NULL,
             lease_expires_at = NULL,
             next_run_at = $1,
             last_error_code = $2,
             updated_at = $3
         WHERE id = $4 AND version = $5 AND lease_token = $6
         RETURNING *`,
        [nowMs + delayMs, errorCode, nowMs, jobId, expectedVersion, leaseToken],
      );
      return retried.rows[0] ? mapPgJob(retried.rows[0]) : null;
    });
  }

  async countByState(): Promise<Record<DurableNotionJobState, number>> {
    const counts: Record<DurableNotionJobState, number> = {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      dead_letter: 0,
      cancelled: 0,
    };
    await this.runner.withTransaction(async (client) => {
      const res = await client.query<{ state: DurableNotionJobState; count: string | number }>(
        "SELECT state, COUNT(*) AS count FROM notion_import_jobs GROUP BY state",
      );
      for (const row of res.rows) {
        counts[row.state] = toNum(row.count);
      }
    });
    return counts;
  }
}
