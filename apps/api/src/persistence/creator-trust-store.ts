/**
 * Durable Creator Writing Trust, Server-Side Manuscript Revisions,
 * Originality Declarations & Verifiable Authorship Timestamp Attestations Store
 * (SQLite & PostgreSQL).
 *
 * Implements persistence for migration `0050_creator_writing_trust_and_rights.sql`
 * (PostgreSQL) and `sqlite/0036_creator_writing_trust_and_rights.sql` (SQLite).
 */

import type { PgDatabase, PgRow } from './postgres-driver.ts';
import { isoDate, type SqliteRow, type SqliteRunner } from './sqlite.ts';

export type PersistedTrustLocale = 'zh-CN' | 'zh-TW' | 'en';
export type PersistedWorkType = 'novel' | 'poetry' | 'other';
export type PersistedSnapshotReason =
  | 'autosave'
  | 'manual_save'
  | 'checkpoint'
  | 'pre_publish'
  | 'restore';

export type PersistedOriginalityKind =
  | 'original_first'
  | 'original_repost'
  | 'translation'
  | 'adaptation';

export type PersistedLicenseCode =
  | 'ALL_RIGHTS_RESERVED'
  | 'CC_BY_NC_ND_4_0'
  | 'CC_BY_NC_SA_4_0'
  | 'CC_BY_4_0'
  | 'CC0_1_0';

export interface PersistedArticleRevisionSummary {
  readonly id: string;
  readonly articleId: string;
  readonly authorId: string;
  readonly locale: PersistedTrustLocale;
  readonly revisionNumber: number;
  readonly title: string;
  readonly summary: string;
  readonly workType: PersistedWorkType;
  readonly wordCount: number;
  readonly charCount: number;
  readonly contentSha256: string;
  readonly snapshotReason: PersistedSnapshotReason;
  readonly label: string;
  readonly createdAtIso: string;
}

export interface PersistedArticleRevision extends PersistedArticleRevisionSummary {
  readonly contentJson: string;
  readonly plainText: string;
}

export interface CreateRevisionInput {
  readonly id: string;
  readonly articleId: string;
  readonly authorId: string;
  readonly locale: PersistedTrustLocale;
  readonly title: string;
  readonly summary: string;
  readonly workType: PersistedWorkType;
  readonly contentJson: string;
  readonly plainText: string;
  readonly wordCount: number;
  readonly charCount: number;
  readonly contentSha256: string;
  readonly snapshotReason: PersistedSnapshotReason;
  readonly label: string;
  readonly createdAtIso: string;
}

export interface PersistedArticleRights {
  readonly articleId: string;
  readonly authorId: string;
  readonly slug: string;
  readonly originalityKind: PersistedOriginalityKind;
  readonly licenseCode: PersistedLicenseCode;
  readonly allowReprint: boolean;
  readonly allowAiTraining: boolean;
  readonly firstPublishedNote: string;
  readonly sourceAttribution: string;
  readonly rightsStatement: string;
  readonly declaredAtIso: string;
  readonly updatedAtIso: string;
}

export interface UpsertArticleRightsInput {
  readonly articleId: string;
  readonly authorId: string;
  readonly slug: string;
  readonly originalityKind: PersistedOriginalityKind;
  readonly licenseCode: PersistedLicenseCode;
  readonly allowReprint: boolean;
  readonly allowAiTraining: boolean;
  readonly firstPublishedNote: string;
  readonly sourceAttribution: string;
  readonly rightsStatement: string;
  readonly nowIso: string;
}

export interface PersistedAuthorshipAttestation {
  readonly id: string;
  readonly certificateCode: string;
  readonly articleId: string;
  readonly authorId: string;
  readonly authorDisplayName: string;
  readonly locale: PersistedTrustLocale;
  readonly title: string;
  readonly contentSha256: string;
  readonly payloadSha256: string;
  readonly wordCount: number;
  readonly charCount: number;
  readonly originalityKind: PersistedOriginalityKind;
  readonly licenseCode: PersistedLicenseCode;
  readonly allowAiTraining: boolean;
  readonly issuedAtIso: string;
}

export interface CreatorTrustStore {
  createRevision(
    input: CreateRevisionInput,
  ): Promise<{ readonly revision: PersistedArticleRevision; readonly deduplicated: boolean }>;
  listRevisions(
    articleId: string,
    authorId: string,
    locale: PersistedTrustLocale,
    limit: number,
  ): Promise<readonly PersistedArticleRevisionSummary[]>;
  getRevisionById(
    articleId: string,
    revisionId: string,
    authorId: string,
  ): Promise<PersistedArticleRevision | null>;
  getRightsByArticleId(
    articleId: string,
    authorId: string,
  ): Promise<PersistedArticleRights | null>;
  upsertRights(input: UpsertArticleRightsInput): Promise<PersistedArticleRights>;
  getPublicRightsBySlug(slug: string): Promise<{
    readonly rights: PersistedArticleRights;
    readonly latestAttestation: PersistedAuthorshipAttestation | null;
  } | null>;
  createAttestation(
    input: PersistedAuthorshipAttestation,
  ): Promise<PersistedAuthorshipAttestation>;
  listAttestations(
    articleId: string,
    authorId: string,
    limit: number,
  ): Promise<readonly PersistedAuthorshipAttestation[]>;
  getArticleOwnerId(articleId: string): Promise<string | null>;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function mapRevisionSummary(row: SqliteRow | PgRow): PersistedArticleRevisionSummary {
  return {
    id: asString(row.id),
    articleId: asString(row.article_id),
    authorId: asString(row.author_id),
    locale: asString(row.locale, 'zh-CN') as PersistedTrustLocale,
    revisionNumber: asNumber(row.revision_number, 1),
    title: asString(row.title),
    summary: asString(row.summary),
    workType: asString(row.work_type, 'other') as PersistedWorkType,
    wordCount: asNumber(row.word_count, 0),
    charCount: asNumber(row.char_count, 0),
    contentSha256: asString(row.content_sha256),
    snapshotReason: asString(row.snapshot_reason, 'manual_save') as PersistedSnapshotReason,
    label: asString(row.label),
    createdAtIso: isoDate(row.created_at),
  };
}

function mapRevisionFull(row: SqliteRow | PgRow): PersistedArticleRevision {
  return {
    ...mapRevisionSummary(row),
    contentJson: asString(row.content_json),
    plainText: asString(row.plain_text),
  };
}

function mapRights(row: SqliteRow | PgRow): PersistedArticleRights {
  return {
    articleId: asString(row.article_id),
    authorId: asString(row.author_id),
    slug: asString(row.slug),
    originalityKind: asString(row.originality_kind, 'original_first') as PersistedOriginalityKind,
    licenseCode: asString(row.license_code, 'ALL_RIGHTS_RESERVED') as PersistedLicenseCode,
    allowReprint: asBool(row.allow_reprint),
    allowAiTraining: asBool(row.allow_ai_training),
    firstPublishedNote: asString(row.first_published_note),
    sourceAttribution: asString(row.source_attribution),
    rightsStatement: asString(row.rights_statement),
    declaredAtIso: isoDate(row.declared_at),
    updatedAtIso: isoDate(row.updated_at),
  };
}

function mapAttestation(row: SqliteRow | PgRow): PersistedAuthorshipAttestation {
  return {
    id: asString(row.id),
    certificateCode: asString(row.certificate_code),
    articleId: asString(row.article_id),
    authorId: asString(row.author_id),
    authorDisplayName: asString(row.author_display_name),
    locale: asString(row.locale, 'zh-CN') as PersistedTrustLocale,
    title: asString(row.title),
    contentSha256: asString(row.content_sha256),
    payloadSha256: asString(row.payload_sha256),
    wordCount: asNumber(row.word_count, 0),
    charCount: asNumber(row.char_count, 0),
    originalityKind: asString(row.originality_kind, 'original_first') as PersistedOriginalityKind,
    licenseCode: asString(row.license_code, 'ALL_RIGHTS_RESERVED') as PersistedLicenseCode,
    allowAiTraining: asBool(row.allow_ai_training),
    issuedAtIso: isoDate(row.issued_at),
  };
}

export function createSqliteCreatorTrustStore(db: SqliteRunner): CreatorTrustStore {
  return {
    async createRevision(input) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const latest = db
          .prepare(
            `SELECT * FROM article_revisions
             WHERE article_id = ? AND author_id = ? AND locale = ?
             ORDER BY revision_number DESC
             LIMIT 1`,
          )
          .get(input.articleId, input.authorId, input.locale);

        if (
          latest &&
          asString(latest.content_sha256) === input.contentSha256 &&
          input.snapshotReason !== 'checkpoint' &&
          input.snapshotReason !== 'pre_publish'
        ) {
          db.exec('COMMIT');
          return { revision: mapRevisionFull(latest), deduplicated: true };
        }

        const nextNumber = latest ? asNumber(latest.revision_number, 0) + 1 : 1;
        db.prepare(
          `INSERT INTO article_revisions (
             id, article_id, author_id, locale, revision_number,
             title, summary, work_type, content_json, plain_text,
             word_count, char_count, content_sha256, snapshot_reason, label, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.articleId,
          input.authorId,
          input.locale,
          nextNumber,
          input.title,
          input.summary,
          input.workType,
          input.contentJson,
          input.plainText,
          input.wordCount,
          input.charCount,
          input.contentSha256,
          input.snapshotReason,
          input.label,
          input.createdAtIso,
        );

        const inserted = db
          .prepare('SELECT * FROM article_revisions WHERE id = ?')
          .get(input.id);
        db.exec('COMMIT');
        if (!inserted) {
          throw new Error('Failed to load newly inserted article revision.');
        }
        return { revision: mapRevisionFull(inserted), deduplicated: false };
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw error;
      }
    },

    async listRevisions(articleId, authorId, locale, limit) {
      const rows = db
        .prepare(
          `SELECT id, article_id, author_id, locale, revision_number,
                  title, summary, work_type, word_count, char_count,
                  content_sha256, snapshot_reason, label, created_at
           FROM article_revisions
           WHERE article_id = ? AND author_id = ? AND locale = ?
           ORDER BY revision_number DESC
           LIMIT ?`,
        )
        .all(articleId, authorId, locale, limit);
      return rows.map(mapRevisionSummary);
    },

    async getRevisionById(articleId, revisionId, authorId) {
      const row = db
        .prepare(
          `SELECT * FROM article_revisions
           WHERE id = ? AND article_id = ? AND author_id = ?`,
        )
        .get(revisionId, articleId, authorId);
      return row ? mapRevisionFull(row) : null;
    },

    async getRightsByArticleId(articleId, authorId) {
      const row = db
        .prepare(
          `SELECT * FROM article_rights_declarations
           WHERE article_id = ? AND author_id = ?`,
        )
        .get(articleId, authorId);
      return row ? mapRights(row) : null;
    },

    async upsertRights(input) {
      db.prepare(
        `INSERT INTO article_rights_declarations (
           article_id, author_id, slug, originality_kind, license_code,
           allow_reprint, allow_ai_training, first_published_note,
           source_attribution, rights_statement, declared_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(article_id) DO UPDATE SET
           slug = CASE WHEN excluded.slug <> '' THEN excluded.slug ELSE article_rights_declarations.slug END,
           originality_kind = excluded.originality_kind,
           license_code = excluded.license_code,
           allow_reprint = excluded.allow_reprint,
           allow_ai_training = excluded.allow_ai_training,
           first_published_note = excluded.first_published_note,
           source_attribution = excluded.source_attribution,
           rights_statement = excluded.rights_statement,
           updated_at = excluded.updated_at
         WHERE article_rights_declarations.author_id = excluded.author_id`,
      ).run(
        input.articleId,
        input.authorId,
        input.slug,
        input.originalityKind,
        input.licenseCode,
        input.allowReprint ? 1 : 0,
        input.allowAiTraining ? 1 : 0,
        input.firstPublishedNote,
        input.sourceAttribution,
        input.rightsStatement,
        input.nowIso,
        input.nowIso,
      );
      const saved = db
        .prepare(
          `SELECT * FROM article_rights_declarations
           WHERE article_id = ? AND author_id = ?`,
        )
        .get(input.articleId, input.authorId);
      if (!saved) {
        throw new Error('FORBIDDEN_ARTICLE_RIGHTS');
      }
      return mapRights(saved);
    },

    async getPublicRightsBySlug(slug) {
      const row = db
        .prepare(
          `SELECT d.* FROM article_rights_declarations d
           LEFT JOIN articles a ON a.id = d.article_id
           WHERE (d.slug = ? OR a.slug = ?)
             AND (a.id IS NULL OR (a.status = 'published' AND a.deleted_at IS NULL))
           ORDER BY d.updated_at DESC
           LIMIT 1`,
        )
        .get(slug, slug);
      if (!row) return null;
      const rights = mapRights(row);
      const attRow = db
        .prepare(
          `SELECT * FROM authorship_attestations
           WHERE article_id = ? AND author_id = ?
           ORDER BY issued_at DESC
           LIMIT 1`,
        )
        .get(rights.articleId, rights.authorId);
      return {
        rights,
        latestAttestation: attRow ? mapAttestation(attRow) : null,
      };
    },

    async createAttestation(input) {
      db.prepare(
        `INSERT INTO authorship_attestations (
           id, certificate_code, article_id, author_id, author_display_name,
           locale, title, content_sha256, payload_sha256, word_count, char_count,
           originality_kind, license_code, allow_ai_training, issued_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id,
        input.certificateCode,
        input.articleId,
        input.authorId,
        input.authorDisplayName,
        input.locale,
        input.title,
        input.contentSha256,
        input.payloadSha256,
        input.wordCount,
        input.charCount,
        input.originalityKind,
        input.licenseCode,
        input.allowAiTraining ? 1 : 0,
        input.issuedAtIso,
      );
      const row = db
        .prepare('SELECT * FROM authorship_attestations WHERE id = ?')
        .get(input.id);
      if (!row) {
        throw new Error('Failed to load newly inserted authorship attestation.');
      }
      return mapAttestation(row);
    },

    async listAttestations(articleId, authorId, limit) {
      const rows = db
        .prepare(
          `SELECT * FROM authorship_attestations
           WHERE article_id = ? AND author_id = ?
           ORDER BY issued_at DESC
           LIMIT ?`,
        )
        .all(articleId, authorId, limit);
      return rows.map(mapAttestation);
    },

    async getArticleOwnerId(articleId) {
      try {
        const row = db
          .prepare('SELECT author_id FROM articles WHERE id = ?')
          .get(articleId);
        return row ? asString(row.author_id) || null : null;
      } catch {
        return null;
      }
    },
  };
}

export function createPostgresCreatorTrustStore(sql: PgDatabase): CreatorTrustStore {
  return {
    async createRevision(input) {
      return sql.begin(async (tx) => {
        const latestRows = await tx.unsafe<PgRow>(
          `SELECT * FROM article_revisions
           WHERE article_id = $1 AND author_id = $2 AND locale = $3
           ORDER BY revision_number DESC
           LIMIT 1
           FOR UPDATE`,
          [input.articleId, input.authorId, input.locale],
        );
        const latest = latestRows[0];
        if (
          latest &&
          asString(latest.content_sha256) === input.contentSha256 &&
          input.snapshotReason !== 'checkpoint' &&
          input.snapshotReason !== 'pre_publish'
        ) {
          return { revision: mapRevisionFull(latest), deduplicated: true };
        }

        const nextNumber = latest ? asNumber(latest.revision_number, 0) + 1 : 1;
        const insertedRows = await tx.unsafe<PgRow>(
          `INSERT INTO article_revisions (
             id, article_id, author_id, locale, revision_number,
             title, summary, work_type, content_json, plain_text,
             word_count, char_count, content_sha256, snapshot_reason, label, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
           RETURNING *`,
          [
            input.id,
            input.articleId,
            input.authorId,
            input.locale,
            nextNumber,
            input.title,
            input.summary,
            input.workType,
            input.contentJson,
            input.plainText,
            input.wordCount,
            input.charCount,
            input.contentSha256,
            input.snapshotReason,
            input.label,
            input.createdAtIso,
          ],
        );
        const inserted = insertedRows[0];
        if (!inserted) {
          throw new Error('Failed to load newly inserted article revision.');
        }
        return { revision: mapRevisionFull(inserted), deduplicated: false };
      });
    },

    async listRevisions(articleId, authorId, locale, limit) {
      const rows = await sql.unsafe<PgRow>(
        `SELECT id, article_id, author_id, locale, revision_number,
                title, summary, work_type, word_count, char_count,
                content_sha256, snapshot_reason, label, created_at
         FROM article_revisions
         WHERE article_id = $1 AND author_id = $2 AND locale = $3
         ORDER BY revision_number DESC
         LIMIT $4`,
        [articleId, authorId, locale, limit],
      );
      return rows.map(mapRevisionSummary);
    },

    async getRevisionById(articleId, revisionId, authorId) {
      const rows = await sql.unsafe<PgRow>(
        `SELECT * FROM article_revisions
         WHERE id = $1 AND article_id = $2 AND author_id = $3`,
        [revisionId, articleId, authorId],
      );
      return rows[0] ? mapRevisionFull(rows[0]) : null;
    },

    async getRightsByArticleId(articleId, authorId) {
      const rows = await sql.unsafe<PgRow>(
        `SELECT * FROM article_rights_declarations
         WHERE article_id = $1 AND author_id = $2`,
        [articleId, authorId],
      );
      return rows[0] ? mapRights(rows[0]) : null;
    },

    async upsertRights(input) {
      const rows = await sql.unsafe<PgRow>(
        `INSERT INTO article_rights_declarations (
           article_id, author_id, slug, originality_kind, license_code,
           allow_reprint, allow_ai_training, first_published_note,
           source_attribution, rights_statement, declared_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT(article_id) DO UPDATE SET
           slug = CASE WHEN EXCLUDED.slug <> '' THEN EXCLUDED.slug ELSE article_rights_declarations.slug END,
           originality_kind = EXCLUDED.originality_kind,
           license_code = EXCLUDED.license_code,
           allow_reprint = EXCLUDED.allow_reprint,
           allow_ai_training = EXCLUDED.allow_ai_training,
           first_published_note = EXCLUDED.first_published_note,
           source_attribution = EXCLUDED.source_attribution,
           rights_statement = EXCLUDED.rights_statement,
           updated_at = EXCLUDED.updated_at
         WHERE article_rights_declarations.author_id = EXCLUDED.author_id
         RETURNING *`,
        [
          input.articleId,
          input.authorId,
          input.slug,
          input.originalityKind,
          input.licenseCode,
          input.allowReprint,
          input.allowAiTraining,
          input.firstPublishedNote,
          input.sourceAttribution,
          input.rightsStatement,
          input.nowIso,
          input.nowIso,
        ],
      );
      const saved = rows[0];
      if (!saved) {
        throw new Error('FORBIDDEN_ARTICLE_RIGHTS');
      }
      return mapRights(saved);
    },

    async getPublicRightsBySlug(slug) {
      const rows = await sql.unsafe<PgRow>(
        `SELECT d.* FROM article_rights_declarations d
         LEFT JOIN articles a ON a.id::text = d.article_id
         WHERE (d.slug = $1 OR a.slug = $1)
           AND (a.id IS NULL OR (a.status = 'published' AND a.deleted_at IS NULL))
         ORDER BY d.updated_at DESC
         LIMIT 1`,
        [slug],
      );
      const row = rows[0];
      if (!row) return null;
      const rights = mapRights(row);
      const attRows = await sql.unsafe<PgRow>(
        `SELECT * FROM authorship_attestations
         WHERE article_id = $1 AND author_id = $2
         ORDER BY issued_at DESC
         LIMIT 1`,
        [rights.articleId, rights.authorId],
      );
      return {
        rights,
        latestAttestation: attRows[0] ? mapAttestation(attRows[0]) : null,
      };
    },

    async createAttestation(input) {
      const rows = await sql.unsafe<PgRow>(
        `INSERT INTO authorship_attestations (
           id, certificate_code, article_id, author_id, author_display_name,
           locale, title, content_sha256, payload_sha256, word_count, char_count,
           originality_kind, license_code, allow_ai_training, issued_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING *`,
        [
          input.id,
          input.certificateCode,
          input.articleId,
          input.authorId,
          input.authorDisplayName,
          input.locale,
          input.title,
          input.contentSha256,
          input.payloadSha256,
          input.wordCount,
          input.charCount,
          input.originalityKind,
          input.licenseCode,
          input.allowAiTraining,
          input.issuedAtIso,
        ],
      );
      const row = rows[0];
      if (!row) {
        throw new Error('Failed to load newly inserted authorship attestation.');
      }
      return mapAttestation(row);
    },

    async listAttestations(articleId, authorId, limit) {
      const rows = await sql.unsafe<PgRow>(
        `SELECT * FROM authorship_attestations
         WHERE article_id = $1 AND author_id = $2
         ORDER BY issued_at DESC
         LIMIT $3`,
        [articleId, authorId, limit],
      );
      return rows.map(mapAttestation);
    },

    async getArticleOwnerId(articleId) {
      try {
        const rows = await sql.unsafe<PgRow>(
          'SELECT author_id FROM articles WHERE id::text = $1',
          [articleId],
        );
        return rows[0] ? asString(rows[0].author_id) || null : null;
      } catch {
        return null;
      }
    },
  };
}
