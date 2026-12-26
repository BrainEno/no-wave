/**
 * Creator Writing Trust, Server-Side Manuscript Revisions, Originality Declarations
 * & Verifiable Authorship Timestamp Attestations Application Service.
 */

import { createHash, randomUUID } from 'node:crypto';
import type {
  CreatorTrustStore,
  PersistedArticleRevision,
  PersistedArticleRevisionSummary,
  PersistedArticleRights,
  PersistedAuthorshipAttestation,
  PersistedLicenseCode,
  PersistedOriginalityKind,
  PersistedSnapshotReason,
  PersistedTrustLocale,
  PersistedWorkType,
} from '../persistence/creator-trust-store.ts';

export type TrustServiceErrorCode =
  | 'BAD_USER_INPUT'
  | 'FORBIDDEN'
  | 'NOT_FOUND';

export class CreatorTrustError extends Error {
  readonly code: TrustServiceErrorCode;
  readonly status: number;

  constructor(code: TrustServiceErrorCode, message: string, status: number) {
    super(message);
    this.name = 'CreatorTrustError';
    this.code = code;
    this.status = status;
  }
}

export const ALLOWED_LOCALES: readonly PersistedTrustLocale[] = ['zh-CN', 'zh-TW', 'en'];
export const ALLOWED_WORK_TYPES: readonly PersistedWorkType[] = ['novel', 'poetry', 'other'];
export const ALLOWED_SNAPSHOT_REASONS: readonly PersistedSnapshotReason[] = [
  'autosave',
  'manual_save',
  'checkpoint',
  'pre_publish',
  'restore',
];
export const ALLOWED_ORIGINALITY_KINDS: readonly PersistedOriginalityKind[] = [
  'original_first',
  'original_repost',
  'translation',
  'adaptation',
];
export const ALLOWED_LICENSE_CODES: readonly PersistedLicenseCode[] = [
  'ALL_RIGHTS_RESERVED',
  'CC_BY_NC_ND_4_0',
  'CC_BY_NC_SA_4_0',
  'CC_BY_4_0',
  'CC0_1_0',
];

const MAX_CONTENT_JSON_BYTES = 1_500_000;
const MAX_PLAIN_TEXT_CHARS = 500_000;
const MAX_TITLE_CHARS = 300;
const MAX_SUMMARY_CHARS = 1000;
const MAX_NOTE_CHARS = 500;
const MAX_LABEL_CHARS = 120;

export function computeContentSha256(input: {
  readonly title: string;
  readonly summary: string;
  readonly locale: string;
  readonly workType: string;
  readonly plainText: string;
}): string {
  const canonical = JSON.stringify({
    v: 1,
    locale: input.locale,
    workType: input.workType,
    title: input.title.trim(),
    summary: input.summary.trim(),
    plainText: input.plainText.replace(/\r\n/g, '\n'),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function computeAttestationPayloadSha256(input: {
  readonly certificateCode: string;
  readonly articleId: string;
  readonly authorId: string;
  readonly authorDisplayName: string;
  readonly locale: string;
  readonly title: string;
  readonly contentSha256: string;
  readonly originalityKind: string;
  readonly licenseCode: string;
  readonly allowAiTraining: boolean;
  readonly issuedAtIso: string;
}): string {
  const canonical = JSON.stringify({
    schema: 'no-wave.authorship-attestation.v1',
    certificateCode: input.certificateCode,
    articleId: input.articleId,
    authorId: input.authorId,
    authorDisplayName: input.authorDisplayName,
    locale: input.locale,
    title: input.title,
    contentSha256: input.contentSha256,
    originalityKind: input.originalityKind,
    licenseCode: input.licenseCode,
    allowAiTraining: input.allowAiTraining,
    issuedAt: input.issuedAtIso,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function countLiteraryText(plainText: string): {
  readonly charCount: number;
  readonly wordCount: number;
} {
  const normalized = plainText.replace(/\r\n/g, '\n');
  const nonWhitespace = normalized.replace(/\s+/g, '');
  const charCount = nonWhitespace.length;
  const cjkMatches = normalized.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = normalized.replace(/[\u3400-\u9FFF\uF900-\uFAFF]/g, ' ');
  const latinWords = nonCjk
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0).length;
  return { charCount, wordCount: cjkCount + latinWords };
}

function makeCertificateCode(issuedAtIso: string, contentSha256: string): string {
  const datePart = issuedAtIso.slice(0, 10).replace(/-/g, '');
  const hashPart = contentSha256.slice(0, 8).toUpperCase();
  const suffix = randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `NW-${datePart}-${hashPart}-${suffix}`;
}

export interface SaveRevisionRequest {
  readonly articleId: string;
  readonly locale?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly workType?: string;
  readonly contentJson: string;
  readonly plainText?: string;
  readonly snapshotReason?: string;
  readonly label?: string;
}

export interface UpsertRightsRequest {
  readonly articleId: string;
  readonly slug?: string;
  readonly originalityKind: string;
  readonly licenseCode: string;
  readonly allowReprint: boolean;
  readonly allowAiTraining: boolean;
  readonly firstPublishedNote?: string;
  readonly sourceAttribution?: string;
  readonly rightsStatement?: string;
}

export interface IssueAttestationRequest {
  readonly articleId: string;
  readonly authorDisplayName?: string;
  readonly locale?: string;
  readonly title: string;
  readonly summary?: string;
  readonly workType?: string;
  readonly plainText: string;
  readonly originalityKind?: string;
  readonly licenseCode?: string;
  readonly allowAiTraining?: boolean;
}

export class CreatorTrustService {
  readonly #store: CreatorTrustStore;
  readonly #now: () => Date;

  constructor({
    store,
    now = () => new Date(),
  }: {
    readonly store: CreatorTrustStore;
    readonly now?: () => Date;
  }) {
    this.#store = store;
    this.#now = now;
  }

  async #assertArticleOwnership(articleId: string, actorId: string): Promise<void> {
    if (!articleId || articleId.trim().length === 0 || articleId.length > 128) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid articleId.', 400);
    }
    const ownerId = await this.#store.getArticleOwnerId(articleId);
    if (ownerId !== null && ownerId !== actorId) {
      throw new CreatorTrustError(
        'FORBIDDEN',
        'Only the article author may access or modify its revision history and rights.',
        403,
      );
    }
  }

  async createRevision(
    actorId: string,
    request: SaveRevisionRequest,
  ): Promise<{ readonly revision: PersistedArticleRevision; readonly deduplicated: boolean }> {
    await this.#assertArticleOwnership(request.articleId, actorId);

    const locale = (request.locale ?? 'zh-CN') as PersistedTrustLocale;
    if (!ALLOWED_LOCALES.includes(locale)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid locale.', 400);
    }
    const workType = (request.workType ?? 'other') as PersistedWorkType;
    if (!ALLOWED_WORK_TYPES.includes(workType)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid workType.', 400);
    }
    const snapshotReason = (request.snapshotReason ?? 'manual_save') as PersistedSnapshotReason;
    if (!ALLOWED_SNAPSHOT_REASONS.includes(snapshotReason)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid snapshotReason.', 400);
    }
    if (typeof request.contentJson !== 'string' || request.contentJson.length === 0) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'contentJson is required.', 400);
    }
    if (Buffer.byteLength(request.contentJson, 'utf8') > MAX_CONTENT_JSON_BYTES) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'contentJson exceeds maximum allowed size.', 400);
    }

    const title = (request.title ?? '').trim().slice(0, MAX_TITLE_CHARS);
    const summary = (request.summary ?? '').trim().slice(0, MAX_SUMMARY_CHARS);
    const plainText = (request.plainText ?? '').slice(0, MAX_PLAIN_TEXT_CHARS);
    const label = (request.label ?? '').trim().slice(0, MAX_LABEL_CHARS);

    const { charCount, wordCount } = countLiteraryText(plainText);
    const contentSha256 = computeContentSha256({
      title,
      summary,
      locale,
      workType,
      plainText,
    });

    return this.#store.createRevision({
      id: randomUUID(),
      articleId: request.articleId,
      authorId: actorId,
      locale,
      title,
      summary,
      workType,
      contentJson: request.contentJson,
      plainText,
      wordCount,
      charCount,
      contentSha256,
      snapshotReason,
      label,
      createdAtIso: this.#now().toISOString(),
    });
  }

  async listRevisions(
    actorId: string,
    articleId: string,
    localeRaw = 'zh-CN',
    limitRaw = 30,
  ): Promise<readonly PersistedArticleRevisionSummary[]> {
    await this.#assertArticleOwnership(articleId, actorId);
    const locale = localeRaw as PersistedTrustLocale;
    if (!ALLOWED_LOCALES.includes(locale)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid locale.', 400);
    }
    const limit = Math.max(1, Math.min(100, Math.floor(limitRaw)));
    return this.#store.listRevisions(articleId, actorId, locale, limit);
  }

  async getRevision(
    actorId: string,
    articleId: string,
    revisionId: string,
  ): Promise<PersistedArticleRevision> {
    await this.#assertArticleOwnership(articleId, actorId);
    if (!revisionId || revisionId.trim().length === 0) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid revisionId.', 400);
    }
    const revision = await this.#store.getRevisionById(articleId, revisionId, actorId);
    if (!revision) {
      throw new CreatorTrustError('NOT_FOUND', 'Revision snapshot not found.', 404);
    }
    return revision;
  }

  async getRightsAndAttestations(
    actorId: string,
    articleId: string,
  ): Promise<{
    readonly rights: PersistedArticleRights | null;
    readonly attestations: readonly PersistedAuthorshipAttestation[];
  }> {
    await this.#assertArticleOwnership(articleId, actorId);
    const [rights, attestations] = await Promise.all([
      this.#store.getRightsByArticleId(articleId, actorId),
      this.#store.listAttestations(articleId, actorId, 20),
    ]);
    return { rights, attestations };
  }

  async saveRights(
    actorId: string,
    request: UpsertRightsRequest,
  ): Promise<PersistedArticleRights> {
    await this.#assertArticleOwnership(request.articleId, actorId);

    const originalityKind = request.originalityKind as PersistedOriginalityKind;
    if (!ALLOWED_ORIGINALITY_KINDS.includes(originalityKind)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid originalityKind.', 400);
    }
    const licenseCode = request.licenseCode as PersistedLicenseCode;
    if (!ALLOWED_LICENSE_CODES.includes(licenseCode)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid licenseCode.', 400);
    }

    const slug = (request.slug ?? '').trim().slice(0, 180);
    const firstPublishedNote = (request.firstPublishedNote ?? '').trim().slice(0, MAX_NOTE_CHARS);
    const sourceAttribution = (request.sourceAttribution ?? '').trim().slice(0, MAX_NOTE_CHARS);
    const rightsStatement = (request.rightsStatement ?? '').trim().slice(0, MAX_NOTE_CHARS);

    try {
      return await this.#store.upsertRights({
        articleId: request.articleId,
        authorId: actorId,
        slug,
        originalityKind,
        licenseCode,
        allowReprint: Boolean(request.allowReprint),
        allowAiTraining: Boolean(request.allowAiTraining),
        firstPublishedNote,
        sourceAttribution,
        rightsStatement,
        nowIso: this.#now().toISOString(),
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'FORBIDDEN_ARTICLE_RIGHTS') {
        throw new CreatorTrustError(
          'FORBIDDEN',
          'Only the article author may update its rights declaration.',
          403,
        );
      }
      throw error;
    }
  }

  async issueAttestation(
    actorId: string,
    request: IssueAttestationRequest,
  ): Promise<PersistedAuthorshipAttestation> {
    await this.#assertArticleOwnership(request.articleId, actorId);

    const locale = (request.locale ?? 'zh-CN') as PersistedTrustLocale;
    if (!ALLOWED_LOCALES.includes(locale)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid locale.', 400);
    }
    const title = request.title.trim().slice(0, MAX_TITLE_CHARS);
    if (!title) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'title is required to issue an authorship attestation.', 400);
    }
    const plainText = request.plainText.slice(0, MAX_PLAIN_TEXT_CHARS);
    if (plainText.trim().length === 0) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Non-empty manuscript text is required to issue an authorship attestation.', 400);
    }

    const existingRights = await this.#store.getRightsByArticleId(request.articleId, actorId);
    const originalityKind = (request.originalityKind ??
      existingRights?.originalityKind ??
      'original_first') as PersistedOriginalityKind;
    const licenseCode = (request.licenseCode ??
      existingRights?.licenseCode ??
      'ALL_RIGHTS_RESERVED') as PersistedLicenseCode;
    if (!ALLOWED_ORIGINALITY_KINDS.includes(originalityKind)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid originalityKind.', 400);
    }
    if (!ALLOWED_LICENSE_CODES.includes(licenseCode)) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid licenseCode.', 400);
    }
    const allowAiTraining =
      typeof request.allowAiTraining === 'boolean'
        ? request.allowAiTraining
        : (existingRights?.allowAiTraining ?? false);

    const workType = (request.workType ?? 'other') as PersistedWorkType;
    const summary = (request.summary ?? '').trim().slice(0, MAX_SUMMARY_CHARS);
    const authorDisplayName = (request.authorDisplayName ?? '').trim().slice(0, 120);
    const { charCount, wordCount } = countLiteraryText(plainText);
    const contentSha256 = computeContentSha256({
      title,
      summary,
      locale,
      workType,
      plainText,
    });
    const issuedAtIso = this.#now().toISOString();
    const certificateCode = makeCertificateCode(issuedAtIso, contentSha256);
    const payloadSha256 = computeAttestationPayloadSha256({
      certificateCode,
      articleId: request.articleId,
      authorId: actorId,
      authorDisplayName,
      locale,
      title,
      contentSha256,
      originalityKind,
      licenseCode,
      allowAiTraining,
      issuedAtIso,
    });

    return this.#store.createAttestation({
      id: randomUUID(),
      certificateCode,
      articleId: request.articleId,
      authorId: actorId,
      authorDisplayName,
      locale,
      title,
      contentSha256,
      payloadSha256,
      wordCount,
      charCount,
      originalityKind,
      licenseCode,
      allowAiTraining,
      issuedAtIso,
    });
  }

  async getPublicRightsBySlug(slug: string): Promise<{
    readonly rights: PersistedArticleRights;
    readonly latestAttestation: PersistedAuthorshipAttestation | null;
  } | null> {
    const trimmed = slug.trim();
    if (!trimmed || trimmed.length > 200) {
      throw new CreatorTrustError('BAD_USER_INPUT', 'Invalid article slug.', 400);
    }
    return this.#store.getPublicRightsBySlug(trimmed);
  }
}
