/**
 * Reports, cases, decisions, holds, appeals and the audit trail (ADR 0026).
 *
 * The store owns the transitions. A decision commits with its hold and its
 * audit entry; an appeal resolution commits with the hold it releases. Nothing
 * here counts reports, and nothing here decides anything: a report only ever
 * creates a case, and a case only changes the target when an eligible reviewer
 * records a decision.
 *
 * Two things are deliberately absent.
 *
 * The provider migration journal is not written. A report's evidence is a copy
 * of somebody's words, and ADR 0026 does not want that copy to end up in an
 * append-only journal it cannot delete from. The consequence is that a
 * provider cutover cannot carry moderation history, so `db-transfer.ts`
 * refuses to run while moderation is enabled (ADR 0026 §8.2).
 *
 * Nothing is deleted by a cascade that the author did not ask for. A report
 * references its case; the case's lifecycle — decided, appealed, closed — is
 * what ends it, and the retention sweep deletes the evidence on a clock that
 * starts when the case closes.
 */
import { randomUUID } from "node:crypto";

import { IdempotencyConflictError } from "../domain/errors.ts";
import { ModerationConflictError, ModerationNotFoundError } from "../domain/errors.ts";
import {
  MODERATION_AUDIT_RETENTION_DAYS,
  MODERATION_EVIDENCE_RETENTION_DAYS,
} from "../domain/moderation.ts";
import type {
  CreateModerationAppealInput,
  CreateModerationDecisionInput,
  CreateModerationReportInput,
  CreatedModerationDecision,
  CreatedModerationReport,
  ListModerationCasesInput,
  ModerationCaseDetail,
  ModerationCaseStatus,
  ModerationPersistencePort,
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
import type { SqliteRow, SqliteRunner } from "./sqlite.ts";

/**
 * Epoch milliseconds, the one timestamp shape these tables use.
 *
 * The clock is a parameter so the appeal window and the retention sweep can
 * be tested at a known instant instead of at whatever day the test runs on.
 * The service owns the same seam, and the two must agree: the store decides
 * when an appeal window has closed, and the service decides when it opens.
 */
const systemClock = (): number => Date.now();

const iso = (value: unknown): string => new Date(Number(value)).toISOString();
const isoOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : iso(value);

const mapReport = (row: SqliteRow): StoredModerationReport => ({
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

const mapCase = (row: SqliteRow): StoredModerationCase => ({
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

const mapDecision = (row: SqliteRow): StoredModerationDecision => ({
  id: String(row.id),
  caseId: String(row.case_id),
  reviewerId: String(row.reviewer_id),
  action: String(row.action) as StoredModerationDecision["action"],
  reasonCategory: String(row.reason_category) as StoredModerationDecision["reasonCategory"],
  createdAt: iso(row.created_at),
  noticeSentAt: isoOrNull(row.notice_sent_at),
  appealDeadline: isoOrNull(row.appeal_deadline),
});

const mapAppeal = (row: SqliteRow): StoredModerationAppeal => ({
  id: String(row.id),
  decisionId: String(row.decision_id),
  caseId: String(row.case_id),
  subjectId: String(row.subject_id),
  status: String(row.status) as StoredModerationAppeal["status"],
  createdAt: iso(row.created_at),
  resolvedAt: isoOrNull(row.resolved_at),
  resolverId: row.resolver_id === null || row.resolver_id === undefined ? null : String(row.resolver_id),
});

const mapHold = (row: SqliteRow): StoredModerationHold => ({
  id: String(row.id),
  caseId: String(row.case_id),
  targetType: String(row.target_type) as ModerationTargetType,
  targetId: String(row.target_id),
  active: Number(row.active) === 1,
  createdAt: iso(row.created_at),
  releasedAt: isoOrNull(row.released_at),
});

const mapAudit = (row: SqliteRow): StoredModerationAuditEntry => ({
  id: String(row.id),
  actorId: String(row.actor_id),
  action: String(row.action),
  caseId: row.case_id === null || row.case_id === undefined ? null : String(row.case_id),
  createdAt: iso(row.created_at),
});

export function createSqliteModerationStore(db: SqliteRunner, options: { now?: () => number } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.exec !== "function") {
    throw new TypeError("A node:sqlite DatabaseSync connection is required.");
  }
  const now = options.now ?? systemClock;
  const run = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...params);
  const get = (sql: string, ...params: unknown[]) => db.prepare(sql).get(...params);
  const all = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params);

  const transaction = <T,>(fn: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); db.exec("COMMIT"); return result; }
    catch (error) { try { db.exec("ROLLBACK"); } catch { /* the transaction is already gone */ } throw error; }
  };

  /**
   * The account that owns the target, and whether the reporter may see it.
   *
   * A report is only accepted for a target the reporter can currently read,
   * and the check happens in the same transaction as the capture: a
   * conversation that is deleted between the check and the write must not
   * leave a report behind (ADR 0026 T02).
   */
  function resolveTarget(input: {
    targetType: ModerationTargetType;
    targetId: string;
    reporterId: string;
  }): { targetId: string; subjectId: string | null; evidence: string | null } {
    if (input.targetType === "article") {
      const row = get(
        "SELECT id, author_id FROM articles WHERE (id = ? OR slug = ?) AND status = 'published'",
        input.targetId,
        input.targetId,
      );
      if (!row) throw new ModerationNotFoundError("The reported work was not found.");
      return { targetId: String(row.id), subjectId: String(row.author_id), evidence: null };
    }
    if (input.targetType === "comment") {
      const row = get(
        "SELECT c.id, c.author_id FROM article_comments c JOIN articles a ON a.id = c.article_id WHERE c.id = ? AND a.status = 'published'",
        input.targetId,
      );
      if (!row) throw new ModerationNotFoundError("The reported comment was not found.");
      return { targetId: String(row.id), subjectId: String(row.author_id), evidence: null };
    }
    if (input.targetType === "profile") {
      const row = get("SELECT user_id FROM user_profiles WHERE user_id = ?", input.targetId);
      if (!row) throw new ModerationNotFoundError("The reported profile was not found.");
      return { targetId: String(row.user_id), subjectId: String(row.user_id), evidence: null };
    }
    // A message report is one message, not a conversation. The reporter has to
    // be an active participant, and only the selected message is copied: the
    // rest of the thread is not captured and the reviewer does not get it.
    const message = get(
      "SELECT m.id, m.body FROM messages m WHERE m.id = ?",
      input.targetId,
    );
    if (!message) throw new ModerationNotFoundError("The reported message was not found.");
    const membership = get(
      "SELECT 1 AS present FROM conversation_participants WHERE conversation_id = (SELECT conversation_id FROM messages WHERE id = ?) AND user_id = ? AND left_at IS NULL",
      input.targetId,
      input.reporterId,
    );
    if (!membership) throw new ModerationNotFoundError("The reported message was not found.");
    return { targetId: String(message.id), subjectId: null, evidence: String(message.body) };
  }

  const store = {
    /**
     * File one report, or return the one already filed for the same actor,
     * target and reason.
     *
     * The idempotency key is actor-scoped and hashed. A retry with the same
     * key and the same intent returns the first report; a retry with the same
     * key and a different intent is a conflict, not an overwrite.
     */
    createModerationReport(input: CreateModerationReportInput): CreatedModerationReport {
      return transaction(() => {
        const existing = get(
          "SELECT * FROM moderation_reports WHERE reporter_id = ? AND idempotency_key_hash = ?",
          input.reporterId,
          input.idempotencyKeyHash,
        );
        if (existing) {
          if (String(existing.request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different report.");
          }
          const caseRow = get("SELECT * FROM moderation_cases WHERE id = ?", existing.case_id);
          return {
            report: mapReport(existing),
            case: mapCase(caseRow as SqliteRow),
            duplicate: true,
          };
        }

        const target = resolveTarget({
          targetType: input.targetType,
          targetId: input.targetId,
          reporterId: input.reporterId,
        });

        // The same actor reporting the same target for the same reason is the
        // same allegation, not a second one. This is answered before the case
        // is created, so a replay never leaves an empty case behind.
        const canonicalTargetId = target.targetId;
        const allegation = get(
          "SELECT * FROM moderation_reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND reason = ?",
          input.reporterId,
          input.targetType,
          canonicalTargetId,
          input.reason,
        );
        if (allegation) {
          const caseRow = get("SELECT * FROM moderation_cases WHERE id = ?", allegation.case_id);
          return {
            report: mapReport(allegation),
            case: mapCase(caseRow as SqliteRow),
            duplicate: true,
          };
        }

        // One open case per target. A closed case does not block a later
        // report: the same content can be reported again after it was dealt
        // with, and the new report starts a new case.
        let caseRow = get(
          "SELECT * FROM moderation_cases WHERE target_type = ? AND target_id = ? AND status IN ('open', 'decided', 'appealed')",
          input.targetType,
          input.targetId,
        );
        if (!caseRow) {
          const caseId = randomUUID();
          const timestamp = now();
          run(
            "INSERT INTO moderation_cases (id, status, version, target_type, target_id, subject_id, created_at, updated_at) VALUES (?, 'open', 1, ?, ?, ?, ?, ?)",
            caseId,
            input.targetType,
            input.targetId,
            target.subjectId,
            timestamp,
            timestamp,
          );
          caseRow = get("SELECT * FROM moderation_cases WHERE id = ?", caseId);
        }

        const reportId = randomUUID();
        run(
          "INSERT INTO moderation_reports (id, case_id, reporter_id, target_type, target_id, reason, note, evidence, idempotency_key_hash, request_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          reportId,
          String(caseRow?.id),
          input.reporterId,
          input.targetType,
          input.targetId,
          input.reason,
          input.note,
          input.evidence ?? target.evidence,
          input.idempotencyKeyHash,
          input.requestHash,
          now(),
        );
        const report = get("SELECT * FROM moderation_reports WHERE id = ?", reportId);
        return {
          report: mapReport(report as SqliteRow),
          case: mapCase(caseRow as SqliteRow),
          duplicate: false,
        };
      });
    },

    getModerationReport(input: { reportId: string; reporterId: string }) {
      const row = get(
        "SELECT * FROM moderation_reports WHERE id = ? AND reporter_id = ?",
        input.reportId,
        input.reporterId,
      );
      return row ? mapReport(row) : null;
    },

    /** The queue, oldest first: the case that waited longest comes first. */
    listModerationCases(input: ListModerationCasesInput) {
      const rows = input.status === null
        ? all(
          "SELECT * FROM moderation_cases ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?",
          input.limit,
          input.offset,
        )
        : all(
          "SELECT * FROM moderation_cases WHERE status = ? ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?",
          input.status,
          input.limit,
          input.offset,
        );
      return rows.map(mapCase);
    },

    getModerationCase(input: { caseId: string }): ModerationCaseDetail | null {
      const caseRow = get("SELECT * FROM moderation_cases WHERE id = ?", input.caseId);
      if (!caseRow) return null;
      const decisionRow = get("SELECT * FROM moderation_decisions WHERE case_id = ?", input.caseId);
      return {
        case: mapCase(caseRow),
        reports: all("SELECT * FROM moderation_reports WHERE case_id = ? ORDER BY created_at ASC, id ASC", input.caseId).map(mapReport),
        decision: decisionRow ? mapDecision(decisionRow) : null,
        appeals: all("SELECT * FROM moderation_appeals WHERE case_id = ? ORDER BY created_at ASC, id ASC", input.caseId).map(mapAppeal),
      };
    },

    /**
     * Commit a decision with its hold and its audit entry.
     *
     * The version check is what makes two reviewers racing on one case safe:
     * the first commit wins and the second is refused, rather than the second
     * silently overwriting the first (ADR 0026 T09).
     */
    createModerationDecision(input: CreateModerationDecisionInput): CreatedModerationDecision {
      return transaction(() => {
        const existing = get(
          "SELECT * FROM moderation_decisions WHERE reviewer_id = ? AND idempotency_key_hash = ?",
          input.reviewerId,
          input.idempotencyKeyHash,
        );
        if (existing) {
          if (String(existing.request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different decision.");
          }
          const holdRow = get("SELECT * FROM moderation_holds WHERE case_id = ?", existing.case_id);
          return {
            decision: mapDecision(existing),
            hold: holdRow ? mapHold(holdRow) : null,
          };
        }

        const caseRow = get("SELECT * FROM moderation_cases WHERE id = ?", input.caseId);
        if (!caseRow) throw new ModerationNotFoundError("The moderation case was not found.");
        if (String(caseRow.status) !== "open") {
          throw new ModerationConflictError("This case has already been decided.");
        }
        if (Number(caseRow.version) !== input.expectedVersion) {
          throw new ModerationConflictError("This case changed while it was being reviewed.");
        }

        const decisionId = randomUUID();
        const timestamp = now();
        run(
          "INSERT INTO moderation_decisions (id, case_id, reviewer_id, action, reason_category, idempotency_key_hash, request_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          decisionId,
          input.caseId,
          input.reviewerId,
          input.action,
          input.reasonCategory,
          input.idempotencyKeyHash,
          input.requestHash,
          timestamp,
        );

        let hold: StoredModerationHold | null = null;
        if (input.action === "visibility_hold") {
          const holdId = randomUUID();
          run(
            "INSERT INTO moderation_holds (id, case_id, target_type, target_id, active, created_at) VALUES (?, ?, ?, ?, 1, ?)",
            holdId,
            input.caseId,
            String(caseRow.target_type),
            String(caseRow.target_id),
            timestamp,
          );
          hold = mapHold(get("SELECT * FROM moderation_holds WHERE id = ?", holdId) as SqliteRow);
        }

        run(
          "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES (?, ?, ?, ?, ?)",
          randomUUID(),
          input.reviewerId,
          `case.decided:${input.action}`,
          input.caseId,
          timestamp,
        );

        run(
          "UPDATE moderation_cases SET status = 'decided', version = version + 1, updated_at = ? WHERE id = ?",
          timestamp,
          input.caseId,
        );

        return {
          decision: mapDecision(get("SELECT * FROM moderation_decisions WHERE id = ?", decisionId) as SqliteRow),
          hold,
        };
      });
    },

    /**
     * Record that the subject was notified and start the appeal clock.
     *
     * The deadline is written here, not with the decision: a notice that
     * failed must not burn the subject's appeal window (ADR 0026 T10).
     */
    markModerationDecisionNoticed(input: { decisionId: string; noticeSentAt: string; appealDeadline: string }) {
      const result = run(
        "UPDATE moderation_decisions SET notice_sent_at = ?, appeal_deadline = ? WHERE id = ? AND notice_sent_at IS NULL",
        Date.parse(input.noticeSentAt),
        Date.parse(input.appealDeadline),
        input.decisionId,
      );
      if (!result.changes) throw new ModerationNotFoundError("The moderation decision was not found.");
      return mapDecision(get("SELECT * FROM moderation_decisions WHERE id = ?", input.decisionId) as SqliteRow);
    },

    getModerationDecision(input: { decisionId: string }) {
      const row = get("SELECT * FROM moderation_decisions WHERE id = ?", input.decisionId);
      return row ? mapDecision(row) : null;
    },

    getModerationDecisionForCase(input: { caseId: string }) {
      const row = get("SELECT * FROM moderation_decisions WHERE case_id = ?", input.caseId);
      return row ? mapDecision(row) : null;
    },

    /** Open an appeal against a decision the subject was told about. */
    createModerationAppeal(input: CreateModerationAppealInput): StoredModerationAppeal {
      return transaction(() => {
        const existing = get(
          "SELECT * FROM moderation_appeals WHERE subject_id = ? AND idempotency_key_hash = ?",
          input.subjectId,
          input.idempotencyKeyHash,
        );
        if (existing) {
          if (String(existing.request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different appeal.");
          }
          return mapAppeal(existing);
        }

        const decision = get("SELECT * FROM moderation_decisions WHERE id = ?", input.decisionId);
        if (!decision) throw new ModerationNotFoundError("The moderation decision was not found.");
        if (decision.appeal_deadline === null || decision.appeal_deadline === undefined) {
          throw new ModerationConflictError("This decision has not been notified yet.");
        }
        if (Number(decision.appeal_deadline) < now()) {
          throw new ModerationConflictError("The appeal window for this decision has closed.");
        }
        const open = get("SELECT id FROM moderation_appeals WHERE decision_id = ?", input.decisionId);
        if (open) throw new ModerationConflictError("This decision has already been appealed.");

        const appealId = randomUUID();
        const timestamp = now();
        run(
          "INSERT INTO moderation_appeals (id, decision_id, case_id, subject_id, status, note, idempotency_key_hash, request_hash, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)",
          appealId,
          input.decisionId,
          String(decision.case_id),
          input.subjectId,
          input.note,
          input.idempotencyKeyHash,
          input.requestHash,
          timestamp,
        );
        run(
          "UPDATE moderation_cases SET status = 'appealed', version = version + 1, updated_at = ? WHERE id = ?",
          timestamp,
          String(decision.case_id),
        );
        return mapAppeal(get("SELECT * FROM moderation_appeals WHERE id = ?", appealId) as SqliteRow);
      });
    },

    getModerationAppeal(input: { appealId: string }) {
      const row = get("SELECT * FROM moderation_appeals WHERE id = ?", input.appealId);
      return row ? mapAppeal(row) : null;
    },

    /**
     * Resolve an appeal with the hold it releases and the audit entry.
     *
     * `reversed` releases exactly the hold this case created. A reversal never
     * touches another case's hold, and it never restores anything that was
     * deleted — a hold is a visibility change, and undoing it is making the
     * content visible again (ADR 0026 T08).
     */
    resolveModerationAppeal(input: ResolveModerationAppealInput): StoredModerationAppeal {
      return transaction(() => {
        const existing = get(
          "SELECT * FROM moderation_appeals WHERE resolver_id = ? AND idempotency_key_hash = ? AND resolver_id IS NOT NULL",
          input.resolverId,
          input.idempotencyKeyHash,
        );
        if (existing) {
          if (String(existing.request_hash) !== input.requestHash) {
            throw new IdempotencyConflictError("The idempotency key was already used for a different resolution.");
          }
          return mapAppeal(existing);
        }

        const appeal = get("SELECT * FROM moderation_appeals WHERE id = ?", input.appealId);
        if (!appeal) throw new ModerationNotFoundError("The moderation appeal was not found.");
        if (String(appeal.status) !== input.expectedStatus) {
          throw new ModerationConflictError("The appeal is not in the state this resolution expects.");
        }
        if (String(appeal.status) !== "pending") {
          throw new ModerationConflictError("This appeal has already been resolved.");
        }

        const timestamp = now();
        run(
          "UPDATE moderation_appeals SET status = ?, resolver_id = ?, resolved_at = ? WHERE id = ?",
          input.outcome,
          input.resolverId,
          timestamp,
          input.appealId,
        );
        if (input.outcome === "reversed") {
          run(
            "UPDATE moderation_holds SET active = 0, released_at = ? WHERE case_id = ? AND active = 1",
            timestamp,
            String(appeal.case_id),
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
          const target = get(
            "SELECT target_type, target_id FROM moderation_cases WHERE id = ?",
            String(appeal.case_id),
          );
          if (target && String(target.target_type) === "article") {
            const remaining = get(
              "SELECT count(*) AS remaining FROM moderation_holds WHERE target_type = 'article' AND target_id = ? AND active = 1",
              String(target.target_id),
            );
            if (Number(remaining?.remaining ?? 0) === 0) {
              run(
                "UPDATE articles SET status = 'draft', published_at = NULL, updated_at = ? WHERE id = ? AND status = 'published' AND deleted_at IS NULL",
                iso(timestamp),
                String(target.target_id),
              );
            }
          }
        }
        run(
          "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES (?, ?, ?, ?, ?)",
          randomUUID(),
          input.resolverId,
          `appeal.${input.outcome}`,
          String(appeal.case_id),
          timestamp,
        );
        run(
          "UPDATE moderation_cases SET status = 'closed', closed_at = ?, version = version + 1, updated_at = ? WHERE id = ?",
          timestamp,
          timestamp,
          String(appeal.case_id),
        );
        return mapAppeal(get("SELECT * FROM moderation_appeals WHERE id = ?", input.appealId) as SqliteRow);
      });
    },

    /**
     * The ids of every target under an active hold of one kind.
     *
     * This is the predicate every public read intersects with. It is a
     * separate call rather than a join so the answer costs one indexed query,
     * and so a disabled instance never pays for it at all.
     */
    listActiveModerationHolds(input: { targetType: ModerationTargetType }) {
      return all(
        "SELECT target_id FROM moderation_holds WHERE target_type = ? AND active = 1",
        input.targetType,
      ).map((row) => String(row.target_id));
    },

    recordModerationAudit(input: RecordModerationAuditInput): StoredModerationAuditEntry {
      const id = randomUUID();
      run(
        "INSERT INTO moderation_audit (id, actor_id, action, case_id, created_at) VALUES (?, ?, ?, ?, ?)",
        id,
        input.actorId,
        input.action,
        input.caseId,
        now(),
      );
      return mapAudit(get("SELECT * FROM moderation_audit WHERE id = ?", id) as SqliteRow);
    },

    listModerationAudit(input: { caseId: string }) {
      return all(
        "SELECT * FROM moderation_audit WHERE case_id = ? ORDER BY created_at ASC, id ASC",
        input.caseId,
      ).map(mapAudit);
    },

    /**
     * Delete the evidence and the audit rows that have outlived their clocks.
     *
     * The evidence goes 90 days after the case closed; the minimal audit
     * record a year after that. The counts come back so the operator can see
     * what the sweep did — a retention clock nobody checks is a clock that
     * does not run.
     */
    purgeExpiredModerationRecords(input: { now: string }): ModerationPurgeResult {
      return transaction(() => {
        const at = Date.parse(input.now);
        const day = 24 * 60 * 60 * 1000;
        const reports = run(
          "DELETE FROM moderation_reports WHERE case_id IN (SELECT id FROM moderation_cases WHERE closed_at IS NOT NULL AND closed_at < ?)",
          at - MODERATION_EVIDENCE_RETENTION_DAYS * day,
        ).changes;
        const auditEntries = run("DELETE FROM moderation_audit WHERE created_at < ?", at - MODERATION_AUDIT_RETENTION_DAYS * day).changes;
        const holds = run(
          "DELETE FROM moderation_holds WHERE active = 0 AND released_at IS NOT NULL AND released_at < ?",
          at - MODERATION_AUDIT_RETENTION_DAYS * day,
        ).changes;
        const cases = run(
          "DELETE FROM moderation_cases WHERE status = 'closed' AND closed_at IS NOT NULL AND closed_at < ? AND NOT EXISTS (SELECT 1 FROM moderation_reports r WHERE r.case_id = moderation_cases.id)",
          at - MODERATION_AUDIT_RETENTION_DAYS * day,
        ).changes;
        return {
          reports: Number(reports),
          auditEntries: Number(auditEntries),
          holds: Number(holds),
          cases: Number(cases),
        };
      });
    },
  } satisfies Pick<TypedPersistenceAdapterContract,
    | "createModerationReport" | "getModerationReport" | "listModerationCases" | "getModerationCase"
    | "createModerationDecision" | "markModerationDecisionNoticed" | "getModerationDecision" | "getModerationDecisionForCase"
    | "createModerationAppeal" | "getModerationAppeal" | "resolveModerationAppeal"
    | "listActiveModerationHolds" | "recordModerationAudit" | "listModerationAudit"
    | "purgeExpiredModerationRecords"
  >;

  return store;
}

export type SqliteModerationStore = ReturnType<typeof createSqliteModerationStore>;
export type { ModerationPersistencePort };
