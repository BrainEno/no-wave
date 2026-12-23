import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_NOTION_RETRY_POLICY,
  computeRetryBackoffMs,
  sanitizeNotionImportItemRef,
  toOwnerVisibleJob,
  type DurableNotionImportItem,
  type DurableNotionImportJob,
  type DurableNotionJobState,
  type NotionImportFailureCode,
  type NotionImportItemRef,
  type NotionImportItemState,
  type NotionImportRetryPolicy,
} from "../domain/notion-import-queue.ts";

/**
 * Provider-neutral persistence contract for durable Notion import jobs (#331).
 *
 * Every state transition is guarded by optimistic concurrency (`version`) and
 * lease ownership (`leaseToken` + `leaseExpiresAt > nowMs`) so concurrent
 * workers cannot double-process or clobber progress.
 */
export type EnqueueNotionJobInput = {
  ownerId: string;
  idempotencyKey: string;
  items: readonly NotionImportItemRef[];
  nowMs: number;
  maxAttempts?: number;
};

export type EnqueueNotionJobResult =
  | { kind: "created"; job: DurableNotionImportJob }
  | { kind: "existing"; job: DurableNotionImportJob }
  | { kind: "quota_exceeded"; activeCount: number; limit: number };

export type ClaimedNotionJob = {
  job: DurableNotionImportJob;
  items: DurableNotionImportItem[];
};

export interface NotionImportJobStore {
  enqueue(input: EnqueueNotionJobInput): EnqueueNotionJobResult;
  getVisibleJob(jobId: string, actorId: string): DurableNotionImportJob | null;
  listOwnerJobs(actorId: string, limit?: number): DurableNotionImportJob[];
  listJobItems(jobId: string): DurableNotionImportItem[];
  claimNextRunnable(
    nowMs: number,
    leaseMs: number,
    leaseToken?: string,
  ): ClaimedNotionJob | null;
  renewLease(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
    leaseMs: number,
  ): DurableNotionImportJob | null;
  recordItemOutcome(input: {
    jobId: string;
    seq: number;
    leaseToken: string;
    expectedVersion: number;
    nowMs: number;
    leaseMs: number;
    state: Exclude<NotionImportItemState, "pending">;
    articleId?: string | null;
    failureCode?: NotionImportFailureCode | null;
  }): DurableNotionImportJob | null;
  completeJob(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
    finalState: "succeeded" | "failed" | "dead_letter",
    lastErrorCode?: NotionImportFailureCode | null,
  ): DurableNotionImportJob | null;
  scheduleRetry(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
    errorCode: NotionImportFailureCode,
    jitterRatio?: number,
  ): DurableNotionImportJob | null;
  releaseLease(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
  ): DurableNotionImportJob | null;
  cancelOwnerJob(
    jobId: string,
    actorId: string,
    nowMs: number,
  ): DurableNotionImportJob | null;
  requeueFailedOwnerJob(
    jobId: string,
    actorId: string,
    nowMs: number,
  ): DurableNotionImportJob | null;
  countByState(): Record<DurableNotionJobState, number>;
  close(): void;
}

type RawJobRow = {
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
  lease_expires_at: number | null;
  next_run_at: number;
  last_error_code: NotionImportFailureCode | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
};

type RawItemRow = {
  job_id: string;
  seq: number;
  page_id: string;
  title_hint: string;
  state: NotionImportItemState;
  article_id: string | null;
  failure_code: NotionImportFailureCode | null;
  attempts: number;
  updated_at: number;
};

function mapJob(row: RawJobRow): DurableNotionImportJob {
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
    leaseExpiresAt: row.lease_expires_at,
    nextRunAt: row.next_run_at,
    lastErrorCode: row.last_error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

function mapItem(row: RawItemRow): DurableNotionImportItem {
  return {
    jobId: row.job_id,
    seq: row.seq,
    pageId: row.page_id,
    titleHint: row.title_hint,
    state: row.state,
    articleId: row.article_id,
    failureCode: row.failure_code,
    attempts: row.attempts,
    updatedAt: row.updated_at,
  };
}

const SCHEMA_SQL = `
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
  lease_expires_at INTEGER,
  next_run_at INTEGER NOT NULL,
  last_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE(owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_notion_jobs_runnable
  ON notion_import_jobs(state, next_run_at, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_notion_jobs_owner
  ON notion_import_jobs(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notion_import_job_items (
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  page_id TEXT NOT NULL,
  title_hint TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  article_id TEXT,
  failure_code TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, seq),
  FOREIGN KEY (job_id) REFERENCES notion_import_jobs(id) ON DELETE CASCADE
);
`;

export class SqliteNotionImportJobStore implements NotionImportJobStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly policy: NotionImportRetryPolicy;

  constructor(
    dbOrPath: DatabaseSync | string = ":memory:",
    policy: NotionImportRetryPolicy = DEFAULT_NOTION_RETRY_POLICY,
  ) {
    if (typeof dbOrPath === "string") {
      this.db = new DatabaseSync(dbOrPath);
      this.ownsDb = true;
    } else {
      this.db = dbOrPath;
      this.ownsDb = false;
    }
    this.policy = policy;
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA_SQL);
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private getJobRaw(jobId: string): DurableNotionImportJob | null {
    const row = this.db
      .prepare("SELECT * FROM notion_import_jobs WHERE id = ?")
      .get(jobId) as RawJobRow | undefined;
    return row ? mapJob(row) : null;
  }

  enqueue(input: EnqueueNotionJobInput): EnqueueNotionJobResult {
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

    return this.runInTransaction(() => {
      const existing = this.db
        .prepare(
          "SELECT * FROM notion_import_jobs WHERE owner_id = ? AND idempotency_key = ?",
        )
        .get(ownerId, idempotencyKey) as RawJobRow | undefined;
      if (existing) {
        return { kind: "existing", job: mapJob(existing) };
      }

      const activeRow = this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM notion_import_jobs WHERE owner_id = ? AND state IN ('queued', 'running')",
        )
        .get(ownerId) as { count: number };
      if (activeRow.count >= this.policy.maxActiveJobsPerOwner) {
        return {
          kind: "quota_exceeded",
          activeCount: activeRow.count,
          limit: this.policy.maxActiveJobsPerOwner,
        };
      }

      const jobId = randomUUID();
      this.db
        .prepare(
          `INSERT INTO notion_import_jobs (
            id, owner_id, idempotency_key, state, version, completed, failed, total,
            attempts, max_attempts, lease_token, lease_expires_at, next_run_at,
            last_error_code, created_at, updated_at, finished_at
          ) VALUES (?, ?, ?, 'queued', 0, 0, 0, ?, 0, ?, NULL, NULL, ?, NULL, ?, ?, NULL)`,
        )
        .run(
          jobId,
          ownerId,
          idempotencyKey,
          sanitized.length,
          maxAttempts,
          input.nowMs,
          input.nowMs,
          input.nowMs,
        );

      const insertItem = this.db.prepare(
        `INSERT INTO notion_import_job_items (
          job_id, seq, page_id, title_hint, state, article_id, failure_code, attempts, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', NULL, NULL, 0, ?)`,
      );
      sanitized.forEach((item, index) => {
        insertItem.run(jobId, index, item.pageId, item.titleHint, input.nowMs);
      });

      const created = this.getJobRaw(jobId)!;
      return { kind: "created", job: created };
    });
  }

  getVisibleJob(jobId: string, actorId: string): DurableNotionImportJob | null {
    return toOwnerVisibleJob(this.getJobRaw(jobId), actorId);
  }

  listOwnerJobs(actorId: string, limit = 20): DurableNotionImportJob[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db
      .prepare(
        "SELECT * FROM notion_import_jobs WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(actorId, safeLimit) as RawJobRow[];
    return rows.map((row) => ({ ...mapJob(row), leaseToken: null }));
  }

  listJobItems(jobId: string): DurableNotionImportItem[] {
    const rows = this.db
      .prepare("SELECT * FROM notion_import_job_items WHERE job_id = ? ORDER BY seq ASC")
      .all(jobId) as RawItemRow[];
    return rows.map(mapItem);
  }

  claimNextRunnable(
    nowMs: number,
    leaseMs: number,
    leaseToken: string = randomUUID(),
  ): ClaimedNotionJob | null {
    if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(leaseMs) || leaseMs <= 0) {
      throw new Error("Invalid lease timing");
    }
    return this.runInTransaction(() => {
      // Dead-letter any crash-looped running jobs whose lease expired after
      // exhausting `max_attempts`, preventing infinite reclaim loops.
      this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET state = 'dead_letter',
               version = version + 1,
               lease_token = NULL,
               lease_expires_at = NULL,
               last_error_code = COALESCE(last_error_code, 'lease_lost'),
               updated_at = ?,
               finished_at = ?
           WHERE state = 'running'
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ?
             AND attempts >= max_attempts`,
        )
        .run(nowMs, nowMs, nowMs);

      const candidate = this.db
        .prepare(
          `SELECT * FROM notion_import_jobs
           WHERE (state = 'queued' AND next_run_at <= ?)
              OR (state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ? AND attempts < max_attempts)
           ORDER BY next_run_at ASC, created_at ASC
           LIMIT 1`,
        )
        .get(nowMs, nowMs) as RawJobRow | undefined;
      if (!candidate) return null;

      if (candidate.state === "running" && candidate.lease_token === leaseToken) {
        throw new Error("Reclaiming an expired lease requires a fresh lease token");
      }

      const result = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET state = 'running',
               version = version + 1,
               attempts = attempts + 1,
               lease_token = ?,
               lease_expires_at = ?,
               updated_at = ?
           WHERE id = ? AND version = ?`,
        )
        .run(leaseToken, nowMs + leaseMs, nowMs, candidate.id, candidate.version);
      if (result.changes !== 1) return null;

      const claimed = this.getJobRaw(candidate.id)!;
      const items = this.listJobItems(candidate.id);
      return { job: claimed, items };
    });
  }

  renewLease(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
    leaseMs: number,
  ): DurableNotionImportJob | null {
    return this.runInTransaction(() => {
      const res = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET version = version + 1,
               lease_expires_at = ?,
               updated_at = ?
           WHERE id = ?
             AND state = 'running'
             AND version = ?
             AND lease_token = ?
             AND lease_expires_at > ?`,
        )
        .run(nowMs + leaseMs, nowMs, jobId, expectedVersion, leaseToken, nowMs);
      return res.changes === 1 ? this.getJobRaw(jobId) : null;
    });
  }

  recordItemOutcome(input: {
    jobId: string;
    seq: number;
    leaseToken: string;
    expectedVersion: number;
    nowMs: number;
    leaseMs: number;
    state: Exclude<NotionImportItemState, "pending">;
    articleId?: string | null;
    failureCode?: NotionImportFailureCode | null;
  }): DurableNotionImportJob | null {
    return this.runInTransaction(() => {
      const job = this.getJobRaw(input.jobId);
      if (
        !job ||
        job.state !== "running" ||
        job.version !== input.expectedVersion ||
        job.leaseToken !== input.leaseToken ||
        job.leaseExpiresAt === null ||
        input.nowMs >= job.leaseExpiresAt
      ) {
        return null;
      }

      const itemUpdate = this.db
        .prepare(
          `UPDATE notion_import_job_items
           SET state = ?,
               article_id = ?,
               failure_code = ?,
               attempts = attempts + 1,
               updated_at = ?
           WHERE job_id = ? AND seq = ? AND state = 'pending'`,
        )
        .run(
          input.state,
          input.articleId ?? null,
          input.failureCode ?? null,
          input.nowMs,
          input.jobId,
          input.seq,
        );
      if (itemUpdate.changes !== 1) return null;

      const completedDelta = input.state === "imported" || input.state === "skipped" ? 1 : 0;
      const failedDelta = input.state === "failed" ? 1 : 0;

      const jobUpdate = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET completed = completed + ?,
               failed = failed + ?,
               version = version + 1,
               lease_expires_at = ?,
               last_error_code = COALESCE(?, last_error_code),
               updated_at = ?
           WHERE id = ? AND version = ? AND lease_token = ?`,
        )
        .run(
          completedDelta,
          failedDelta,
          input.nowMs + input.leaseMs,
          input.failureCode ?? null,
          input.nowMs,
          input.jobId,
          input.expectedVersion,
          input.leaseToken,
        );
      return jobUpdate.changes === 1 ? this.getJobRaw(input.jobId) : null;
    });
  }

  completeJob(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
    finalState: "succeeded" | "failed" | "dead_letter",
    lastErrorCode: NotionImportFailureCode | null = null,
  ): DurableNotionImportJob | null {
    return this.runInTransaction(() => {
      const job = this.getJobRaw(jobId);
      if (
        !job ||
        job.state !== "running" ||
        job.version !== expectedVersion ||
        job.leaseToken !== leaseToken ||
        job.leaseExpiresAt === null ||
        nowMs >= job.leaseExpiresAt
      ) {
        return null;
      }
      if (finalState === "succeeded" && job.completed !== job.total) {
        throw new Error("Incomplete Notion import job cannot transition to succeeded");
      }

      const res = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET state = ?,
               version = version + 1,
               lease_token = NULL,
               lease_expires_at = NULL,
               last_error_code = COALESCE(?, last_error_code),
               updated_at = ?,
               finished_at = ?
           WHERE id = ? AND version = ? AND lease_token = ?`,
        )
        .run(finalState, lastErrorCode, nowMs, nowMs, jobId, expectedVersion, leaseToken);
      return res.changes === 1 ? this.getJobRaw(jobId) : null;
    });
  }

  scheduleRetry(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
    errorCode: NotionImportFailureCode,
    jitterRatio = 0,
  ): DurableNotionImportJob | null {
    return this.runInTransaction(() => {
      const job = this.getJobRaw(jobId);
      if (
        !job ||
        job.state !== "running" ||
        job.version !== expectedVersion ||
        job.leaseToken !== leaseToken ||
        job.leaseExpiresAt === null ||
        nowMs >= job.leaseExpiresAt
      ) {
        return null;
      }

      if (job.attempts >= job.maxAttempts) {
        const dlRes = this.db
          .prepare(
            `UPDATE notion_import_jobs
             SET state = 'dead_letter',
                 version = version + 1,
                 lease_token = NULL,
                 lease_expires_at = NULL,
                 last_error_code = ?,
                 updated_at = ?,
                 finished_at = ?
             WHERE id = ? AND version = ? AND lease_token = ?`,
          )
          .run(errorCode, nowMs, nowMs, jobId, expectedVersion, leaseToken);
        return dlRes.changes === 1 ? this.getJobRaw(jobId) : null;
      }

      const delayMs = computeRetryBackoffMs(job.attempts, this.policy, jitterRatio);
      const retryRes = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET state = 'queued',
               version = version + 1,
               lease_token = NULL,
               lease_expires_at = NULL,
               next_run_at = ?,
               last_error_code = ?,
               updated_at = ?
           WHERE id = ? AND version = ? AND lease_token = ?`,
        )
        .run(nowMs + delayMs, errorCode, nowMs, jobId, expectedVersion, leaseToken);
      return retryRes.changes === 1 ? this.getJobRaw(jobId) : null;
    });
  }

  releaseLease(
    jobId: string,
    leaseToken: string,
    expectedVersion: number,
    nowMs: number,
  ): DurableNotionImportJob | null {
    return this.runInTransaction(() => {
      const job = this.getJobRaw(jobId);
      if (
        !job ||
        job.state !== "running" ||
        job.version !== expectedVersion ||
        job.leaseToken !== leaseToken ||
        job.leaseExpiresAt === null ||
        nowMs >= job.leaseExpiresAt
      ) {
        return null;
      }

      const res = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET state = 'queued',
               version = version + 1,
               attempts = MAX(0, attempts - 1),
               lease_token = NULL,
               lease_expires_at = NULL,
               next_run_at = ?,
               updated_at = ?
           WHERE id = ? AND version = ? AND lease_token = ?`,
        )
        .run(nowMs, nowMs, jobId, expectedVersion, leaseToken);
      return res.changes === 1 ? this.getJobRaw(jobId) : null;
    });
  }

  cancelOwnerJob(
    jobId: string,
    actorId: string,
    nowMs: number,
  ): DurableNotionImportJob | null {
    return this.runInTransaction(() => {
      const res = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET state = 'cancelled',
               version = version + 1,
               lease_token = NULL,
               lease_expires_at = NULL,
               updated_at = ?,
               finished_at = ?
           WHERE id = ? AND owner_id = ? AND state IN ('queued', 'running')`,
        )
        .run(nowMs, nowMs, jobId, actorId);
      return res.changes === 1 ? toOwnerVisibleJob(this.getJobRaw(jobId), actorId) : null;
    });
  }

  requeueFailedOwnerJob(
    jobId: string,
    actorId: string,
    nowMs: number,
  ): DurableNotionImportJob | null {
    return this.runInTransaction(() => {
      const job = this.getJobRaw(jobId);
      if (
        !job ||
        job.ownerId !== actorId ||
        (job.state !== "failed" && job.state !== "dead_letter")
      ) {
        return null;
      }
      this.db
        .prepare(
          `UPDATE notion_import_job_items
           SET state = 'pending', failure_code = NULL, updated_at = ?
           WHERE job_id = ? AND state = 'failed'`,
        )
        .run(nowMs, jobId);

      const res = this.db
        .prepare(
          `UPDATE notion_import_jobs
           SET state = 'queued',
               version = version + 1,
               failed = 0,
               attempts = 0,
               lease_token = NULL,
               lease_expires_at = NULL,
               next_run_at = ?,
               last_error_code = NULL,
               updated_at = ?,
               finished_at = NULL
           WHERE id = ? AND owner_id = ? AND version = ?`,
        )
        .run(nowMs, nowMs, jobId, actorId, job.version);
      return res.changes === 1 ? toOwnerVisibleJob(this.getJobRaw(jobId), actorId) : null;
    });
  }

  countByState(): Record<DurableNotionJobState, number> {
    const counts: Record<DurableNotionJobState, number> = {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      dead_letter: 0,
      cancelled: 0,
    };
    const rows = this.db
      .prepare("SELECT state, COUNT(*) AS count FROM notion_import_jobs GROUP BY state")
      .all() as { state: DurableNotionJobState; count: number }[];
    for (const row of rows) {
      counts[row.state] = row.count;
    }
    return counts;
  }

  close(): void {
    if (this.ownsDb) {
      this.db.close();
    }
  }
}
