/**
 * Durable Editorial Submissions, Double-Blind Peer Review & Serialization Store
 * (SQLite & PostgreSQL).
 *
 * Implements persistence for migration `0049_editorial_submissions_desk.sql`
 * (PostgreSQL) and `sqlite/0035_editorial_submissions_desk.sql` (SQLite):
 * - Idempotent manuscript intake with persisted PII-redacted blind packets
 * - COI-safe blind reader assignments
 * - Round-scoped 5-dimension peer review ballots
 * - Immutable per-submission audit trail
 * - Publication-scoped serialized work release plans
 */

import type { PgDatabase, PgRow } from './postgres-driver.ts';
import { isoDate, isoDateOrNull, type SqliteRow, type SqliteRunner } from './sqlite.ts';

export type PersistedSubmissionStatus =
  | 'received'
  | 'under_review'
  | 'revision_requested'
  | 'accepted'
  | 'declined'
  | 'withdrawn';

export type PersistedReaderRole =
  | 'first_reader'
  | 'genre_editor'
  | 'managing_editor'
  | 'guest_critic';

export type PersistedBallotVote = 'strong_yes' | 'yes' | 'neutral' | 'no' | 'strong_no';

export type PersistedAuditAction =
  | 'submitted'
  | 'readers_assigned'
  | 'ballot_recorded'
  | 'decision_recorded'
  | 'revision_submitted'
  | 'withdrawn';

export type PersistedSubmissionLanguage = 'zh-CN' | 'zh-TW' | 'en';
export type PersistedSerialCadence = 'weekly' | 'biweekly' | 'monthly';
export type PersistedChapterAccessTier = 'public' | 'subscriber_early' | 'member_only';

export interface PersistedSubmissionAssignment {
  readonly id: string;
  readonly submissionId: string;
  readonly publicationId: string;
  readonly readerUserId: string;
  readonly readerRole: PersistedReaderRole;
  readonly readerAffiliation: string;
  readonly assignedBy: string;
  readonly assignedAtIso: string;
}

export interface PersistedSubmissionBallot {
  readonly id: string;
  readonly submissionId: string;
  readonly publicationId: string;
  readonly readerUserId: string;
  readonly readerRole: PersistedReaderRole;
  readonly revisionRound: number;
  readonly voice: number;
  readonly structure: number;
  readonly originality: number;
  readonly craft: number;
  readonly thematicFit: number;
  readonly vote: PersistedBallotVote;
  readonly confidentialNote: string;
  readonly authorFeedback: string;
  readonly submittedAtIso: string;
  readonly updatedAtIso: string;
}

export interface PersistedSubmissionAuditEntry {
  readonly id: string;
  readonly submissionId: string;
  readonly publicationId: string;
  readonly actorUserId: string;
  readonly action: PersistedAuditAction;
  readonly summary: string;
  readonly createdAtIso: string;
}

export interface PersistedSubmissionRecord {
  readonly id: string;
  readonly publicationId: string;
  readonly blindToken: string;
  readonly idempotencyKey: string;
  readonly authorUserId: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly authorHandle: string;
  readonly authorAffiliation: string;
  readonly title: string;
  readonly bodyText: string;
  readonly redactedBodyText: string;
  readonly redactionCount: number;
  readonly genre: string;
  readonly wordCount: number;
  readonly language: PersistedSubmissionLanguage;
  readonly simultaneousSubmission: boolean;
  readonly status: PersistedSubmissionStatus;
  readonly revisionRound: number;
  readonly requiredReaders: number;
  readonly decisionNote: string | null;
  readonly submittedAtIso: string;
  readonly updatedAtIso: string;
  readonly decidedAtIso: string | null;
  readonly assignments: readonly PersistedSubmissionAssignment[];
  readonly ballots: readonly PersistedSubmissionBallot[];
  readonly auditLogs: readonly PersistedSubmissionAuditEntry[];
}

export interface PersistedSerialChapter {
  readonly chapterNumber: number;
  readonly slug: string;
  readonly title: string;
  readonly wordCount: number;
  readonly language: PersistedSubmissionLanguage;
  readonly accessTier: PersistedChapterAccessTier;
  readonly summary: string;
  readonly readyForRelease: boolean;
}

export interface PersistedSerializationPlan {
  readonly id: string;
  readonly publicationId: string;
  readonly ownerUserId: string;
  readonly seriesSlug: string;
  readonly seriesTitle: string;
  readonly authorName: string;
  readonly cadence: PersistedSerialCadence;
  readonly launchDateIso: string;
  readonly chapters: readonly PersistedSerialChapter[];
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface CreateSubmissionInput {
  readonly id: string;
  readonly publicationId: string;
  readonly blindToken: string;
  readonly idempotencyKey: string;
  readonly authorUserId: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly authorHandle: string;
  readonly authorAffiliation: string;
  readonly title: string;
  readonly bodyText: string;
  readonly redactedBodyText: string;
  readonly redactionCount: number;
  readonly genre: string;
  readonly wordCount: number;
  readonly language: PersistedSubmissionLanguage;
  readonly simultaneousSubmission: boolean;
  readonly requiredReaders: number;
  readonly auditId: string;
  readonly auditSummary: string;
  readonly nowIso: string;
}

export interface CreateSubmissionResult {
  readonly submission: PersistedSubmissionRecord;
  readonly replayed: boolean;
}

export interface AssignReadersInput {
  readonly submissionId: string;
  readonly publicationId: string;
  readonly actorUserId: string;
  readonly assignments: readonly {
    readonly id: string;
    readonly readerUserId: string;
    readonly readerRole: PersistedReaderRole;
    readonly readerAffiliation: string;
  }[];
  readonly auditId: string;
  readonly auditSummary: string;
  readonly nowIso: string;
}

export interface UpsertBallotInput {
  readonly id: string;
  readonly submissionId: string;
  readonly publicationId: string;
  readonly readerUserId: string;
  readonly readerRole: PersistedReaderRole;
  readonly revisionRound: number;
  readonly voice: number;
  readonly structure: number;
  readonly originality: number;
  readonly craft: number;
  readonly thematicFit: number;
  readonly vote: PersistedBallotVote;
  readonly confidentialNote: string;
  readonly authorFeedback: string;
  readonly auditId: string;
  readonly auditSummary: string;
  readonly nowIso: string;
}

export interface RecordDecisionInput {
  readonly submissionId: string;
  readonly publicationId: string;
  readonly actorUserId: string;
  readonly decision: 'accepted' | 'revision_requested' | 'declined';
  readonly decisionNote: string;
  readonly auditId: string;
  readonly auditSummary: string;
  readonly nowIso: string;
}

export interface SubmitRevisionInput {
  readonly submissionId: string;
  readonly publicationId: string;
  readonly actorUserId: string;
  readonly title: string;
  readonly bodyText: string;
  readonly redactedBodyText: string;
  readonly redactionCount: number;
  readonly wordCount: number;
  readonly auditId: string;
  readonly auditSummary: string;
  readonly nowIso: string;
}

export interface WithdrawSubmissionInput {
  readonly submissionId: string;
  readonly publicationId: string;
  readonly actorUserId: string;
  readonly auditId: string;
  readonly auditSummary: string;
  readonly nowIso: string;
}

export interface UpsertSerializationPlanInput {
  readonly id: string;
  readonly publicationId: string;
  readonly ownerUserId: string;
  readonly seriesSlug: string;
  readonly seriesTitle: string;
  readonly authorName: string;
  readonly cadence: PersistedSerialCadence;
  readonly launchDateIso: string;
  readonly chapters: readonly PersistedSerialChapter[];
  readonly nowIso: string;
}

export interface SubmissionsStore {
  getPublicationOwner(publicationId: string): Promise<string | null>;
  ensureDefaultPublicationForUser(input: {
    readonly publicationId: string;
    readonly ownerUserId: string;
    readonly title: string;
    readonly nowIso: string;
  }): Promise<{ readonly id: string; readonly ownerUserId: string; readonly title: string }>;
  listPublicationsForUser(ownerUserId: string): Promise<readonly { readonly id: string; readonly title: string }[]>;
  createSubmission(input: CreateSubmissionInput): Promise<CreateSubmissionResult>;
  getSubmissionById(submissionId: string): Promise<PersistedSubmissionRecord | null>;
  listSubmissionsForPublication(
    publicationId: string,
    options?: { readonly status?: PersistedSubmissionStatus; readonly limit?: number },
  ): Promise<readonly PersistedSubmissionRecord[]>;
  listSubmissionsForAuthor(
    authorUserId: string,
    options?: { readonly limit?: number },
  ): Promise<readonly PersistedSubmissionRecord[]>;
  listSubmissionsForReader(
    readerUserId: string,
    options?: { readonly limit?: number },
  ): Promise<readonly PersistedSubmissionRecord[]>;
  assignReaders(input: AssignReadersInput): Promise<PersistedSubmissionRecord | null>;
  upsertBallot(input: UpsertBallotInput): Promise<PersistedSubmissionRecord | null>;
  recordDecision(input: RecordDecisionInput): Promise<PersistedSubmissionRecord | null>;
  submitRevision(input: SubmitRevisionInput): Promise<PersistedSubmissionRecord | null>;
  withdrawSubmission(input: WithdrawSubmissionInput): Promise<PersistedSubmissionRecord | null>;
  listSerializationPlans(publicationId: string): Promise<readonly PersistedSerializationPlan[]>;
  getSerializationPlanById(planId: string): Promise<PersistedSerializationPlan | null>;
  upsertSerializationPlan(input: UpsertSerializationPlanInput): Promise<PersistedSerializationPlan>;
  deleteSerializationPlan(publicationId: string, planId: string): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Row mappers
// ---------------------------------------------------------------------------

function str(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function num(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function bool(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  return val === 'true' || val === '1';
}

function parseChaptersJson(raw: unknown): readonly PersistedSerialChapter[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: PersistedSerialChapter[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const accessTier =
        obj.accessTier === 'subscriber_early' || obj.accessTier === 'member_only'
          ? obj.accessTier
          : 'public';
      const language =
        obj.language === 'zh-TW' || obj.language === 'en' ? obj.language : 'zh-CN';
      result.push({
        chapterNumber: Math.max(1, Math.trunc(num(obj.chapterNumber, result.length + 1))),
        slug: str(obj.slug, `chapter-${result.length + 1}`),
        title: str(obj.title, `Chapter ${result.length + 1}`),
        wordCount: Math.max(1, Math.trunc(num(obj.wordCount, 1000))),
        language,
        accessTier,
        summary: str(obj.summary, ''),
        readyForRelease: Boolean(obj.readyForRelease),
      });
    }
    return result;
  } catch {
    return [];
  }
}

function mapAssignment(row: SqliteRow | PgRow): PersistedSubmissionAssignment {
  return {
    id: str(row.id),
    submissionId: str(row.submission_id),
    publicationId: str(row.publication_id),
    readerUserId: str(row.reader_user_id),
    readerRole: str(row.reader_role, 'first_reader') as PersistedReaderRole,
    readerAffiliation: str(row.reader_affiliation),
    assignedBy: str(row.assigned_by),
    assignedAtIso: isoDate(row.assigned_at),
  };
}

function mapBallot(row: SqliteRow | PgRow): PersistedSubmissionBallot {
  return {
    id: str(row.id),
    submissionId: str(row.submission_id),
    publicationId: str(row.publication_id),
    readerUserId: str(row.reader_user_id),
    readerRole: str(row.reader_role, 'first_reader') as PersistedReaderRole,
    revisionRound: num(row.revision_round, 1),
    voice: num(row.voice, 3),
    structure: num(row.structure, 3),
    originality: num(row.originality, 3),
    craft: num(row.craft, 3),
    thematicFit: num(row.thematic_fit, 3),
    vote: str(row.vote, 'neutral') as PersistedBallotVote,
    confidentialNote: str(row.confidential_note),
    authorFeedback: str(row.author_feedback),
    submittedAtIso: isoDate(row.submitted_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapAuditEntry(row: SqliteRow | PgRow): PersistedSubmissionAuditEntry {
  return {
    id: str(row.id),
    submissionId: str(row.submission_id),
    publicationId: str(row.publication_id),
    actorUserId: str(row.actor_user_id),
    action: str(row.action, 'submitted') as PersistedAuditAction,
    summary: str(row.summary),
    createdAtIso: isoDate(row.created_at),
  };
}

function mapSubmissionBase(
  row: SqliteRow | PgRow,
  assignments: readonly PersistedSubmissionAssignment[],
  ballots: readonly PersistedSubmissionBallot[],
  auditLogs: readonly PersistedSubmissionAuditEntry[],
): PersistedSubmissionRecord {
  return {
    id: str(row.id),
    publicationId: str(row.publication_id),
    blindToken: str(row.blind_token),
    idempotencyKey: str(row.idempotency_key),
    authorUserId: str(row.author_user_id),
    authorName: str(row.author_name),
    authorEmail: str(row.author_email),
    authorHandle: str(row.author_handle),
    authorAffiliation: str(row.author_affiliation),
    title: str(row.title),
    bodyText: str(row.body_text),
    redactedBodyText: str(row.redacted_body_text),
    redactionCount: num(row.redaction_count, 0),
    genre: str(row.genre),
    wordCount: num(row.word_count, 1),
    language: str(row.language, 'zh-CN') as PersistedSubmissionLanguage,
    simultaneousSubmission: bool(row.simultaneous_submission),
    status: str(row.status, 'received') as PersistedSubmissionStatus,
    revisionRound: num(row.revision_round, 1),
    requiredReaders: num(row.required_readers, 2),
    decisionNote: row.decision_note === null || row.decision_note === undefined ? null : str(row.decision_note),
    submittedAtIso: isoDate(row.submitted_at),
    updatedAtIso: isoDate(row.updated_at),
    decidedAtIso: isoDateOrNull(row.decided_at),
    assignments,
    ballots,
    auditLogs,
  };
}

function mapSerializationPlan(row: SqliteRow | PgRow): PersistedSerializationPlan {
  return {
    id: str(row.id),
    publicationId: str(row.publication_id),
    ownerUserId: str(row.owner_user_id),
    seriesSlug: str(row.series_slug),
    seriesTitle: str(row.series_title),
    authorName: str(row.author_name),
    cadence: str(row.cadence, 'weekly') as PersistedSerialCadence,
    launchDateIso: str(row.launch_date_iso),
    chapters: parseChaptersJson(row.chapters_json),
    createdAtIso: isoDate(row.created_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// SQLite Implementation
// ---------------------------------------------------------------------------

export function createSqliteSubmissionsStore(db: SqliteRunner): SubmissionsStore {
  const hydrateSubmissions = (rows: readonly SqliteRow[]): readonly PersistedSubmissionRecord[] => {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => str(r.id));
    const placeholders = ids.map(() => '?').join(', ');

    const assignmentRows = db
      .prepare(
        `SELECT * FROM editorial_submission_assignments
         WHERE submission_id IN (${placeholders})
         ORDER BY assigned_at ASC, id ASC`,
      )
      .all(...ids);

    const ballotRows = db
      .prepare(
        `SELECT * FROM editorial_submission_ballots
         WHERE submission_id IN (${placeholders})
         ORDER BY revision_round ASC, submitted_at ASC, id ASC`,
      )
      .all(...ids);

    const auditRows = db
      .prepare(
        `SELECT * FROM editorial_submission_audit_logs
         WHERE submission_id IN (${placeholders})
         ORDER BY created_at ASC, id ASC`,
      )
      .all(...ids);

    const assignMap = new Map<string, PersistedSubmissionAssignment[]>();
    for (const r of assignmentRows) {
      const a = mapAssignment(r);
      const list = assignMap.get(a.submissionId) ?? [];
      list.push(a);
      assignMap.set(a.submissionId, list);
    }

    const ballotMap = new Map<string, PersistedSubmissionBallot[]>();
    for (const r of ballotRows) {
      const b = mapBallot(r);
      const list = ballotMap.get(b.submissionId) ?? [];
      list.push(b);
      ballotMap.set(b.submissionId, list);
    }

    const auditMap = new Map<string, PersistedSubmissionAuditEntry[]>();
    for (const r of auditRows) {
      const e = mapAuditEntry(r);
      const list = auditMap.get(e.submissionId) ?? [];
      list.push(e);
      auditMap.set(e.submissionId, list);
    }

    return rows.map((row) => {
      const id = str(row.id);
      return mapSubmissionBase(
        row,
        assignMap.get(id) ?? [],
        ballotMap.get(id) ?? [],
        auditMap.get(id) ?? [],
      );
    });
  };

  const getByIdSync = (submissionId: string): PersistedSubmissionRecord | null => {
    const row = db
      .prepare('SELECT * FROM editorial_submissions WHERE id = ?')
      .get(submissionId);
    if (!row) return null;
    return hydrateSubmissions([row])[0] ?? null;
  };

  const runTx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure on already-closed transaction.
      }
      throw err;
    }
  };

  return {
    async getPublicationOwner(publicationId) {
      const row = db
        .prepare('SELECT owner_user_id FROM newsletter_publications WHERE id = ?')
        .get(publicationId);
      return row ? str(row.owner_user_id) : null;
    },

    async ensureDefaultPublicationForUser(input) {
      const existing = db
        .prepare(
          `SELECT id, owner_user_id, title FROM newsletter_publications
           WHERE owner_user_id = ?
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(input.ownerUserId);
      if (existing) {
        return {
          id: str(existing.id),
          ownerUserId: str(existing.owner_user_id),
          title: str(existing.title),
        };
      }
      db.prepare(
        `INSERT INTO newsletter_publications
         (id, owner_user_id, title, subtitle, from_name, default_locale, created_at, updated_at)
         VALUES (?, ?, ?, '', 'No Wave Editorial', 'zh-CN', ?, ?)`,
      ).run(input.publicationId, input.ownerUserId, input.title, input.nowIso, input.nowIso);
      return {
        id: input.publicationId,
        ownerUserId: input.ownerUserId,
        title: input.title,
      };
    },

    async listPublicationsForUser(ownerUserId) {
      const rows = db
        .prepare(
          `SELECT id, title FROM newsletter_publications
           WHERE owner_user_id = ?
           ORDER BY updated_at DESC, id ASC`,
        )
        .all(ownerUserId);
      return rows.map((r) => ({ id: str(r.id), title: str(r.title) }));
    },

    async createSubmission(input) {
      return runTx(() => {
        const existing = db
          .prepare(
            `SELECT * FROM editorial_submissions
             WHERE publication_id = ? AND idempotency_key = ?`,
          )
          .get(input.publicationId, input.idempotencyKey);
        if (existing) {
          return {
            submission: hydrateSubmissions([existing])[0]!,
            replayed: true,
          };
        }

        db.prepare(
          `INSERT INTO editorial_submissions
           (id, publication_id, blind_token, idempotency_key, author_user_id, author_name,
            author_email, author_handle, author_affiliation, title, body_text,
            redacted_body_text, redaction_count, genre, word_count, language,
            simultaneous_submission, status, revision_round, required_readers,
            decision_note, submitted_at, updated_at, decided_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', 1, ?, NULL, ?, ?, NULL)`,
        ).run(
          input.id,
          input.publicationId,
          input.blindToken,
          input.idempotencyKey,
          input.authorUserId,
          input.authorName,
          input.authorEmail,
          input.authorHandle,
          input.authorAffiliation,
          input.title,
          input.bodyText,
          input.redactedBodyText,
          input.redactionCount,
          input.genre,
          input.wordCount,
          input.language,
          input.simultaneousSubmission ? 1 : 0,
          input.requiredReaders,
          input.nowIso,
          input.nowIso,
        );

        db.prepare(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES (?, ?, ?, ?, 'submitted', ?, ?)`,
        ).run(
          input.auditId,
          input.id,
          input.publicationId,
          input.authorUserId,
          input.auditSummary,
          input.nowIso,
        );

        return {
          submission: getByIdSync(input.id)!,
          replayed: false,
        };
      });
    },

    async getSubmissionById(submissionId) {
      return getByIdSync(submissionId);
    },

    async listSubmissionsForPublication(publicationId, options) {
      const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
      const rows = options?.status
        ? db
            .prepare(
              `SELECT * FROM editorial_submissions
               WHERE publication_id = ? AND status = ?
               ORDER BY updated_at DESC, id ASC LIMIT ?`,
            )
            .all(publicationId, options.status, limit)
        : db
            .prepare(
              `SELECT * FROM editorial_submissions
               WHERE publication_id = ?
               ORDER BY updated_at DESC, id ASC LIMIT ?`,
            )
            .all(publicationId, limit);
      return hydrateSubmissions(rows);
    },

    async listSubmissionsForAuthor(authorUserId, options) {
      const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
      const rows = db
        .prepare(
          `SELECT * FROM editorial_submissions
           WHERE author_user_id = ?
           ORDER BY updated_at DESC, id ASC LIMIT ?`,
        )
        .all(authorUserId, limit);
      return hydrateSubmissions(rows);
    },

    async listSubmissionsForReader(readerUserId, options) {
      const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
      const rows = db
        .prepare(
          `SELECT s.* FROM editorial_submissions s
           INNER JOIN editorial_submission_assignments a ON a.submission_id = s.id
           WHERE a.reader_user_id = ?
           ORDER BY s.updated_at DESC, s.id ASC LIMIT ?`,
        )
        .all(readerUserId, limit);
      return hydrateSubmissions(rows);
    },

    async assignReaders(input) {
      return runTx(() => {
        const existing = db
          .prepare(
            `SELECT id, status FROM editorial_submissions
             WHERE id = ? AND publication_id = ?`,
          )
          .get(input.submissionId, input.publicationId);
        if (!existing) return null;

        const insertStmt = db.prepare(
          `INSERT INTO editorial_submission_assignments
           (id, submission_id, publication_id, reader_user_id, reader_role, reader_affiliation, assigned_by, assigned_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (submission_id, reader_user_id) DO UPDATE SET
             reader_role = excluded.reader_role,
             reader_affiliation = excluded.reader_affiliation,
             assigned_by = excluded.assigned_by,
             assigned_at = excluded.assigned_at`,
        );

        for (const item of input.assignments) {
          insertStmt.run(
            item.id,
            input.submissionId,
            input.publicationId,
            item.readerUserId,
            item.readerRole,
            item.readerAffiliation,
            input.actorUserId,
            input.nowIso,
          );
        }

        const nextStatus = str(existing.status) === 'received' ? 'under_review' : str(existing.status);
        db.prepare(
          `UPDATE editorial_submissions
           SET status = ?, updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(nextStatus, input.nowIso, input.submissionId, input.publicationId);

        db.prepare(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES (?, ?, ?, ?, 'readers_assigned', ?, ?)`,
        ).run(
          input.auditId,
          input.submissionId,
          input.publicationId,
          input.actorUserId,
          input.auditSummary,
          input.nowIso,
        );

        return getByIdSync(input.submissionId);
      });
    },

    async upsertBallot(input) {
      return runTx(() => {
        const existing = db
          .prepare(
            `SELECT id FROM editorial_submissions
             WHERE id = ? AND publication_id = ?`,
          )
          .get(input.submissionId, input.publicationId);
        if (!existing) return null;

        db.prepare(
          `INSERT INTO editorial_submission_ballots
           (id, submission_id, publication_id, reader_user_id, reader_role, revision_round,
            voice, structure, originality, craft, thematic_fit, vote,
            confidential_note, author_feedback, submitted_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (submission_id, reader_user_id, revision_round) DO UPDATE SET
             reader_role = excluded.reader_role,
             voice = excluded.voice,
             structure = excluded.structure,
             originality = excluded.originality,
             craft = excluded.craft,
             thematic_fit = excluded.thematic_fit,
             vote = excluded.vote,
             confidential_note = excluded.confidential_note,
             author_feedback = excluded.author_feedback,
             updated_at = excluded.updated_at`,
        ).run(
          input.id,
          input.submissionId,
          input.publicationId,
          input.readerUserId,
          input.readerRole,
          input.revisionRound,
          input.voice,
          input.structure,
          input.originality,
          input.craft,
          input.thematicFit,
          input.vote,
          input.confidentialNote,
          input.authorFeedback,
          input.nowIso,
          input.nowIso,
        );

        db.prepare(
          `UPDATE editorial_submissions
           SET updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(input.nowIso, input.submissionId, input.publicationId);

        db.prepare(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES (?, ?, ?, ?, 'ballot_recorded', ?, ?)`,
        ).run(
          input.auditId,
          input.submissionId,
          input.publicationId,
          input.readerUserId,
          input.auditSummary,
          input.nowIso,
        );

        return getByIdSync(input.submissionId);
      });
    },

    async recordDecision(input) {
      return runTx(() => {
        const existing = db
          .prepare(
            `SELECT id FROM editorial_submissions
             WHERE id = ? AND publication_id = ?`,
          )
          .get(input.submissionId, input.publicationId);
        if (!existing) return null;

        db.prepare(
          `UPDATE editorial_submissions
           SET status = ?, decision_note = ?, decided_at = ?, updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(
          input.decision,
          input.decisionNote,
          input.nowIso,
          input.nowIso,
          input.submissionId,
          input.publicationId,
        );

        db.prepare(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES (?, ?, ?, ?, 'decision_recorded', ?, ?)`,
        ).run(
          input.auditId,
          input.submissionId,
          input.publicationId,
          input.actorUserId,
          input.auditSummary,
          input.nowIso,
        );

        return getByIdSync(input.submissionId);
      });
    },

    async submitRevision(input) {
      return runTx(() => {
        const existing = db
          .prepare(
            `SELECT id, revision_round FROM editorial_submissions
             WHERE id = ? AND publication_id = ?`,
          )
          .get(input.submissionId, input.publicationId);
        if (!existing) return null;

        const nextRound = num(existing.revision_round, 1) + 1;
        db.prepare(
          `UPDATE editorial_submissions
           SET title = ?, body_text = ?, redacted_body_text = ?, redaction_count = ?,
               word_count = ?, revision_round = ?, status = 'under_review',
               decided_at = NULL, updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(
          input.title,
          input.bodyText,
          input.redactedBodyText,
          input.redactionCount,
          input.wordCount,
          nextRound,
          input.nowIso,
          input.submissionId,
          input.publicationId,
        );

        db.prepare(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES (?, ?, ?, ?, 'revision_submitted', ?, ?)`,
        ).run(
          input.auditId,
          input.submissionId,
          input.publicationId,
          input.actorUserId,
          input.auditSummary,
          input.nowIso,
        );

        return getByIdSync(input.submissionId);
      });
    },

    async withdrawSubmission(input) {
      return runTx(() => {
        const existing = db
          .prepare(
            `SELECT id FROM editorial_submissions
             WHERE id = ? AND publication_id = ?`,
          )
          .get(input.submissionId, input.publicationId);
        if (!existing) return null;

        db.prepare(
          `UPDATE editorial_submissions
           SET status = 'withdrawn', decided_at = ?, updated_at = ?
           WHERE id = ? AND publication_id = ?`,
        ).run(input.nowIso, input.nowIso, input.submissionId, input.publicationId);

        db.prepare(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES (?, ?, ?, ?, 'withdrawn', ?, ?)`,
        ).run(
          input.auditId,
          input.submissionId,
          input.publicationId,
          input.actorUserId,
          input.auditSummary,
          input.nowIso,
        );

        return getByIdSync(input.submissionId);
      });
    },

    async listSerializationPlans(publicationId) {
      const rows = db
        .prepare(
          `SELECT * FROM editorial_serialization_plans
           WHERE publication_id = ?
           ORDER BY updated_at DESC, id ASC`,
        )
        .all(publicationId);
      return rows.map(mapSerializationPlan);
    },

    async getSerializationPlanById(planId) {
      const row = db
        .prepare('SELECT * FROM editorial_serialization_plans WHERE id = ?')
        .get(planId);
      return row ? mapSerializationPlan(row) : null;
    },

    async upsertSerializationPlan(input) {
      const chaptersJson = JSON.stringify(input.chapters);
      db.prepare(
        `INSERT INTO editorial_serialization_plans
         (id, publication_id, owner_user_id, series_slug, series_title, author_name,
          cadence, launch_date_iso, chapters_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (publication_id, series_slug) DO UPDATE SET
           series_title = excluded.series_title,
           author_name = excluded.author_name,
           cadence = excluded.cadence,
           launch_date_iso = excluded.launch_date_iso,
           chapters_json = excluded.chapters_json,
           updated_at = excluded.updated_at`,
      ).run(
        input.id,
        input.publicationId,
        input.ownerUserId,
        input.seriesSlug,
        input.seriesTitle,
        input.authorName,
        input.cadence,
        input.launchDateIso,
        chaptersJson,
        input.nowIso,
        input.nowIso,
      );
      const row = db
        .prepare(
          `SELECT * FROM editorial_serialization_plans
           WHERE publication_id = ? AND series_slug = ?`,
        )
        .get(input.publicationId, input.seriesSlug);
      return mapSerializationPlan(row!);
    },

    async deleteSerializationPlan(publicationId, planId) {
      const result = db
        .prepare(
          `DELETE FROM editorial_serialization_plans
           WHERE id = ? AND publication_id = ?`,
        )
        .run(planId, publicationId);
      return Number(result.changes ?? 0) > 0;
    },
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL Implementation
// ---------------------------------------------------------------------------

export function createPostgresSubmissionsStore(sql: PgDatabase): SubmissionsStore {
  const hydrateSubmissions = async (
    rows: readonly PgRow[],
  ): Promise<readonly PersistedSubmissionRecord[]> => {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => str(r.id));

    const assignmentRows = await sql.unsafe(
      `SELECT * FROM editorial_submission_assignments
       WHERE submission_id = ANY($1::text[])
       ORDER BY assigned_at ASC, id ASC`,
      [ids],
    );

    const ballotRows = await sql.unsafe(
      `SELECT * FROM editorial_submission_ballots
       WHERE submission_id = ANY($1::text[])
       ORDER BY revision_round ASC, submitted_at ASC, id ASC`,
      [ids],
    );

    const auditRows = await sql.unsafe(
      `SELECT * FROM editorial_submission_audit_logs
       WHERE submission_id = ANY($1::text[])
       ORDER BY created_at ASC, id ASC`,
      [ids],
    );

    const assignMap = new Map<string, PersistedSubmissionAssignment[]>();
    for (const r of assignmentRows) {
      const a = mapAssignment(r);
      const list = assignMap.get(a.submissionId) ?? [];
      list.push(a);
      assignMap.set(a.submissionId, list);
    }

    const ballotMap = new Map<string, PersistedSubmissionBallot[]>();
    for (const r of ballotRows) {
      const b = mapBallot(r);
      const list = ballotMap.get(b.submissionId) ?? [];
      list.push(b);
      ballotMap.set(b.submissionId, list);
    }

    const auditMap = new Map<string, PersistedSubmissionAuditEntry[]>();
    for (const r of auditRows) {
      const e = mapAuditEntry(r);
      const list = auditMap.get(e.submissionId) ?? [];
      list.push(e);
      auditMap.set(e.submissionId, list);
    }

    return rows.map((row) => {
      const id = str(row.id);
      return mapSubmissionBase(
        row,
        assignMap.get(id) ?? [],
        ballotMap.get(id) ?? [],
        auditMap.get(id) ?? [],
      );
    });
  };

  const getById = async (submissionId: string): Promise<PersistedSubmissionRecord | null> => {
    const rows = await sql.unsafe('SELECT * FROM editorial_submissions WHERE id = $1', [
      submissionId,
    ]);
    if (rows.length === 0) return null;
    return (await hydrateSubmissions(rows))[0] ?? null;
  };

  return {
    async getPublicationOwner(publicationId) {
      const rows = await sql.unsafe(
        'SELECT owner_user_id FROM newsletter_publications WHERE id = $1',
        [publicationId],
      );
      return rows[0] ? str(rows[0].owner_user_id) : null;
    },

    async ensureDefaultPublicationForUser(input) {
      const existing = await sql.unsafe(
        `SELECT id, owner_user_id, title FROM newsletter_publications
         WHERE owner_user_id = $1
         ORDER BY created_at ASC LIMIT 1`,
        [input.ownerUserId],
      );
      if (existing[0]) {
        return {
          id: str(existing[0].id),
          ownerUserId: str(existing[0].owner_user_id),
          title: str(existing[0].title),
        };
      }
      await sql.unsafe(
        `INSERT INTO newsletter_publications
         (id, owner_user_id, title, subtitle, from_name, default_locale, created_at, updated_at)
         VALUES ($1, $2, $3, '', 'No Wave Editorial', 'zh-CN', $4::timestamptz, $4::timestamptz)
         ON CONFLICT (id) DO NOTHING`,
        [input.publicationId, input.ownerUserId, input.title, input.nowIso],
      );
      return {
        id: input.publicationId,
        ownerUserId: input.ownerUserId,
        title: input.title,
      };
    },

    async listPublicationsForUser(ownerUserId) {
      const rows = await sql.unsafe(
        `SELECT id, title FROM newsletter_publications
         WHERE owner_user_id = $1
         ORDER BY updated_at DESC, id ASC`,
        [ownerUserId],
      );
      return rows.map((r) => ({ id: str(r.id), title: str(r.title) }));
    },

    async createSubmission(input) {
      return sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          `SELECT * FROM editorial_submissions
           WHERE publication_id = $1 AND idempotency_key = $2`,
          [input.publicationId, input.idempotencyKey],
        );
        if (existing[0]) {
          return {
            submission: (await hydrateSubmissions(existing))[0]!,
            replayed: true,
          };
        }

        await tx.unsafe(
          `INSERT INTO editorial_submissions
           (id, publication_id, blind_token, idempotency_key, author_user_id, author_name,
            author_email, author_handle, author_affiliation, title, body_text,
            redacted_body_text, redaction_count, genre, word_count, language,
            simultaneous_submission, status, revision_round, required_readers,
            decision_note, submitted_at, updated_at, decided_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
                   'received', 1, $18, NULL, $19::timestamptz, $19::timestamptz, NULL)`,
          [
            input.id,
            input.publicationId,
            input.blindToken,
            input.idempotencyKey,
            input.authorUserId,
            input.authorName,
            input.authorEmail,
            input.authorHandle,
            input.authorAffiliation,
            input.title,
            input.bodyText,
            input.redactedBodyText,
            input.redactionCount,
            input.genre,
            input.wordCount,
            input.language,
            input.simultaneousSubmission,
            input.requiredReaders,
            input.nowIso,
          ],
        );

        await tx.unsafe(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES ($1, $2, $3, $4, 'submitted', $5, $6::timestamptz)`,
          [
            input.auditId,
            input.id,
            input.publicationId,
            input.authorUserId,
            input.auditSummary,
            input.nowIso,
          ],
        );

        const inserted = await tx.unsafe('SELECT * FROM editorial_submissions WHERE id = $1', [
          input.id,
        ]);
        const audits = await tx.unsafe(
          `SELECT * FROM editorial_submission_audit_logs WHERE submission_id = $1 ORDER BY created_at ASC`,
          [input.id],
        );
        return {
          submission: mapSubmissionBase(inserted[0]!, [], [], audits.map(mapAuditEntry)),
          replayed: false,
        };
      });
    },

    async getSubmissionById(submissionId) {
      return getById(submissionId);
    },

    async listSubmissionsForPublication(publicationId, options) {
      const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
      const rows = options?.status
        ? await sql.unsafe(
            `SELECT * FROM editorial_submissions
             WHERE publication_id = $1 AND status = $2
             ORDER BY updated_at DESC, id ASC LIMIT $3`,
            [publicationId, options.status, limit],
          )
        : await sql.unsafe(
            `SELECT * FROM editorial_submissions
             WHERE publication_id = $1
             ORDER BY updated_at DESC, id ASC LIMIT $2`,
            [publicationId, limit],
          );
      return hydrateSubmissions(rows);
    },

    async listSubmissionsForAuthor(authorUserId, options) {
      const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
      const rows = await sql.unsafe(
        `SELECT * FROM editorial_submissions
         WHERE author_user_id = $1
         ORDER BY updated_at DESC, id ASC LIMIT $2`,
        [authorUserId, limit],
      );
      return hydrateSubmissions(rows);
    },

    async listSubmissionsForReader(readerUserId, options) {
      const limit = Math.min(200, Math.max(1, options?.limit ?? 100));
      const rows = await sql.unsafe(
        `SELECT s.* FROM editorial_submissions s
         INNER JOIN editorial_submission_assignments a ON a.submission_id = s.id
         WHERE a.reader_user_id = $1
         ORDER BY s.updated_at DESC, s.id ASC LIMIT $2`,
        [readerUserId, limit],
      );
      return hydrateSubmissions(rows);
    },

    async assignReaders(input) {
      const updated = await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          `SELECT id, status FROM editorial_submissions
           WHERE id = $1 AND publication_id = $2 FOR UPDATE`,
          [input.submissionId, input.publicationId],
        );
        if (!existing[0]) return false;

        for (const item of input.assignments) {
          await tx.unsafe(
            `INSERT INTO editorial_submission_assignments
             (id, submission_id, publication_id, reader_user_id, reader_role, reader_affiliation, assigned_by, assigned_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
             ON CONFLICT (submission_id, reader_user_id) DO UPDATE SET
               reader_role = EXCLUDED.reader_role,
               reader_affiliation = EXCLUDED.reader_affiliation,
               assigned_by = EXCLUDED.assigned_by,
               assigned_at = EXCLUDED.assigned_at`,
            [
              item.id,
              input.submissionId,
              input.publicationId,
              item.readerUserId,
              item.readerRole,
              item.readerAffiliation,
              input.actorUserId,
              input.nowIso,
            ],
          );
        }

        const nextStatus =
          str(existing[0].status) === 'received' ? 'under_review' : str(existing[0].status);
        await tx.unsafe(
          `UPDATE editorial_submissions
           SET status = $1, updated_at = $2::timestamptz
           WHERE id = $3 AND publication_id = $4`,
          [nextStatus, input.nowIso, input.submissionId, input.publicationId],
        );

        await tx.unsafe(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES ($1, $2, $3, $4, 'readers_assigned', $5, $6::timestamptz)`,
          [
            input.auditId,
            input.submissionId,
            input.publicationId,
            input.actorUserId,
            input.auditSummary,
            input.nowIso,
          ],
        );
        return true;
      });
      return updated ? getById(input.submissionId) : null;
    },

    async upsertBallot(input) {
      const updated = await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          `SELECT id FROM editorial_submissions
           WHERE id = $1 AND publication_id = $2 FOR UPDATE`,
          [input.submissionId, input.publicationId],
        );
        if (!existing[0]) return false;

        await tx.unsafe(
          `INSERT INTO editorial_submission_ballots
           (id, submission_id, publication_id, reader_user_id, reader_role, revision_round,
            voice, structure, originality, craft, thematic_fit, vote,
            confidential_note, author_feedback, submitted_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::timestamptz, $15::timestamptz)
           ON CONFLICT (submission_id, reader_user_id, revision_round) DO UPDATE SET
             reader_role = EXCLUDED.reader_role,
             voice = EXCLUDED.voice,
             structure = EXCLUDED.structure,
             originality = EXCLUDED.originality,
             craft = EXCLUDED.craft,
             thematic_fit = EXCLUDED.thematic_fit,
             vote = EXCLUDED.vote,
             confidential_note = EXCLUDED.confidential_note,
             author_feedback = EXCLUDED.author_feedback,
             updated_at = EXCLUDED.updated_at`,
          [
            input.id,
            input.submissionId,
            input.publicationId,
            input.readerUserId,
            input.readerRole,
            input.revisionRound,
            input.voice,
            input.structure,
            input.originality,
            input.craft,
            input.thematicFit,
            input.vote,
            input.confidentialNote,
            input.authorFeedback,
            input.nowIso,
          ],
        );

        await tx.unsafe(
          `UPDATE editorial_submissions
           SET updated_at = $1::timestamptz
           WHERE id = $2 AND publication_id = $3`,
          [input.nowIso, input.submissionId, input.publicationId],
        );

        await tx.unsafe(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES ($1, $2, $3, $4, 'ballot_recorded', $5, $6::timestamptz)`,
          [
            input.auditId,
            input.submissionId,
            input.publicationId,
            input.readerUserId,
            input.auditSummary,
            input.nowIso,
          ],
        );
        return true;
      });
      return updated ? getById(input.submissionId) : null;
    },

    async recordDecision(input) {
      const updated = await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          `SELECT id FROM editorial_submissions
           WHERE id = $1 AND publication_id = $2 FOR UPDATE`,
          [input.submissionId, input.publicationId],
        );
        if (!existing[0]) return false;

        await tx.unsafe(
          `UPDATE editorial_submissions
           SET status = $1, decision_note = $2, decided_at = $3::timestamptz, updated_at = $3::timestamptz
           WHERE id = $4 AND publication_id = $5`,
          [input.decision, input.decisionNote, input.nowIso, input.submissionId, input.publicationId],
        );

        await tx.unsafe(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES ($1, $2, $3, $4, 'decision_recorded', $5, $6::timestamptz)`,
          [
            input.auditId,
            input.submissionId,
            input.publicationId,
            input.actorUserId,
            input.auditSummary,
            input.nowIso,
          ],
        );
        return true;
      });
      return updated ? getById(input.submissionId) : null;
    },

    async submitRevision(input) {
      const updated = await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          `SELECT id, revision_round FROM editorial_submissions
           WHERE id = $1 AND publication_id = $2 FOR UPDATE`,
          [input.submissionId, input.publicationId],
        );
        if (!existing[0]) return false;

        const nextRound = num(existing[0].revision_round, 1) + 1;
        await tx.unsafe(
          `UPDATE editorial_submissions
           SET title = $1, body_text = $2, redacted_body_text = $3, redaction_count = $4,
               word_count = $5, revision_round = $6, status = 'under_review',
               decided_at = NULL, updated_at = $7::timestamptz
           WHERE id = $8 AND publication_id = $9`,
          [
            input.title,
            input.bodyText,
            input.redactedBodyText,
            input.redactionCount,
            input.wordCount,
            nextRound,
            input.nowIso,
            input.submissionId,
            input.publicationId,
          ],
        );

        await tx.unsafe(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES ($1, $2, $3, $4, 'revision_submitted', $5, $6::timestamptz)`,
          [
            input.auditId,
            input.submissionId,
            input.publicationId,
            input.actorUserId,
            input.auditSummary,
            input.nowIso,
          ],
        );
        return true;
      });
      return updated ? getById(input.submissionId) : null;
    },

    async withdrawSubmission(input) {
      const updated = await sql.begin(async (tx) => {
        const existing = await tx.unsafe(
          `SELECT id FROM editorial_submissions
           WHERE id = $1 AND publication_id = $2 FOR UPDATE`,
          [input.submissionId, input.publicationId],
        );
        if (!existing[0]) return false;

        await tx.unsafe(
          `UPDATE editorial_submissions
           SET status = 'withdrawn', decided_at = $1::timestamptz, updated_at = $1::timestamptz
           WHERE id = $2 AND publication_id = $3`,
          [input.nowIso, input.submissionId, input.publicationId],
        );

        await tx.unsafe(
          `INSERT INTO editorial_submission_audit_logs
           (id, submission_id, publication_id, actor_user_id, action, summary, created_at)
           VALUES ($1, $2, $3, $4, 'withdrawn', $5, $6::timestamptz)`,
          [
            input.auditId,
            input.submissionId,
            input.publicationId,
            input.actorUserId,
            input.auditSummary,
            input.nowIso,
          ],
        );
        return true;
      });
      return updated ? getById(input.submissionId) : null;
    },

    async listSerializationPlans(publicationId) {
      const rows = await sql.unsafe(
        `SELECT * FROM editorial_serialization_plans
         WHERE publication_id = $1
         ORDER BY updated_at DESC, id ASC`,
        [publicationId],
      );
      return rows.map(mapSerializationPlan);
    },

    async getSerializationPlanById(planId) {
      const rows = await sql.unsafe(
        'SELECT * FROM editorial_serialization_plans WHERE id = $1',
        [planId],
      );
      return rows[0] ? mapSerializationPlan(rows[0]) : null;
    },

    async upsertSerializationPlan(input) {
      const chaptersJson = JSON.stringify(input.chapters);
      const rows = await sql.unsafe(
        `INSERT INTO editorial_serialization_plans
         (id, publication_id, owner_user_id, series_slug, series_title, author_name,
          cadence, launch_date_iso, chapters_json, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $10::timestamptz)
         ON CONFLICT (publication_id, series_slug) DO UPDATE SET
           series_title = EXCLUDED.series_title,
           author_name = EXCLUDED.author_name,
           cadence = EXCLUDED.cadence,
           launch_date_iso = EXCLUDED.launch_date_iso,
           chapters_json = EXCLUDED.chapters_json,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [
          input.id,
          input.publicationId,
          input.ownerUserId,
          input.seriesSlug,
          input.seriesTitle,
          input.authorName,
          input.cadence,
          input.launchDateIso,
          chaptersJson,
          input.nowIso,
        ],
      );
      return mapSerializationPlan(rows[0]!);
    },

    async deleteSerializationPlan(publicationId, planId) {
      const rows = await sql.unsafe(
        `DELETE FROM editorial_serialization_plans
         WHERE id = $1 AND publication_id = $2
         RETURNING id`,
        [planId, publicationId],
      );
      return rows.length > 0;
    },
  };
}
