/**
 * PostgreSQL moderation slice: reports, cases, decisions, holds, appeals and
 * the audit trail (ADR 0026).
 *
 * The slice answers exactly what the SQLite slice answers, and the contract
 * test that runs both providers is what proves it. Nothing here counts
 * reports, and nothing here decides anything.
 *
 * The provider migration journal is not written on purpose: a report's
 * evidence is a copy of somebody's words, and ADR 0026 does not want that
 * copy in an append-only journal it cannot delete from. A provider cutover
 * therefore refuses to run while moderation is enabled (ADR 0026 §8.2).
 */
import { randomUUID } from "node:crypto";

import { IdempotencyConflictError, ModerationConflictError, ModerationNotFoundError } from "../domain/errors.ts";
import {
  MODERATION_AUDIT_RETENTION_DAYS,
  MODERATION_EVIDENCE_RETENTION_DAYS,
} from "../domain/moderation.ts";
import { isUniqueViolation } from "./postgres-shared.ts";
import type { PostgresStoreContext } from "./postgres-shared.ts";
import type {
  CreateModerationAppealInput,
  CreateModerationDecisionInput,
  CreateModerationReportInput,
  CreatedModerationDecision,
  CreatedModerationReport,
  ListModerationCasesInput,
  ModerationCaseDetail,
  ModerationCaseStatus,
  ModerationPurgeResult,
  ModerationTargetType,
  RecordModerationAuditInput,
  ResolveModerationAppealInput,
  StoredModerationAppeal,
  StoredModerationAuditEntry,
  StoredModerationCase,
  StoredModerationDecision,
  StoredModerationHold,
  StoredModerationReport,
  TypedPersistenceAdapterContract,
} from "../application/persistence-ports.ts";

type PgRow = Record<string, unknown>;

/**
 * Epoch milliseconds, the one timestamp shape these tables use.
 *
 * The clock is a parameter so the appeal window and the retention sweep can
 * be tested at a known instant instead of at whatever day the test runs on.
 * The SQLite store has the same seam, and the two must agree.
 */
const systemClock = (): number => Date.now();

const iso = (value: unknown): string => new Date(Number(value)).toISOString();
const isoOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : iso(value);

const mapReport = (row: PgRow): StoredModerationReport => ({
  id: String(row.id),
  caseId: String(row.case_id),
  reporterId: String(row.reporter_id),
  targetType: String(row.target_type) as StoredModerationReport["targetType"],
  targetId: String(row.target_id),
  reason: String(row.reason) as StoredModerationReport["reason"],
  note: row.note === null || row.note === undefined ? null : String(row.note),
  evidence: row.evidence === null || row.evidence === undefined ? null : String(row.evidence),
  createdAt: iso(row.created_at),
});

const mapCase = (row: PgRow): StoredModerationCase => ({
  id: String(row.id),
  status: String(row.status) as ModerationCaseStatus,
  version: Number(row.version),
  targetType: String(row.target_type) as ModerationTargetType,
  targetId: String(row.target_id),
  subjectId: row.subject_id === null || row.subject_id === undefined ? null : String(row.subject_id),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  closedAt: isoOrNull(row.closed_at),
});

const mapDecision = (row: PgRow): StoredModerationDecision => ({
  id: String(row.id),
  caseId: String(row.case_id),
  reviewerId: String(row.reviewer_id),
  action: String(row.action) as StoredModerationDecision["action"],
  reasonCategory: String(row.reason_category) as StoredModerationDecision["reasonCategory"],
  createdAt: iso(row.created_at),
  noticeSentAt: isoOrNull(row.notice_sent_at),
  appealDeadline: isoOrNull(row.appeal_deadline),
});

const mapAppeal = (row: PgRow): StoredModerationAppeal => ({
  id: String(row.id),
  decisionId: String(row.decision_id),
  caseId: String(row.case_id),
  subjectId: String(row.subject_id),
  status: String(row.status) as StoredModerationAppeal["status"],
  createdAt: iso(row.created_at),
  resolvedAt: isoOrNull(row.resolved_at),
  resolverId: row.resolver_id === null || row.resolver_id === undefined ? null : String(row.resolver_id),
});

const mapHold = (row: PgRow): StoredModerationHold => ({
  id: String(row.id),
  caseId: String(row.case_id),
  targetType: String(row.target_type) as ModerationTargetType,
  targetId: String(row.target_id),
  active: Number(row.active) === 1,
  createdAt: iso(row.created_at),
  releasedAt: isoOrNull(row.released_at),
});

const mapAudit = (row: PgRow): StoredModerationAuditEntry => ({
  id: String(row.id),
  actorId: String(row.actor_id),
  action: String(row.action),
  caseId: row.case_id === null || row.case_id === undefined ? null : String(row.case_id),
  createdAt: iso(row.created_at),
});

export function createPostgresModerationStore(ctx: PostgresStoreContext, options: { now?: () => number } = {}) {
  const { sql } = ctx;
  const now = options.now ?? systemClock;

  /**
   * The account that owns the target, and whether the reporter may see it.
   *
   * The check and the capture happen in one transaction, so a conversation
   * deleted between them cannot leave a report behind (ADR 0026 T02).
   */
  async function resolveTarget(
    tx: { unsafe: (text: string, values?: unknown[]) => Promise<PgRow[]> },
    input: { targetType: ModerationTargetType; targetId: string; reporterId: string },
  ): Promise<{ targetId: string; subjectId: string | null; evidence: string | null }> {
    if (input.targetType === "article") {
      const rows = await tx.unsafe(
        "SELECT id, author_id FROM articles WHERE (id::text = $1 OR slug = $1) AND status = 'published'",
        [input.targetId],
      );
      if (!rows[0]) throw new ModerationNotFoundError("The reported work was not found.");
      return { targetId: String(rows[0].id), subjectId: String(rows[0].author_id), evidence: null };
    }
    if (input.targetType === "comment") {
      const rows = await tx.unsafe(
        `SELECT c.id, c.author_id FROM article_comments c
         JOIN articles a ON a.id = c.article_id
         WHERE c.id::text = $1 AND a.status = 'published'`,
        [input.targetId],
      );
      if (!rows[0]) throw new ModerationNotFoundError("The reported comment was not found.");
      return { targetId: String(rows[0].id), subjectId: String(rows[0].author_id), evidence: null };
    }
    if (input.targetType === "profile") {
      const rows = await tx.unsafe("SELECT user_id FROM user_profiles WHERE user_id = $1", [input.targetId]);
      if (!rows[0]) throw new ModerationNotFoundError("The reported profile was not found.");
      return { targetId: String(rows[0].user_id), subjectId: String(rows[0].user_id), evidence: null };
    }
    // A message report is one message. The reporter has to be an active
    // participant, and only the selected message is copied.
    const messages = await tx.unsafe("SELECT id, body FROM messages WHERE id::text = $1", [input.targetId]);
    if (!messages[0]) throw new ModerationNotFoundError("The reported message was not found.");
    const membership = await tx.unsafe(
      `SELECT 1 AS present FROM conversation_participants
       WHERE conversation_id = (SELECT conversation_id FROM messages WHERE id::text = $1)
         AND user_id = $2 AND left_at IS NULL`,
      [input.targetId, input.reporterId],
    );
    if (!membership[0]) throw new ModerationNotFoundError("The reported message was not found.");
    return { targetId: String(messages[0].id), subjectId: null, evidence: String(messages[0].body) };
  }

  return Object.freeze({
    async createModerationReport(input: CreateModerationReportInput): Promise<CreatedModerationReport> {
      return await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          "SELECT * FROM moderation_reports WHERE reporter_id = $1 AND idempotency_key_hash = $2",
          [input.reporterId, input.idempotencyKeyHash],
        );
        if (existing[0]) {
          if (String(existing[0].request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different report.");
          }
          const caseRows = await tx.unsafe("SELECT * FROM moderation_cases WHERE id::text = $1", [existing[0].case_id]);
          return {
            report: mapReport(existing[0]),
            case: mapCase(caseRows[0]),
            duplicate: true,
          };
        }

        const target = await resolveTarget(tx, {
          targetType: input.targetType,
          targetId: input.targetId,
          reporterId: input.reporterId,
        });

        // The same actor reporting the same target for the same reason is the
        // same allegation, not a second one. This is answered before the case
        // is created, so a replay never leaves an empty case behind.
        const canonicalTargetId = target.targetId;
        const allegation = await tx.unsafe(
          `SELECT * FROM moderation_reports
           WHERE reporter_id = $1 AND target_type = $2 AND target_id = $3 AND reason = $4`,
          [input.reporterId, input.targetType, canonicalTargetId, input.reason],
        );
        if (allegation[0]) {
          const caseRows = await tx.unsafe("SELECT * FROM moderation_cases WHERE id::text = $1", [allegation[0].case_id]);
          return { report: mapReport(allegation[0]), case: mapCase(caseRows[0]), duplicate: true };
        }

        const openCases = await tx.unsafe(
          `SELECT * FROM moderation_cases
           WHERE target_type = $1 AND target_id = $2 AND status IN ('open', 'decided', 'appealed')
           LIMIT 1`,
          [input.targetType, canonicalTargetId],
        );
        let caseRow = openCases[0];
        if (!caseRow) {
          const caseId = randomUUID();
          const timestamp = now();
          await tx.unsafe(
            `INSERT INTO moderation_cases (id, status, version, target_type, target_id, subject_id, created_at, updated_at)
             VALUES ($1::text, 'open', 1, $2, $3, $4, $5, $6)`,
            [caseId, input.targetType, canonicalTargetId, target.subjectId, timestamp, timestamp],
          );
          const created = await tx.unsafe("SELECT * FROM moderation_cases WHERE id::text = $1", [caseId]);
          caseRow = created[0];
        }

        const reportId = randomUUID();
        // `ON CONFLICT DO NOTHING` rather than a caught unique violation: a
        // failed statement aborts a PostgreSQL transaction, and the answer to
        // a conflict has to be read in the same transaction.
        const inserted = await tx.unsafe(
          `INSERT INTO moderation_reports
             (id, case_id, reporter_id, target_type, target_id, reason, note, evidence, idempotency_key_hash, request_hash, created_at)
           VALUES ($1::text, $2::text, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT DO NOTHING
           RETURNING *`,
          [
            reportId, String(caseRow.id), input.reporterId, input.targetType, canonicalTargetId,
            input.reason, input.note, input.evidence ?? target.evidence,
            input.idempotencyKeyHash, input.requestHash, now(),
          ],
        );
        if (inserted[0]) {
          return { report: mapReport(inserted[0]), case: mapCase(caseRow), duplicate: false };
        }
        // Another writer filed the same allegation, or the same idempotency
        // key, between the check above and this insert.
        const raced = await tx.unsafe(
          `SELECT * FROM moderation_reports
           WHERE reporter_id = $1 AND target_type = $2 AND target_id = $3 AND reason = $4`,
          [input.reporterId, input.targetType, input.targetId, input.reason],
        );
        if (raced[0]) {
          const caseRows = await tx.unsafe("SELECT * FROM moderation_cases WHERE id::text = $1", [raced[0].case_id]);
          return { report: mapReport(raced[0]), case: mapCase(caseRows[0]), duplicate: true };
        }
        const keyed = await tx.unsafe(
          "SELECT * FROM moderation_reports WHERE reporter_id = $1 AND idempotency_key_hash = $2",
          [input.reporterId, input.idempotencyKeyHash],
        );
        if (keyed[0]) {
          if (String(keyed[0].request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different report.");
          }
          const caseRows = await tx.unsafe("SELECT * FROM moderation_cases WHERE id::text = $1", [keyed[0].case_id]);
          return { report: mapReport(keyed[0]), case: mapCase(caseRows[0]), duplicate: true };
        }
        throw new ModerationConflictError("The report could not be recorded.");
      });
    },

    async getModerationReport(input: { reportId: string; reporterId: string }) {
      const rows = await sql.unsafe(
        "SELECT * FROM moderation_reports WHERE id::text = $1 AND reporter_id = $2",
        [input.reportId, input.reporterId],
      );
      return rows[0] ? mapReport(rows[0]) : null;
    },

    async listModerationCases(input: ListModerationCasesInput) {
      const rows = input.status === null
        ? await sql.unsafe(
          "SELECT * FROM moderation_cases ORDER BY created_at ASC, id ASC LIMIT $1 OFFSET $2",
          [input.limit, input.offset],
        )
        : await sql.unsafe(
          "SELECT * FROM moderation_cases WHERE status = $1 ORDER BY created_at ASC, id ASC LIMIT $2 OFFSET $3",
          [input.status, input.limit, input.offset],
        );
      return rows.map(mapCase);
    },

    async getModerationCase(input: { caseId: string }): Promise<ModerationCaseDetail | null> {
      const caseRows = await sql.unsafe("SELECT * FROM moderation_cases WHERE id::text = $1", [input.caseId]);
      if (!caseRows[0]) return null;
      const decisionRows = await sql.unsafe(
        "SELECT * FROM moderation_decisions WHERE case_id::text = $1",
        [input.caseId],
      );
      const reportRows = await sql.unsafe(
        "SELECT * FROM moderation_reports WHERE case_id::text = $1 ORDER BY created_at ASC, id ASC",
        [input.caseId],
      );
      const appealRows = await sql.unsafe(
        "SELECT * FROM moderation_appeals WHERE case_id::text = $1 ORDER BY created_at ASC, id ASC",
        [input.caseId],
      );
      return {
        case: mapCase(caseRows[0]),
        reports: reportRows.map(mapReport),
        decision: decisionRows[0] ? mapDecision(decisionRows[0]) : null,
        appeals: appealRows.map(mapAppeal),
      };
    },

    async createModerationDecision(input: CreateModerationDecisionInput): Promise<CreatedModerationDecision> {
      return await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          "SELECT * FROM moderation_decisions WHERE reviewer_id = $1 AND idempotency_key_hash = $2",
          [input.reviewerId, input.idempotencyKeyHash],
        );
        if (existing[0]) {
          if (String(existing[0].request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different decision.");
          }
          const holdRows = await tx.unsafe(
            "SELECT * FROM moderation_holds WHERE case_id::text = $1",
            [existing[0].case_id],
          );
          return { decision: mapDecision(existing[0]), hold: holdRows[0] ? mapHold(holdRows[0]) : null };
        }

        const caseRows = await tx.unsafe(
          "SELECT * FROM moderation_cases WHERE id::text = $1 FOR UPDATE",
          [input.caseId],
        );
        if (!caseRows[0]) throw new ModerationNotFoundError("The moderation case was not found.");
        const caseRow = caseRows[0];
        if (String(caseRow.status) !== "open") {
          throw new ModerationConflictError("This case has already been decided.");
        }
        if (Number(caseRow.version) !== input.expectedVersion) {
          throw new ModerationConflictError("This case changed while it was being reviewed.");
        }

        const decisionId = randomUUID();
        const timestamp = now();
        await tx.unsafe(
          `INSERT INTO moderation_decisions
             (id, case_id, reviewer_id, action, reason_category, idempotency_key_hash, request_hash, created_at)
           VALUES ($1::text, $2::text, $3, $4, $5, $6, $7, $8)`,
          [
            decisionId, input.caseId, input.reviewerId, input.action, input.reasonCategory,
            input.idempotencyKeyHash, input.requestHash, timestamp,
          ],
        );

        let hold: StoredModerationHold | null = null;
        if (input.action === "visibility_hold") {
          const holdId = randomUUID();
          await tx.unsafe(
            `INSERT INTO moderation_holds (id, case_id, target_type, target_id, active, created_at)
             VALUES ($1::text, $2::text, $3, $4, 1, $5)`,
            [holdId, input.caseId, String(caseRow.target_type), String(caseRow.target_id), timestamp],
          );
          const holdRows = await tx.unsafe("SELECT * FROM moderation_holds WHERE id::text = $1", [holdId]);
          hold = mapHold(holdRows[0]);
        }

        await tx.unsafe(
          "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES ($1::text, $2, $3, $4::text, $5)",
          [randomUUID(), input.reviewerId, `case.decided:${input.action}`, input.caseId, timestamp],
        );

        await tx.unsafe(
          "UPDATE moderation_cases SET status = 'decided', version = version + 1, updated_at = $1 WHERE id::text = $2",
          [timestamp, input.caseId],
        );

        const decisionRows = await tx.unsafe(
          "SELECT * FROM moderation_decisions WHERE id::text = $1",
          [decisionId],
        );
        return { decision: mapDecision(decisionRows[0]), hold };
      });
    },

    async markModerationDecisionNoticed(input: { decisionId: string; noticeSentAt: string; appealDeadline: string }) {
      const rows = await sql.unsafe(
        `UPDATE moderation_decisions SET notice_sent_at = $1, appeal_deadline = $2
         WHERE id::text = $3 AND notice_sent_at IS NULL
         RETURNING *`,
        [Date.parse(input.noticeSentAt), Date.parse(input.appealDeadline), input.decisionId],
      );
      if (!rows[0]) throw new ModerationNotFoundError("The moderation decision was not found.");
      return mapDecision(rows[0]);
    },

    async getModerationDecision(input: { decisionId: string }) {
      const rows = await sql.unsafe("SELECT * FROM moderation_decisions WHERE id::text = $1", [input.decisionId]);
      return rows[0] ? mapDecision(rows[0]) : null;
    },

    async getModerationDecisionForCase(input: { caseId: string }) {
      const rows = await sql.unsafe("SELECT * FROM moderation_decisions WHERE case_id::text = $1", [input.caseId]);
      return rows[0] ? mapDecision(rows[0]) : null;
    },

    async createModerationAppeal(input: CreateModerationAppealInput): Promise<StoredModerationAppeal> {
      return await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          "SELECT * FROM moderation_appeals WHERE subject_id = $1 AND idempotency_key_hash = $2",
          [input.subjectId, input.idempotencyKeyHash],
        );
        if (existing[0]) {
          if (String(existing[0].request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different appeal.");
          }
          return mapAppeal(existing[0]);
        }

        const decisionRows = await tx.unsafe(
          "SELECT * FROM moderation_decisions WHERE id::text = $1 FOR UPDATE",
          [input.decisionId],
        );
        if (!decisionRows[0]) throw new ModerationNotFoundError("The moderation decision was not found.");
        const decision = decisionRows[0];
        if (decision.appeal_deadline === null || decision.appeal_deadline === undefined) {
          throw new ModerationConflictError("This decision has not been notified yet.");
        }
        if (Number(decision.appeal_deadline) < now()) {
          throw new ModerationConflictError("The appeal window for this decision has closed.");
        }
        const open = await tx.unsafe(
          "SELECT id FROM moderation_appeals WHERE decision_id::text = $1",
          [input.decisionId],
        );
        if (open[0]) throw new ModerationConflictError("This decision has already been appealed.");

        const appealId = randomUUID();
        const timestamp = now();
        await tx.unsafe(
          `INSERT INTO moderation_appeals
             (id, decision_id, case_id, subject_id, status, note, idempotency_key_hash, request_hash, created_at)
           VALUES ($1::text, $2::text, $3::text, $4, 'pending', $5, $6, $7, $8)`,
          [
            appealId, input.decisionId, String(decision.case_id), input.subjectId, input.note,
            input.idempotencyKeyHash, input.requestHash, timestamp,
          ],
        );
        await tx.unsafe(
          "UPDATE moderation_cases SET status = 'appealed', version = version + 1, updated_at = $1 WHERE id::text = $2",
          [timestamp, String(decision.case_id)],
        );
        const appealRows = await tx.unsafe("SELECT * FROM moderation_appeals WHERE id::text = $1", [appealId]);
        return mapAppeal(appealRows[0]);
      });
    },

    async getModerationAppeal(input: { appealId: string }) {
      const rows = await sql.unsafe("SELECT * FROM moderation_appeals WHERE id::text = $1", [input.appealId]);
      return rows[0] ? mapAppeal(rows[0]) : null;
    },

    async resolveModerationAppeal(input: ResolveModerationAppealInput): Promise<StoredModerationAppeal> {
      return await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          `SELECT * FROM moderation_appeals
           WHERE resolver_id = $1 AND idempotency_key_hash = $2 AND resolver_id IS NOT NULL`,
          [input.resolverId, input.idempotencyKeyHash],
        );
        if (existing[0]) {
          if (String(existing[0].request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different resolution.");
          }
          return mapAppeal(existing[0]);
        }

        const appealRows = await tx.unsafe(
          "SELECT * FROM moderation_appeals WHERE id::text = $1 FOR UPDATE",
          [input.appealId],
        );
        if (!appealRows[0]) throw new ModerationNotFoundError("The moderation appeal was not found.");
        const appeal = appealRows[0];
        if (String(appeal.status) !== input.expectedStatus) {
          throw new ModerationConflictError("The appeal is not in the state this resolution expects.");
        }
        if (String(appeal.status) !== "pending") {
          throw new ModerationConflictError("This appeal has already been resolved.");
        }

        const timestamp = now();
        await tx.unsafe(
          "UPDATE moderation_appeals SET status = $1, resolver_id = $2, resolved_at = $3 WHERE id::text = $4",
          [input.outcome, input.resolverId, timestamp, input.appealId],
        );
        if (input.outcome === "reversed") {
          await tx.unsafe(
            "UPDATE moderation_holds SET active = 0, released_at = $1 WHERE case_id::text = $2 AND active = 1",
            [timestamp, String(appeal.case_id)],
          );
          // A released work is left as a draft, but only when the last hold
          // on it has cleared: releasing one hold cannot override another
          // case's hold on the same work (ADR 0026 §4, Article row).
          //
          // The demotion happens here, inside the same transaction as the
          // release, because the two are one transition. If the demotion were
          // a separate write, a resolution that failed would leave the work
          // unpublished, and a release that committed before the demotion
          // would publish it for a moment.
          const targetRows = await tx.unsafe(
            "SELECT target_type, target_id FROM moderation_cases WHERE id::text = $1",
            [String(appeal.case_id)],
          );
          const target = targetRows[0];
          if (target && String(target.target_type) === "article") {
            const remaining = await tx.unsafe(
              "SELECT count(*)::text AS remaining FROM moderation_holds WHERE target_type = 'article' AND target_id = $1 AND active = 1",
              [String(target.target_id)],
            );
            if (Number(remaining[0]?.remaining ?? 0) === 0) {
              await tx.unsafe(
                `UPDATE articles SET status = 'draft', published_at = NULL, updated_at = now()
                 WHERE id::text = $1 AND status = 'published' AND deleted_at IS NULL`,
                [String(target.target_id)],
              );
            }
          }
        }
        await tx.unsafe(
          "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES ($1::text, $2, $3, $4::text, $5)",
          [randomUUID(), input.resolverId, `appeal.${input.outcome}`, String(appeal.case_id), timestamp],
        );
        await tx.unsafe(
          "UPDATE moderation_cases SET status = 'closed', closed_at = $1, version = version + 1, updated_at = $2 WHERE id::text = $3",
          [timestamp, timestamp, String(appeal.case_id)],
        );
        const updated = await tx.unsafe("SELECT * FROM moderation_appeals WHERE id::text = $1", [input.appealId]);
        return mapAppeal(updated[0]);
      });
    },

    async listActiveModerationHolds(input: { targetType: ModerationTargetType }) {
      const rows = await sql.unsafe(
        "SELECT target_id FROM moderation_holds WHERE target_type = $1 AND active = 1",
        [input.targetType],
      );
      return rows.map((row) => String(row.target_id));
    },

    async recordModerationAudit(input: RecordModerationAuditInput): Promise<StoredModerationAuditEntry> {
      const id = randomUUID();
      await sql.unsafe(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES ($1::text, $2, $3, $4::text, $5)",
        [id, input.actorId, input.action, input.caseId, now()],
      );
      const rows = await sql.unsafe("SELECT * FROM moderation_audit WHERE id::text = $1", [id]);
      return mapAudit(rows[0]);
    },

    async listModerationAudit(input: { caseId: string }) {
      const rows = await sql.unsafe(
        "SELECT * FROM moderation_audit WHERE case_id::text = $1 ORDER BY created_at ASC, id ASC",
        [input.caseId],
      );
      return rows.map(mapAudit);
    },

    async purgeExpiredModerationRecords(input: { now: string }): Promise<ModerationPurgeResult> {
      return await sql.begin(async (tx) => {
        const at = Date.parse(input.now);
        const day = 24 * 60 * 60 * 1000;
        const reports = await tx.unsafe(
          `DELETE FROM moderation_reports
           WHERE case_id IN (SELECT id FROM moderation_cases WHERE closed_at IS NOT NULL AND closed_at < $1)
           RETURNING id`,
          [at - MODERATION_EVIDENCE_RETENTION_DAYS * day],
        );
        const auditEntries = await tx.unsafe(
          "DELETE FROM moderation_audit WHERE created_at < $1 RETURNING id",
          [at - MODERATION_AUDIT_RETENTION_DAYS * day],
        );
        const holds = await tx.unsafe(
          "DELETE FROM moderation_holds WHERE active = 0 AND released_at IS NOT NULL AND released_at < $1 RETURNING id",
          [at - MODERATION_AUDIT_RETENTION_DAYS * day],
        );
        const cases = await tx.unsafe(
          `DELETE FROM moderation_cases
           WHERE status = 'closed' AND closed_at IS NOT NULL AND closed_at < $1
             AND NOT EXISTS (SELECT 1 FROM moderation_reports r WHERE r.case_id = moderation_cases.id)
           RETURNING id`,
          [at - MODERATION_AUDIT_RETENTION_DAYS * day],
        );
        return {
          reports: reports.length,
          auditEntries: auditEntries.length,
          holds: holds.length,
          cases: cases.length,
        };
      });
    },
  }) satisfies Pick<TypedPersistenceAdapterContract,
    | "createModerationReport" | "getModerationReport" | "listModerationCases" | "getModerationCase"
    | "createModerationDecision" | "markModerationDecisionNoticed" | "getModerationDecision" | "getModerationDecisionForCase"
    | "createModerationAppeal" | "getModerationAppeal" | "resolveModerationAppeal"
    | "listActiveModerationHolds" | "recordModerationAudit" | "listModerationAudit"
    | "purgeExpiredModerationRecords"
  >;
}
