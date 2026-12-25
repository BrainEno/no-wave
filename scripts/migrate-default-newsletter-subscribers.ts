/**
 * Explicit, operator-only auditable migration tool for historical
 * `publication_id = 'default'` newsletter subscribers.
 *
 * Security & data-integrity guarantees:
 * - Public subscribe requests NEVER automatically claim `default` subscribers.
 * - Operators must pass an explicit `--target-publication <id>` that exists in
 *   `newsletter_publications`.
 * - Defaults to `--dry-run` unless `--apply` is explicitly passed.
 * - Detects and preserves conflicts (when `(targetPublicationId, email)` already
 *   exists) and multi-publication ambiguity (`ambiguous_manual_review`) without
 *   destructive overwrites.
 * - Keeps subscriber IDs, tokens, deliveries, and opt-in outbox foreign keys
 *   intact and updates `publication_id` atomically inside a transaction.
 * - Strictly idempotent on repeated execution.
 */

import { pathToFileURL } from "node:url";
import { createSqliteClient } from "../apps/api/src/persistence/sqlite.ts";
import { createPostgresClient } from "../apps/api/src/persistence/postgres.ts";

export type SqliteDatabase = ReturnType<typeof createSqliteClient>;
export type PgDatabase = Awaited<ReturnType<typeof createPostgresClient>>;

export type MigrationDecisionOutcome =
  | "migrated"
  | "would_migrate"
  | "skipped_conflict_with_target"
  | "ambiguous_manual_review";

export interface MigrationDecision {
  readonly subscriberId: string;
  readonly email: string;
  readonly status: string;
  readonly outcome: MigrationDecisionOutcome;
  readonly reason: string;
}

export interface DefaultSubscriberMigrationOptions {
  readonly targetPublicationId: string;
  readonly dryRun: boolean;
  readonly nowIso?: string;
}

export interface DefaultSubscriberMigrationReport {
  readonly targetPublicationId: string;
  readonly dryRun: boolean;
  readonly executedAtIso: string;
  readonly scannedCount: number;
  readonly migratedCount: number;
  readonly wouldMigrateCount: number;
  readonly conflictCount: number;
  readonly ambiguousCount: number;
  readonly decisions: readonly MigrationDecision[];
}

function assertValidTargetPublicationId(targetPublicationId: string): string {
  const trimmed = targetPublicationId.trim();
  if (!trimmed || trimmed === "default") {
    throw new Error(
      "targetPublicationId must be a non-empty publication ID distinct from 'default'.",
    );
  }
  return trimmed;
}

export function migrateDefaultSubscribersSqlite(
  db: SqliteDatabase,
  options: DefaultSubscriberMigrationOptions,
): DefaultSubscriberMigrationReport {
  const targetPublicationId = assertValidTargetPublicationId(
    options.targetPublicationId,
  );
  const executedAtIso = options.nowIso ?? new Date().toISOString();

  const targetPub = db
    .prepare("SELECT id FROM newsletter_publications WHERE id = ?")
    .get(targetPublicationId);
  if (!targetPub) {
    throw new Error(
      `Target publication '${targetPublicationId}' does not exist in newsletter_publications.`,
    );
  }

  const defaultRows = db
    .prepare(
      `SELECT id, email, status
       FROM newsletter_subscribers
       WHERE publication_id = 'default'
       ORDER BY created_at ASC, id ASC`,
    )
    .all() as { id: string; email: string; status: string }[];

  const decisions: MigrationDecision[] = [];
  let migratedCount = 0;
  let wouldMigrateCount = 0;
  let conflictCount = 0;
  let ambiguousCount = 0;

  const runClassificationAndApply = (): void => {
    for (const row of defaultRows) {
      const subscriberId = String(row.id);
      const email = String(row.email);
      const status = String(row.status);

      const targetConflict = db
        .prepare(
          `SELECT id FROM newsletter_subscribers
           WHERE publication_id = ? AND email = ?`,
        )
        .get(targetPublicationId, email);
      if (targetConflict) {
        conflictCount += 1;
        decisions.push({
          subscriberId,
          email,
          status,
          outcome: "skipped_conflict_with_target",
          reason: `Email already has an independent subscriber record (${String(targetConflict.id)}) in target publication '${targetPublicationId}'.`,
        });
        continue;
      }

      const otherPubs = db
        .prepare(
          `SELECT DISTINCT publication_id
           FROM newsletter_subscribers
           WHERE email = ? AND publication_id <> 'default'`,
        )
        .all(email) as { publication_id: string }[];

      const deliveryPubs = db
        .prepare(
          `SELECT DISTINCT c.publication_id
           FROM newsletter_deliveries d
           JOIN newsletter_campaigns c ON c.id = d.campaign_id
           WHERE d.subscriber_id = ? AND c.publication_id <> 'default'`,
        )
        .all(subscriberId) as { publication_id: string }[];

      const distinctOtherPubs = new Set<string>([
        ...otherPubs.map((r) => String(r.publication_id)),
        ...deliveryPubs.map((r) => String(r.publication_id)),
      ]);
      distinctOtherPubs.delete(targetPublicationId);

      if (distinctOtherPubs.size > 0) {
        ambiguousCount += 1;
        decisions.push({
          subscriberId,
          email,
          status,
          outcome: "ambiguous_manual_review",
          reason: `Email/subscriber is associated with other publication(s): ${Array.from(distinctOtherPubs).sort().join(", ")}. Preserved in 'default' for manual review.`,
        });
        continue;
      }

      if (options.dryRun) {
        wouldMigrateCount += 1;
        decisions.push({
          subscriberId,
          email,
          status,
          outcome: "would_migrate",
          reason: `Eligible for migration to '${targetPublicationId}' (dry-run; no changes written).`,
        });
        continue;
      }

      db.prepare(
        `UPDATE newsletter_subscribers
         SET publication_id = ?, updated_at = ?
         WHERE id = ? AND publication_id = 'default'`,
      ).run(targetPublicationId, executedAtIso, subscriberId);

      db.prepare(
        `UPDATE newsletter_subscription_tokens
         SET publication_id = ?
         WHERE subscriber_id = ? AND publication_id = 'default'`,
      ).run(targetPublicationId, subscriberId);

      db.prepare(
        `UPDATE newsletter_opt_in_outbox
         SET publication_id = ?, updated_at = ?
         WHERE subscriber_id = ? AND publication_id = 'default'`,
      ).run(targetPublicationId, executedAtIso, subscriberId);

      migratedCount += 1;
      decisions.push({
        subscriberId,
        email,
        status,
        outcome: "migrated",
        reason: `Migrated subscriber, tokens, and opt-in outbox rows to '${targetPublicationId}'.`,
      });
    }
  };

  if (options.dryRun) {
    runClassificationAndApply();
  } else {
    db.exec("BEGIN IMMEDIATE");
    try {
      runClassificationAndApply();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  return {
    targetPublicationId,
    dryRun: options.dryRun,
    executedAtIso,
    scannedCount: defaultRows.length,
    migratedCount,
    wouldMigrateCount,
    conflictCount,
    ambiguousCount,
    decisions,
  };
}

export async function migrateDefaultSubscribersPostgres(
  sql: PgDatabase,
  options: DefaultSubscriberMigrationOptions,
): Promise<DefaultSubscriberMigrationReport> {
  const targetPublicationId = assertValidTargetPublicationId(
    options.targetPublicationId,
  );
  const executedAtIso = options.nowIso ?? new Date().toISOString();

  return sql.begin(async (tx) => {
    const targetPub = await tx.unsafe<{ id: string }>(
      "SELECT id FROM newsletter_publications WHERE id = $1",
      [targetPublicationId],
    );
    if (!targetPub[0]) {
      throw new Error(
        `Target publication '${targetPublicationId}' does not exist in newsletter_publications.`,
      );
    }

    const defaultRows = await tx.unsafe<{
      id: string;
      email: string;
      status: string;
    }>(
      `SELECT id, email, status
       FROM newsletter_subscribers
       WHERE publication_id = 'default'
       ORDER BY created_at ASC, id ASC
       FOR UPDATE`,
    );

    const decisions: MigrationDecision[] = [];
    let migratedCount = 0;
    let wouldMigrateCount = 0;
    let conflictCount = 0;
    let ambiguousCount = 0;

    for (const row of defaultRows) {
      const subscriberId = String(row.id);
      const email = String(row.email);
      const status = String(row.status);

      const targetConflict = await tx.unsafe<{ id: string }>(
        `SELECT id FROM newsletter_subscribers
         WHERE publication_id = $1 AND email = $2`,
        [targetPublicationId, email],
      );
      if (targetConflict[0]) {
        conflictCount += 1;
        decisions.push({
          subscriberId,
          email,
          status,
          outcome: "skipped_conflict_with_target",
          reason: `Email already has an independent subscriber record (${String(targetConflict[0].id)}) in target publication '${targetPublicationId}'.`,
        });
        continue;
      }

      const otherPubs = await tx.unsafe<{ publication_id: string }>(
        `SELECT DISTINCT publication_id
         FROM newsletter_subscribers
         WHERE email = $1 AND publication_id <> 'default'`,
        [email],
      );
      const deliveryPubs = await tx.unsafe<{ publication_id: string }>(
        `SELECT DISTINCT c.publication_id
         FROM newsletter_deliveries d
         JOIN newsletter_campaigns c ON c.id = d.campaign_id
         WHERE d.subscriber_id = $1 AND c.publication_id <> 'default'`,
        [subscriberId],
      );

      const distinctOtherPubs = new Set<string>([
        ...otherPubs.map((r) => String(r.publication_id)),
        ...deliveryPubs.map((r) => String(r.publication_id)),
      ]);
      distinctOtherPubs.delete(targetPublicationId);

      if (distinctOtherPubs.size > 0) {
        ambiguousCount += 1;
        decisions.push({
          subscriberId,
          email,
          status,
          outcome: "ambiguous_manual_review",
          reason: `Email/subscriber is associated with other publication(s): ${Array.from(distinctOtherPubs).sort().join(", ")}. Preserved in 'default' for manual review.`,
        });
        continue;
      }

      if (options.dryRun) {
        wouldMigrateCount += 1;
        decisions.push({
          subscriberId,
          email,
          status,
          outcome: "would_migrate",
          reason: `Eligible for migration to '${targetPublicationId}' (dry-run; no changes written).`,
        });
        continue;
      }

      await tx.unsafe(
        `UPDATE newsletter_subscribers
         SET publication_id = $1, updated_at = $2
         WHERE id = $3 AND publication_id = 'default'`,
        [targetPublicationId, executedAtIso, subscriberId],
      );
      await tx.unsafe(
        `UPDATE newsletter_subscription_tokens
         SET publication_id = $1
         WHERE subscriber_id = $2 AND publication_id = 'default'`,
        [targetPublicationId, subscriberId],
      );
      await tx.unsafe(
        `UPDATE newsletter_opt_in_outbox
         SET publication_id = $1, updated_at = $2
         WHERE subscriber_id = $3 AND publication_id = 'default'`,
        [targetPublicationId, executedAtIso, subscriberId],
      );

      migratedCount += 1;
      decisions.push({
        subscriberId,
        email,
        status,
        outcome: "migrated",
        reason: `Migrated subscriber, tokens, and opt-in outbox rows to '${targetPublicationId}'.`,
      });
    }

    return {
      targetPublicationId,
      dryRun: options.dryRun,
      executedAtIso,
      scannedCount: defaultRows.length,
      migratedCount,
      wouldMigrateCount,
      conflictCount,
      ambiguousCount,
      decisions,
    };
  });
}

export interface ParsedCliArgs {
  readonly targetPublicationId: string;
  readonly dryRun: boolean;
  readonly sqlitePath?: string;
  readonly databaseUrl?: string;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let targetPublicationId = "";
  let dryRun = true;
  let sqlitePath: string | undefined;
  let databaseUrl: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--target-publication" && argv[i + 1]) {
      targetPublicationId = argv[i + 1]!;
      i += 1;
    } else if (arg.startsWith("--target-publication=")) {
      targetPublicationId = arg.slice("--target-publication=".length);
    } else if (arg === "--apply") {
      dryRun = false;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--sqlite" && argv[i + 1]) {
      sqlitePath = argv[i + 1]!;
      i += 1;
    } else if (arg.startsWith("--sqlite=")) {
      sqlitePath = arg.slice("--sqlite=".length);
    } else if (arg === "--database-url" && argv[i + 1]) {
      databaseUrl = argv[i + 1]!;
      i += 1;
    } else if (arg.startsWith("--database-url=")) {
      databaseUrl = arg.slice("--database-url=".length);
    }
  }

  return {
    targetPublicationId: assertValidTargetPublicationId(targetPublicationId),
    dryRun,
    ...(sqlitePath ? { sqlitePath } : {}),
    ...(databaseUrl ? { databaseUrl } : {}),
  };
}

async function runCli(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  const dbUrl = parsed.databaseUrl ?? process.env.DATABASE_URL;
  const sqliteFile = parsed.sqlitePath ?? process.env.SQLITE_PATH;

  let report: DefaultSubscriberMigrationReport;
  if (dbUrl && /^postgres(ql)?:\/\//i.test(dbUrl)) {
    const sql = await createPostgresClient({ connectionString: dbUrl });
    try {
      report = await migrateDefaultSubscribersPostgres(sql, {
        targetPublicationId: parsed.targetPublicationId,
        dryRun: parsed.dryRun,
      });
    } finally {
      await sql.end({ timeout: 5 });
    }
  } else if (sqliteFile) {
    const db = createSqliteClient({ filename: sqliteFile });
    try {
      report = migrateDefaultSubscribersSqlite(db, {
        targetPublicationId: parsed.targetPublicationId,
        dryRun: parsed.dryRun,
      });
    } finally {
      db.close();
    }
  } else {
    throw new Error(
      "Provide --sqlite <path> (or SQLITE_PATH) or --database-url <postgres-url>.",
    );
  }

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
}
