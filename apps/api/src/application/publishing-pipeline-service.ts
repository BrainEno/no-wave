/**
 * Literary Issue Publishing Pipeline Service.
 *
 * Orchestrates curated issue assembly, editorial workflow FSM verification,
 * release gate enforcement, idempotent edition freezing, export telemetry,
 * and audited unpublish/rollback operations.
 */

import { createHash } from 'node:crypto';
import {
  deriveCanonicalIssueKey,
  evaluateIssueReleaseGate,
  type IssueReleaseGateDecision,
} from '../domain/publishing-issue-policy.ts';
import {
  createManuscriptWorkflow,
  transitionManuscriptStage,
  type EditorialRole,
  type EditorialStage,
  type ManuscriptWorkflowRecord,
} from '../domain/editorial-workflow-state.ts';
import {
  PublishingObservabilityCollector,
  type PublishingExportFormat,
  type PublishingMetricsSnapshot,
} from '../infrastructure/publishing-observability.ts';

export type IssuePublicationStatus =
  | 'assembling'
  | 'frozen'
  | 'published'
  | 'retracted';

export interface CuratedIssueArticleInput {
  readonly articleId: string;
  readonly slug: string;
  readonly title: string;
  readonly authorName: string;
  readonly section: 'fiction' | 'essay' | 'poetry' | 'translation' | 'criticism';
  readonly wordCount: number;
  readonly openBlockingNotes: number;
  readonly glossaryAuditPassed: boolean;
  readonly stage: EditorialStage;
}

export interface AssembleIssueCommand {
  readonly idempotencyKey: string;
  readonly slug: string;
  readonly title: string;
  readonly volumeNumber: number;
  readonly issueNumber: number;
  readonly editorialNote: string;
  readonly articles: readonly CuratedIssueArticleInput[];
  readonly actorId: string;
  readonly actorRole: EditorialRole;
  readonly nowIso: string;
}

export interface IssueAuditEvent {
  readonly eventId: string;
  readonly action:
    | 'issue_assembled'
    | 'issue_frozen'
    | 'issue_published'
    | 'issue_retracted'
    | 'artifact_exported';
  readonly actorId: string;
  readonly actorRole: EditorialRole;
  readonly timestampIso: string;
  readonly details: string;
}

export interface PublishingIssueRecord {
  readonly issueId: string;
  readonly canonicalKey: string;
  readonly slug: string;
  readonly title: string;
  readonly volumeNumber: number;
  readonly issueNumber: number;
  readonly editorialNote: string;
  readonly status: IssuePublicationStatus;
  readonly articles: readonly CuratedIssueArticleInput[];
  readonly totalWords: number;
  readonly contentDigest: string;
  readonly archiveByteLength: number;
  readonly validationErrors: readonly string[];
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly publishedAtIso?: string;
  readonly retractedAtIso?: string;
  readonly retractionReason?: string;
  readonly auditLog: readonly IssueAuditEvent[];
}

export interface IssuePublishResult {
  readonly ok: boolean;
  readonly replayed: boolean;
  readonly issue?: PublishingIssueRecord;
  readonly gateDecision?: IssueReleaseGateDecision;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface IssueExportCommand {
  readonly issueId: string;
  readonly format: PublishingExportFormat;
  readonly byteLength: number;
  readonly durationMs: number;
  readonly actorId: string;
  readonly actorRole: EditorialRole;
  readonly nowIso: string;
  readonly failedErrorCode?: string;
}

export interface PublishingIssueRepository {
  getById(issueId: string): PublishingIssueRecord | null;
  getByCanonicalKey(canonicalKey: string): PublishingIssueRecord | null;
  getByIdempotencyKey(idempotencyKey: string): PublishingIssueRecord | null;
  save(record: PublishingIssueRecord, idempotencyKey?: string): void;
  listAll(): PublishingIssueRecord[];
}

export class InMemoryPublishingIssueRepository implements PublishingIssueRepository {
  private readonly byId = new Map<string, PublishingIssueRecord>();
  private readonly byCanonicalKey = new Map<string, string>();
  private readonly byIdempotencyKey = new Map<string, string>();

  getById(issueId: string): PublishingIssueRecord | null {
    return this.byId.get(issueId) ?? null;
  }

  getByCanonicalKey(canonicalKey: string): PublishingIssueRecord | null {
    const id = this.byCanonicalKey.get(canonicalKey);
    return id ? (this.byId.get(id) ?? null) : null;
  }

  getByIdempotencyKey(idempotencyKey: string): PublishingIssueRecord | null {
    const id = this.byIdempotencyKey.get(idempotencyKey);
    return id ? (this.byId.get(id) ?? null) : null;
  }

  save(record: PublishingIssueRecord, idempotencyKey?: string): void {
    this.byId.set(record.issueId, record);
    this.byCanonicalKey.set(record.canonicalKey, record.issueId);
    if (idempotencyKey) {
      this.byIdempotencyKey.set(idempotencyKey, record.issueId);
    }
  }

  listAll(): PublishingIssueRecord[] {
    return Array.from(this.byId.values()).sort((a, b) =>
      b.createdAtIso.localeCompare(a.createdAtIso),
    );
  }
}

function computeEditionDigest(
  canonicalKey: string,
  editorialNote: string,
  articles: readonly CuratedIssueArticleInput[],
): string {
  const payload = JSON.stringify({
    canonicalKey,
    editorialNote: editorialNote.trim(),
    articles: articles.map((a) => ({
      id: a.articleId,
      slug: a.slug,
      words: a.wordCount,
      section: a.section,
    })),
  });
  return createHash('sha256').update(payload).digest('hex');
}

function estimateArchiveBytes(
  editorialNote: string,
  articles: readonly CuratedIssueArticleInput[],
): number {
  const noteBytes = Buffer.byteLength(editorialNote, 'utf8');
  const articleBytes = articles.reduce((sum, a) => sum + Math.max(512, a.wordCount * 6), 0);
  // Base EPUB container + NCX/NAV + CSS + metadata overhead (~16 KiB)
  return 16_384 + noteBytes + articleBytes;
}

function validateArticleReadiness(articles: readonly CuratedIssueArticleInput[]): string[] {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const seenSlugs = new Set<string>();

  for (const article of articles) {
    if (seenIds.has(article.articleId)) {
      errors.push(`DUPLICATE_ARTICLE_ID:${article.articleId}`);
    }
    seenIds.add(article.articleId);

    if (seenSlugs.has(article.slug)) {
      errors.push(`DUPLICATE_ARTICLE_SLUG:${article.slug}`);
    }
    seenSlugs.add(article.slug);

    if (article.openBlockingNotes > 0) {
      errors.push(`UNRESOLVED_BLOCKING_NOTES:${article.articleId}:${article.openBlockingNotes}`);
    }
    if (!article.glossaryAuditPassed) {
      errors.push(`GLOSSARY_AUDIT_FAILED:${article.articleId}`);
    }
    if (article.stage !== 'proofread' && article.stage !== 'scheduled' && article.stage !== 'published') {
      errors.push(`ARTICLE_STAGE_NOT_READY:${article.articleId}:${article.stage}`);
    }
  }

  return errors;
}

export class PublishingPipelineService {
  private readonly repo: PublishingIssueRepository;
  private readonly observability: PublishingObservabilityCollector;
  private readonly workflows = new Map<string, ManuscriptWorkflowRecord>();
  private eventSeq = 0;

  constructor(options?: {
    repository?: PublishingIssueRepository;
    observability?: PublishingObservabilityCollector;
  }) {
    this.repo = options?.repository ?? new InMemoryPublishingIssueRepository();
    this.observability = options?.observability ?? new PublishingObservabilityCollector();
  }

  private nextEventId(): string {
    this.eventSeq += 1;
    return `pub-evt-${this.eventSeq}`;
  }

  /**
   * Assembles a curated literary issue with deterministic idempotency and
   * article-level editorial readiness checks.
   */
  assembleIssue(cmd: AssembleIssueCommand): IssuePublishResult {
    const existingByKey = this.repo.getByIdempotencyKey(cmd.idempotencyKey);
    if (existingByKey) {
      return { ok: true, replayed: true, issue: existingByKey };
    }

    if (cmd.actorRole !== 'managing_editor' && cmd.actorRole !== 'admin') {
      return {
        ok: false,
        replayed: false,
        errorCode: 'FORBIDDEN_ROLE',
        errorMessage: 'Only managing editors or admins may assemble a literary issue.',
      };
    }

    const canonicalKey = deriveCanonicalIssueKey(
      cmd.volumeNumber,
      cmd.issueNumber,
      cmd.slug,
    );
    const conflict = this.repo.getByCanonicalKey(canonicalKey);
    if (conflict) {
      return {
        ok: false,
        replayed: false,
        errorCode: 'CANONICAL_KEY_CONFLICT',
        errorMessage: `Issue ${canonicalKey} already exists.`,
      };
    }

    const totalWords = cmd.articles.reduce((sum, a) => sum + Math.max(0, a.wordCount), 0);
    const validationErrors = validateArticleReadiness(cmd.articles);
    const archiveByteLength = estimateArchiveBytes(cmd.editorialNote, cmd.articles);
    const contentDigest = computeEditionDigest(canonicalKey, cmd.editorialNote, cmd.articles);

    const record: PublishingIssueRecord = {
      issueId: `iss_${contentDigest.slice(0, 16)}`,
      canonicalKey,
      slug: cmd.slug,
      title: cmd.title.trim(),
      volumeNumber: cmd.volumeNumber,
      issueNumber: cmd.issueNumber,
      editorialNote: cmd.editorialNote.trim(),
      status: 'assembling',
      articles: [...cmd.articles],
      totalWords,
      contentDigest,
      archiveByteLength,
      validationErrors,
      createdAtIso: cmd.nowIso,
      updatedAtIso: cmd.nowIso,
      auditLog: [
        {
          eventId: this.nextEventId(),
          action: 'issue_assembled',
          actorId: cmd.actorId,
          actorRole: cmd.actorRole,
          timestampIso: cmd.nowIso,
          details: `Assembled ${cmd.articles.length} entries (${totalWords} words).`,
        },
      ],
    };

    for (const article of cmd.articles) {
      if (!this.workflows.has(article.articleId)) {
        const wf = createManuscriptWorkflow(article.articleId, cmd.nowIso);
        wf.stage = article.stage;
        wf.openBlockingNotes = article.openBlockingNotes;
        wf.glossaryAuditPassed = article.glossaryAuditPassed;
        this.workflows.set(article.articleId, wf);
      }
    }

    this.repo.save(record, cmd.idempotencyKey);
    return { ok: true, replayed: false, issue: record };
  }

  /**
   * Freezes an assembling issue after verifying backend release gates so no
   * silent content drift can occur between preflight and publication.
   */
  freezeIssue(params: {
    readonly issueId: string;
    readonly actorId: string;
    readonly actorRole: EditorialRole;
    readonly nowIso: string;
  }): IssuePublishResult {
    const existing = this.repo.getById(params.issueId);
    if (!existing) {
      return {
        ok: false,
        replayed: false,
        errorCode: 'ISSUE_NOT_FOUND',
        errorMessage: `Issue ${params.issueId} was not found.`,
      };
    }

    if (existing.status === 'frozen') {
      return { ok: true, replayed: true, issue: existing };
    }
    if (existing.status !== 'assembling') {
      return {
        ok: false,
        replayed: false,
        errorCode: 'INVALID_STATUS_TRANSITION',
        errorMessage: `Cannot freeze issue in status ${existing.status}.`,
      };
    }

    const gateDecision = evaluateIssueReleaseGate({
      slug: existing.slug,
      volumeNumber: existing.volumeNumber,
      issueNumber: existing.issueNumber,
      entryCount: existing.articles.length,
      totalWords: existing.totalWords,
      archiveByteLength: existing.archiveByteLength,
      hasEditorialNote: existing.editorialNote.length >= 20,
      hasValidationErrors: existing.validationErrors.length > 0,
    });

    if (!gateDecision.allowed) {
      this.observability.recordExport({
        format: 'epub',
        outcome: 'rejected',
        durationMs: 1,
      });
      return {
        ok: false,
        replayed: false,
        issue: existing,
        gateDecision,
        errorCode: 'RELEASE_GATE_BLOCKED',
        errorMessage: gateDecision.reasons.join(' '),
      };
    }

    const updated: PublishingIssueRecord = {
      ...existing,
      status: 'frozen',
      updatedAtIso: params.nowIso,
      auditLog: [
        ...existing.auditLog,
        {
          eventId: this.nextEventId(),
          action: 'issue_frozen',
          actorId: params.actorId,
          actorRole: params.actorRole,
          timestampIso: params.nowIso,
          details: `Edition frozen with digest ${existing.contentDigest.slice(0, 12)}.`,
        },
      ],
    };

    this.repo.save(updated);
    return { ok: true, replayed: false, issue: updated, gateDecision };
  }

  /**
   * Publishes a frozen issue and transitions all constituent manuscripts to
   * `published` via the editorial workflow FSM.
   */
  publishIssue(params: {
    readonly issueId: string;
    readonly actorId: string;
    readonly actorRole: EditorialRole;
    readonly nowIso: string;
  }): IssuePublishResult {
    const existing = this.repo.getById(params.issueId);
    if (!existing) {
      return {
        ok: false,
        replayed: false,
        errorCode: 'ISSUE_NOT_FOUND',
        errorMessage: `Issue ${params.issueId} was not found.`,
      };
    }

    if (existing.status === 'published') {
      return { ok: true, replayed: true, issue: existing };
    }
    if (existing.status !== 'frozen') {
      return {
        ok: false,
        replayed: false,
        errorCode: 'ISSUE_NOT_FROZEN',
        errorMessage: 'Issue must be frozen before publication.',
      };
    }
    if (params.actorRole !== 'managing_editor' && params.actorRole !== 'admin') {
      return {
        ok: false,
        replayed: false,
        errorCode: 'FORBIDDEN_ROLE',
        errorMessage: 'Only managing editors or admins may publish an issue.',
      };
    }

    for (const article of existing.articles) {
      const wf = this.workflows.get(article.articleId);
      if (wf && wf.stage !== 'published') {
        const res = transitionManuscriptStage(wf, {
          targetStage: 'published',
          actorId: params.actorId,
          actorRole: params.actorRole,
          timestampIso: params.nowIso,
          note: `Published in issue ${existing.canonicalKey}`,
        });
        if (!res.ok) {
          return {
            ok: false,
            replayed: false,
            issue: existing,
            errorCode: res.reasonCode ?? 'WORKFLOW_TRANSITION_FAILED',
            errorMessage: `Article ${article.articleId} failed FSM publish transition.`,
          };
        }
        this.workflows.set(article.articleId, res.record);
      }
    }

    const updated: PublishingIssueRecord = {
      ...existing,
      status: 'published',
      publishedAtIso: params.nowIso,
      updatedAtIso: params.nowIso,
      auditLog: [
        ...existing.auditLog,
        {
          eventId: this.nextEventId(),
          action: 'issue_published',
          actorId: params.actorId,
          actorRole: params.actorRole,
          timestampIso: params.nowIso,
          details: `Published ${existing.canonicalKey} (${existing.articles.length} works).`,
        },
      ],
    };

    this.repo.save(updated);
    return { ok: true, replayed: false, issue: updated };
  }

  /**
   * Retracts a published issue with a mandatory editorial reason and preserves
   * the full immutable audit trail.
   */
  retractIssue(params: {
    readonly issueId: string;
    readonly reason: string;
    readonly actorId: string;
    readonly actorRole: EditorialRole;
    readonly nowIso: string;
  }): IssuePublishResult {
    const existing = this.repo.getById(params.issueId);
    if (!existing) {
      return {
        ok: false,
        replayed: false,
        errorCode: 'ISSUE_NOT_FOUND',
        errorMessage: `Issue ${params.issueId} was not found.`,
      };
    }

    if (params.actorRole !== 'admin' && params.actorRole !== 'managing_editor') {
      return {
        ok: false,
        replayed: false,
        errorCode: 'FORBIDDEN_ROLE',
        errorMessage: 'Only managing editors or admins may retract a published issue.',
      };
    }

    const trimmedReason = params.reason.trim();
    if (trimmedReason.length < 10) {
      return {
        ok: false,
        replayed: false,
        errorCode: 'RETRACTION_REASON_TOO_SHORT',
        errorMessage: 'Retraction reason must be at least 10 characters.',
      };
    }

    if (existing.status === 'retracted') {
      return { ok: true, replayed: true, issue: existing };
    }
    if (existing.status !== 'published') {
      return {
        ok: false,
        replayed: false,
        errorCode: 'INVALID_STATUS_TRANSITION',
        errorMessage: 'Only published issues can be retracted.',
      };
    }

    const updated: PublishingIssueRecord = {
      ...existing,
      status: 'retracted',
      retractedAtIso: params.nowIso,
      retractionReason: trimmedReason,
      updatedAtIso: params.nowIso,
      auditLog: [
        ...existing.auditLog,
        {
          eventId: this.nextEventId(),
          action: 'issue_retracted',
          actorId: params.actorId,
          actorRole: params.actorRole,
          timestampIso: params.nowIso,
          details: `Retracted: ${trimmedReason}`,
        },
      ],
    };

    this.repo.save(updated);
    return { ok: true, replayed: false, issue: updated };
  }

  /**
   * Records an artifact export (EPUB, print HTML, BibTeX, colophon) and emits
   * bounded-cardinality observability metrics.
   */
  recordArtifactExport(cmd: IssueExportCommand): IssuePublishResult {
    const existing = this.repo.getById(cmd.issueId);
    if (!existing) {
      this.observability.recordExport({
        format: cmd.format,
        outcome: 'rejected',
        durationMs: cmd.durationMs,
      });
      return {
        ok: false,
        replayed: false,
        errorCode: 'ISSUE_NOT_FOUND',
        errorMessage: `Issue ${cmd.issueId} was not found.`,
      };
    }

    if (cmd.failedErrorCode) {
      this.observability.recordExport({
        format: cmd.format,
        outcome: 'error',
        durationMs: cmd.durationMs,
        errorCode: cmd.failedErrorCode,
      });
      return {
        ok: false,
        replayed: false,
        issue: existing,
        errorCode: cmd.failedErrorCode,
        errorMessage: `Export failed for format ${cmd.format}.`,
      };
    }

    this.observability.recordExport({
      format: cmd.format,
      outcome: 'ok',
      durationMs: cmd.durationMs,
      byteLength: cmd.byteLength,
    });

    const updated: PublishingIssueRecord = {
      ...existing,
      updatedAtIso: cmd.nowIso,
      auditLog: [
        ...existing.auditLog,
        {
          eventId: this.nextEventId(),
          action: 'artifact_exported',
          actorId: cmd.actorId,
          actorRole: cmd.actorRole,
          timestampIso: cmd.nowIso,
          details: `Exported ${cmd.format} (${cmd.byteLength} bytes in ${cmd.durationMs}ms).`,
        },
      ],
    };

    this.repo.save(updated);
    return { ok: true, replayed: false, issue: updated };
  }

  getIssue(issueId: string): PublishingIssueRecord | null {
    return this.repo.getById(issueId);
  }

  listIssues(): PublishingIssueRecord[] {
    return this.repo.listAll();
  }

  getMetricsSnapshot(): PublishingMetricsSnapshot {
    return this.observability.snapshot();
  }

  renderPrometheusMetrics(): string {
    return this.observability.formatPrometheus();
  }
}
