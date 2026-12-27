/**
 * Durable Editorial Submissions, Double-Blind Peer Review & Serialization Service.
 *
 * Enforces:
 * - Multi-publication ownership & strict tenant isolation
 * - Deterministic PII redaction for double-blind reading packets
 * - Conflict-of-interest (COI) guardrails on reader assignment
 * - Strict view projection separating Editor, Assigned Reviewer (blind), and Author (no confidential notes)
 * - Round-scoped weighted quorum consensus & SLA breach auditing
 * - Persistent serialized work chapter release planning
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { evaluateSubmissionResponseSla } from '../domain/submission-review-policy.ts';
import type {
  PersistedBallotVote,
  PersistedChapterAccessTier,
  PersistedReaderRole,
  PersistedSerialCadence,
  PersistedSerialChapter,
  PersistedSerializationPlan,
  PersistedSubmissionAssignment,
  PersistedSubmissionAuditEntry,
  PersistedSubmissionBallot,
  PersistedSubmissionLanguage,
  PersistedSubmissionRecord,
  PersistedSubmissionStatus,
  SubmissionsStore,
} from '../persistence/submissions-store.ts';

export interface SubmissionsActor {
  readonly userId: string;
  readonly displayName?: string;
  readonly email?: string;
  readonly role?: string;
}

export type SubmissionViewerRole = 'editor' | 'reviewer' | 'author';

export interface SubmissionConsensusView {
  readonly revisionRound: number;
  readonly ballotCount: number;
  readonly requiredReaders: number;
  readonly quorumReached: boolean;
  readonly weightedScore: number;
  readonly isSplitDecision: boolean;
  readonly recommendation: 'accept' | 'revision_requested' | 'decline' | 'pending_quorum';
}

export interface SubmissionSlaView {
  readonly elapsedDays: number;
  readonly state: 'on_track' | 'warning' | 'breached';
}

export interface SubmissionBallotView {
  readonly id: string;
  readonly readerRole: PersistedReaderRole;
  readonly readerLabel: string;
  readonly readerUserId?: string;
  readonly revisionRound: number;
  readonly voice: number;
  readonly structure: number;
  readonly originality: number;
  readonly craft: number;
  readonly thematicFit: number;
  readonly vote: PersistedBallotVote;
  readonly confidentialNote?: string;
  readonly authorFeedback: string;
  readonly submittedAtIso: string;
  readonly updatedAtIso: string;
}

export interface SubmissionView {
  readonly id: string;
  readonly publicationId: string;
  readonly blindToken: string;
  readonly viewerRole: SubmissionViewerRole;
  readonly title: string;
  readonly genre: string;
  readonly wordCount: number;
  readonly language: PersistedSubmissionLanguage;
  readonly simultaneousSubmission: boolean;
  readonly status: PersistedSubmissionStatus;
  readonly revisionRound: number;
  readonly requiredReaders: number;
  readonly redactedBodyText: string;
  readonly redactionCount: number;
  readonly bodyText?: string;
  readonly authorUserId?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly authorHandle?: string;
  readonly authorAffiliation?: string;
  readonly decisionNote: string | null;
  readonly submittedAtIso: string;
  readonly updatedAtIso: string;
  readonly decidedAtIso: string | null;
  readonly assignments: readonly {
    readonly id: string;
    readonly readerUserId?: string;
    readonly readerRole: PersistedReaderRole;
    readonly readerAffiliation?: string;
    readonly assignedAtIso: string;
  }[];
  readonly ballots: readonly SubmissionBallotView[];
  readonly consensus: SubmissionConsensusView;
  readonly sla: SubmissionSlaView;
  readonly auditLogs: readonly PersistedSubmissionAuditEntry[];
}

export interface SubmissionsDeskStats {
  readonly totalSubmissions: number;
  readonly received: number;
  readonly underReview: number;
  readonly revisionRequested: number;
  readonly accepted: number;
  readonly declined: number;
  readonly withdrawn: number;
  readonly slaWarningCount: number;
  readonly slaBreachedCount: number;
  readonly activeSerializationPlans: number;
}

export interface SubmissionsDeskSnapshot {
  readonly publication: {
    readonly id: string;
    readonly title: string;
    readonly ownerUserId: string;
  };
  readonly publications: readonly { readonly id: string; readonly title: string }[];
  readonly actor: {
    readonly userId: string;
    readonly isPublicationOwner: boolean;
  };
  readonly stats: SubmissionsDeskStats;
  readonly editorialQueue: readonly SubmissionView[];
  readonly assignedReviews: readonly SubmissionView[];
  readonly mySubmissions: readonly SubmissionView[];
  readonly serializationPlans: readonly PersistedSerializationPlan[];
}

export interface ServiceResult<T> {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly data?: T;
  readonly replayed?: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface SubmitManuscriptInput {
  readonly publicationId?: string;
  readonly idempotencyKey?: string;
  readonly authorName: string;
  readonly authorEmail?: string;
  readonly authorHandle?: string;
  readonly authorAffiliation?: string;
  readonly title: string;
  readonly bodyText: string;
  readonly genre: string;
  readonly language?: PersistedSubmissionLanguage;
  readonly simultaneousSubmission?: boolean;
  readonly requiredReaders?: number;
}

export interface AssignReadersCommandInput {
  readonly submissionId: string;
  readonly readers: readonly {
    readonly readerUserId: string;
    readonly readerRole: PersistedReaderRole;
    readonly readerAffiliation?: string;
  }[];
}

export interface RecordBallotCommandInput {
  readonly submissionId: string;
  readonly readerRole?: PersistedReaderRole;
  readonly voice: number;
  readonly structure: number;
  readonly originality: number;
  readonly craft: number;
  readonly thematicFit: number;
  readonly vote: PersistedBallotVote;
  readonly confidentialNote?: string;
  readonly authorFeedback?: string;
}

export interface RecordDecisionCommandInput {
  readonly submissionId: string;
  readonly decision: 'accepted' | 'revision_requested' | 'declined';
  readonly decisionNote: string;
}

export interface SubmitRevisionCommandInput {
  readonly submissionId: string;
  readonly title?: string;
  readonly bodyText: string;
}

export interface SaveSerializationPlanInput {
  readonly id?: string;
  readonly publicationId?: string;
  readonly seriesSlug: string;
  readonly seriesTitle: string;
  readonly authorName: string;
  readonly cadence: PersistedSerialCadence;
  readonly launchDateIso: string;
  readonly chapters: readonly PersistedSerialChapter[];
}

const VALID_LANGUAGES = new Set<PersistedSubmissionLanguage>(['zh-CN', 'zh-TW', 'en']);
const VALID_ROLES = new Set<PersistedReaderRole>([
  'first_reader',
  'genre_editor',
  'managing_editor',
  'guest_critic',
]);
const VALID_VOTES = new Set<PersistedBallotVote>([
  'strong_yes',
  'yes',
  'neutral',
  'no',
  'strong_no',
]);
const VALID_CADENCES = new Set<PersistedSerialCadence>(['weekly', 'biweekly', 'monthly']);
const VALID_ACCESS_TIERS = new Set<PersistedChapterAccessTier>([
  'public',
  'subscriber_early',
  'member_only',
]);
const TERMINAL_STATUSES = new Set<PersistedSubmissionStatus>([
  'accepted',
  'declined',
  'withdrawn',
]);
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const ROLE_WEIGHT: Record<PersistedReaderRole, number> = {
  first_reader: 1.0,
  genre_editor: 1.25,
  managing_editor: 1.5,
  guest_critic: 1.15,
};

const VOTE_SCORE: Record<PersistedBallotVote, number> = {
  strong_yes: 2,
  yes: 1,
  neutral: 0,
  no: -1,
  strong_no: -2,
};

function isAdmin(actor: SubmissionsActor): boolean {
  return actor.role === 'admin' || actor.role === 'editor';
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deterministic linear-time PII redaction for double-blind reading packets.
 */
export function redactBlindManuscript(input: {
  readonly bodyText: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly authorHandle: string;
  readonly authorAffiliation: string;
}): { readonly redactedBodyText: string; readonly redactionCount: number } {
  let output = input.bodyText;
  let count = 0;

  const literalTargets: Array<{ value: string; placeholder: string }> = [
    { value: input.authorEmail.trim(), placeholder: '[REDACTED_EMAIL]' },
    { value: input.authorHandle.trim(), placeholder: '[REDACTED_HANDLE]' },
    { value: input.authorName.trim(), placeholder: '[REDACTED_AUTHOR]' },
    { value: input.authorAffiliation.trim(), placeholder: '[REDACTED_AFFILIATION]' },
  ].filter((t) => t.value.length >= 2);

  // Longest literals first to prevent partial replacements.
  literalTargets.sort((a, b) => b.value.length - a.value.length);

  for (const target of literalTargets) {
    const pattern = new RegExp(escapeRegExp(target.value), 'gi');
    output = output.replace(pattern, () => {
      count += 1;
      return target.placeholder;
    });
  }

  // Generic email addresses remaining in manuscript body.
  const emailPattern = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,128}\.[A-Za-z]{2,24}\b/g;
  output = output.replace(emailPattern, () => {
    count += 1;
    return '[REDACTED_EMAIL]';
  });

  // Generic @handles remaining in manuscript body (preceded by whitespace or punctuation).
  const handlePattern = /(^|[\s(（【,:;])@[A-Za-z0-9_.-]{2,40}\b/g;
  output = output.replace(handlePattern, (_match, prefix: string) => {
    count += 1;
    return `${prefix}[REDACTED_HANDLE]`;
  });

  // Generic URLs (personal websites, portfolios, social links).
  const urlPattern = /https?:\/\/[^\s)）\]】,"'<>]{3,200}/gi;
  output = output.replace(urlPattern, () => {
    count += 1;
    return '[REDACTED_URL]';
  });

  // Generic phone numbers (international or local segmented digits).
  const phonePattern = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{4}\b/g;
  output = output.replace(phonePattern, () => {
    count += 1;
    return '[REDACTED_PHONE]';
  });

  return { redactedBodyText: output, redactionCount: count };
}

export function countManuscriptWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  const cjkMatches = trimmed.match(/[\u4E00-\u9FFF\u3400-\u4DBF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const latinText = trimmed.replace(/[\u4E00-\u9FFF\u3400-\u4DBF]/g, ' ').trim();
  const latinWords = latinText.length > 0 ? latinText.split(/\s+/).filter(Boolean).length : 0;
  return Math.max(1, cjkCount + latinWords);
}

export function computeConsensus(
  record: PersistedSubmissionRecord,
): SubmissionConsensusView {
  const roundBallots = record.ballots.filter((b) => b.revisionRound === record.revisionRound);
  const ballotCount = roundBallots.length;
  const quorumReached = ballotCount >= record.requiredReaders;

  if (ballotCount === 0) {
    return {
      revisionRound: record.revisionRound,
      ballotCount: 0,
      requiredReaders: record.requiredReaders,
      quorumReached: false,
      weightedScore: 0,
      isSplitDecision: false,
      recommendation: 'pending_quorum',
    };
  }

  let totalWeight = 0;
  let weightedSum = 0;
  let voteSum = 0;
  let hasPositive = false;
  let hasNegative = false;
  const averages: number[] = [];

  for (const b of roundBallots) {
    const avg = (b.voice + b.structure + b.originality + b.craft + b.thematicFit) / 5;
    averages.push(avg);
    const weight = ROLE_WEIGHT[b.readerRole] ?? 1.0;
    totalWeight += weight;
    weightedSum += avg * weight;
    voteSum += VOTE_SCORE[b.vote] * weight;
    if (b.vote === 'strong_yes' || b.vote === 'yes') hasPositive = true;
    if (b.vote === 'strong_no' || b.vote === 'no') hasNegative = true;
  }

  const weightedScore = totalWeight > 0 ? Number((weightedSum / totalWeight).toFixed(2)) : 0;
  const normalizedVote = totalWeight > 0 ? voteSum / totalWeight : 0;
  const maxAvg = Math.max(...averages);
  const minAvg = Math.min(...averages);
  const isSplitDecision = ballotCount >= 2 && ((hasPositive && hasNegative) || maxAvg - minAvg >= 1.5);

  let recommendation: SubmissionConsensusView['recommendation'] = 'pending_quorum';
  if (quorumReached) {
    if (weightedScore >= 4.0 && normalizedVote >= 0.75 && !isSplitDecision) {
      recommendation = 'accept';
    } else if (weightedScore >= 3.0 && normalizedVote >= -0.25) {
      recommendation = 'revision_requested';
    } else {
      recommendation = 'decline';
    }
  }

  return {
    revisionRound: record.revisionRound,
    ballotCount,
    requiredReaders: record.requiredReaders,
    quorumReached,
    weightedScore,
    isSplitDecision,
    recommendation,
  };
}

function computeSlaView(record: PersistedSubmissionRecord, nowIso: string): SubmissionSlaView {
  const isClosed = TERMINAL_STATUSES.has(record.status);
  const evaluation = evaluateSubmissionResponseSla(
    record.submittedAtIso,
    isClosed && record.decidedAtIso ? record.decidedAtIso : nowIso,
  );
  const state: SubmissionSlaView['state'] = evaluation.breached
    ? 'breached'
    : evaluation.warning
      ? 'warning'
      : 'on_track';
  return {
    elapsedDays: Math.max(0, Math.round(evaluation.daysElapsed)),
    state,
  };
}

function projectSubmission(
  record: PersistedSubmissionRecord,
  viewerRole: SubmissionViewerRole,
  viewerUserId: string,
  nowIso: string,
): SubmissionView {
  const consensus = computeConsensus(record);
  const sla = computeSlaView(record, nowIso);

  if (viewerRole === 'editor') {
    return {
      id: record.id,
      publicationId: record.publicationId,
      blindToken: record.blindToken,
      viewerRole: 'editor',
      title: record.title,
      genre: record.genre,
      wordCount: record.wordCount,
      language: record.language,
      simultaneousSubmission: record.simultaneousSubmission,
      status: record.status,
      revisionRound: record.revisionRound,
      requiredReaders: record.requiredReaders,
      redactedBodyText: record.redactedBodyText,
      redactionCount: record.redactionCount,
      bodyText: record.bodyText,
      authorUserId: record.authorUserId,
      authorName: record.authorName,
      authorEmail: record.authorEmail,
      authorHandle: record.authorHandle,
      authorAffiliation: record.authorAffiliation,
      decisionNote: record.decisionNote,
      submittedAtIso: record.submittedAtIso,
      updatedAtIso: record.updatedAtIso,
      decidedAtIso: record.decidedAtIso,
      assignments: record.assignments.map((a) => ({
        id: a.id,
        readerUserId: a.readerUserId,
        readerRole: a.readerRole,
        readerAffiliation: a.readerAffiliation,
        assignedAtIso: a.assignedAtIso,
      })),
      ballots: record.ballots.map((b, idx) => ({
        id: b.id,
        readerRole: b.readerRole,
        readerLabel: `Reader #${idx + 1} (${b.readerUserId})`,
        readerUserId: b.readerUserId,
        revisionRound: b.revisionRound,
        voice: b.voice,
        structure: b.structure,
        originality: b.originality,
        craft: b.craft,
        thematicFit: b.thematicFit,
        vote: b.vote,
        confidentialNote: b.confidentialNote,
        authorFeedback: b.authorFeedback,
        submittedAtIso: b.submittedAtIso,
        updatedAtIso: b.updatedAtIso,
      })),
      consensus,
      sla,
      auditLogs: record.auditLogs,
    };
  }

  if (viewerRole === 'reviewer') {
    // Strict double-blind projection: ZERO author PII, ZERO unredacted bodyText.
    const visibleBallots = record.ballots
      .filter((b) => b.readerUserId === viewerUserId)
      .map((b) => ({
        id: b.id,
        readerRole: b.readerRole,
        readerLabel: 'Your Ballot',
        revisionRound: b.revisionRound,
        voice: b.voice,
        structure: b.structure,
        originality: b.originality,
        craft: b.craft,
        thematicFit: b.thematicFit,
        vote: b.vote,
        confidentialNote: b.confidentialNote,
        authorFeedback: b.authorFeedback,
        submittedAtIso: b.submittedAtIso,
        updatedAtIso: b.updatedAtIso,
      }));

    return {
      id: record.id,
      publicationId: record.publicationId,
      blindToken: record.blindToken,
      viewerRole: 'reviewer',
      title: record.title,
      genre: record.genre,
      wordCount: record.wordCount,
      language: record.language,
      simultaneousSubmission: record.simultaneousSubmission,
      status: record.status,
      revisionRound: record.revisionRound,
      requiredReaders: record.requiredReaders,
      redactedBodyText: record.redactedBodyText,
      redactionCount: record.redactionCount,
      decisionNote: null,
      submittedAtIso: record.submittedAtIso,
      updatedAtIso: record.updatedAtIso,
      decidedAtIso: record.decidedAtIso,
      assignments: record.assignments
        .filter((a) => a.readerUserId === viewerUserId)
        .map((a) => ({
          id: a.id,
          readerRole: a.readerRole,
          assignedAtIso: a.assignedAtIso,
        })),
      ballots: visibleBallots,
      consensus,
      sla,
      auditLogs: [],
    };
  }

  // Author view: own manuscript & decision + sanitized authorFeedback ONLY.
  // Never exposes readerUserId or confidentialNote.
  return {
    id: record.id,
    publicationId: record.publicationId,
    blindToken: record.blindToken,
    viewerRole: 'author',
    title: record.title,
    genre: record.genre,
    wordCount: record.wordCount,
    language: record.language,
    simultaneousSubmission: record.simultaneousSubmission,
    status: record.status,
    revisionRound: record.revisionRound,
    requiredReaders: record.requiredReaders,
    redactedBodyText: record.redactedBodyText,
    redactionCount: record.redactionCount,
    bodyText: record.bodyText,
    authorUserId: record.authorUserId,
    authorName: record.authorName,
    authorEmail: record.authorEmail,
    authorHandle: record.authorHandle,
    authorAffiliation: record.authorAffiliation,
    decisionNote: record.decisionNote,
    submittedAtIso: record.submittedAtIso,
    updatedAtIso: record.updatedAtIso,
    decidedAtIso: record.decidedAtIso,
    assignments: [],
    ballots: record.ballots
      .filter((b) => b.authorFeedback.trim().length > 0)
      .map((b, idx) => ({
        id: b.id,
        readerRole: b.readerRole,
        readerLabel: `Anonymous Reader #${idx + 1}`,
        revisionRound: b.revisionRound,
        voice: b.voice,
        structure: b.structure,
        originality: b.originality,
        craft: b.craft,
        thematicFit: b.thematicFit,
        vote: b.vote,
        authorFeedback: b.authorFeedback,
        submittedAtIso: b.submittedAtIso,
        updatedAtIso: b.updatedAtIso,
      })),
    consensus,
    sla,
    auditLogs: record.auditLogs.filter(
      (e) =>
        e.action === 'submitted' ||
        e.action === 'decision_recorded' ||
        e.action === 'revision_submitted' ||
        e.action === 'withdrawn',
    ),
  };
}

export class SubmissionsRuntimeService {
  private readonly store: SubmissionsStore;
  private readonly now: () => Date;

  constructor(options: { readonly store: SubmissionsStore; readonly now?: () => Date }) {
    this.store = options.store;
    this.now = options.now ?? (() => new Date());
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private async resolveOwnedPublication(
    actor: SubmissionsActor,
    requestedPublicationId?: string,
  ): Promise<
    ServiceResult<{ readonly id: string; readonly title: string; readonly ownerUserId: string }>
  > {
    const trimmed = requestedPublicationId?.trim();
    if (trimmed) {
      const owner = await this.store.getPublicationOwner(trimmed);
      if (!owner) {
        return {
          ok: false,
          statusCode: 404,
          errorCode: 'PUBLICATION_NOT_FOUND',
          errorMessage: 'The requested publication does not exist.',
        };
      }
      if (owner !== actor.userId && !isAdmin(actor)) {
        return {
          ok: false,
          statusCode: 403,
          errorCode: 'PUBLICATION_FORBIDDEN',
          errorMessage: 'You do not have editorial access to this publication.',
        };
      }
      const pubs = await this.store.listPublicationsForUser(owner);
      const matched = pubs.find((p) => p.id === trimmed);
      return {
        ok: true,
        statusCode: 200,
        data: { id: trimmed, title: matched?.title ?? trimmed, ownerUserId: owner },
      };
    }

    const ensured = await this.store.ensureDefaultPublicationForUser({
      publicationId: `pub-${actor.userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || randomUUID().slice(0, 8)}`,
      ownerUserId: actor.userId,
      title: actor.displayName ? `${actor.displayName} Editorial` : 'No Wave Editorial',
      nowIso: this.nowIso(),
    });
    return {
      ok: true,
      statusCode: 200,
      data: ensured,
    };
  }

  async getDeskSnapshotForUser(
    actor: SubmissionsActor,
    requestedPublicationId?: string,
  ): Promise<ServiceResult<SubmissionsDeskSnapshot>> {
    const pubRes = await this.resolveOwnedPublication(actor, requestedPublicationId);
    if (!pubRes.ok || !pubRes.data) {
      return {
        ok: false,
        statusCode: pubRes.statusCode,
        errorCode: pubRes.errorCode,
        errorMessage: pubRes.errorMessage,
      };
    }

    const pub = pubRes.data;
    const nowIso = this.nowIso();
    const [publications, rawQueue, rawAssigned, rawAuthored, serializationPlans] =
      await Promise.all([
        this.store.listPublicationsForUser(actor.userId),
        this.store.listSubmissionsForPublication(pub.id, { limit: 100 }),
        this.store.listSubmissionsForReader(actor.userId, { limit: 100 }),
        this.store.listSubmissionsForAuthor(actor.userId, { limit: 100 }),
        this.store.listSerializationPlans(pub.id),
      ]);

    const editorialQueue = rawQueue.map((r) => projectSubmission(r, 'editor', actor.userId, nowIso));
    const assignedReviews = rawAssigned.map((r) =>
      projectSubmission(r, 'reviewer', actor.userId, nowIso),
    );
    const mySubmissions = rawAuthored.map((r) =>
      projectSubmission(r, 'author', actor.userId, nowIso),
    );

    const stats: SubmissionsDeskStats = {
      totalSubmissions: editorialQueue.length,
      received: editorialQueue.filter((s) => s.status === 'received').length,
      underReview: editorialQueue.filter((s) => s.status === 'under_review').length,
      revisionRequested: editorialQueue.filter((s) => s.status === 'revision_requested').length,
      accepted: editorialQueue.filter((s) => s.status === 'accepted').length,
      declined: editorialQueue.filter((s) => s.status === 'declined').length,
      withdrawn: editorialQueue.filter((s) => s.status === 'withdrawn').length,
      slaWarningCount: editorialQueue.filter((s) => s.sla.state === 'warning').length,
      slaBreachedCount: editorialQueue.filter((s) => s.sla.state === 'breached').length,
      activeSerializationPlans: serializationPlans.length,
    };

    return {
      ok: true,
      statusCode: 200,
      data: {
        publication: pub,
        publications,
        actor: {
          userId: actor.userId,
          isPublicationOwner: pub.ownerUserId === actor.userId || isAdmin(actor),
        },
        stats,
        editorialQueue,
        assignedReviews,
        mySubmissions,
        serializationPlans,
      },
    };
  }

  async submitManuscript(
    actor: SubmissionsActor,
    input: SubmitManuscriptInput,
  ): Promise<ServiceResult<SubmissionView>> {
    const title = input.title.trim();
    const bodyText = input.bodyText.trim();
    const authorName = input.authorName.trim();
    const genre = input.genre.trim();
    const language: PersistedSubmissionLanguage = input.language ?? 'zh-CN';

    if (title.length < 2 || title.length > 200) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_TITLE',
        errorMessage: 'Manuscript title must be between 2 and 200 characters.',
      };
    }
    if (bodyText.length < 20 || bodyText.length > 250_000) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_BODY',
        errorMessage: 'Manuscript body must be between 20 and 250,000 characters.',
      };
    }
    if (authorName.length < 1 || authorName.length > 120) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_AUTHOR_NAME',
        errorMessage: 'Author name is required.',
      };
    }
    if (genre.length < 1 || genre.length > 64) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_GENRE',
        errorMessage: 'Genre is required.',
      };
    }
    if (!VALID_LANGUAGES.has(language)) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_LANGUAGE',
        errorMessage: 'Unsupported manuscript language.',
      };
    }

    const requiredReaders = Math.min(7, Math.max(1, Math.trunc(input.requiredReaders ?? 2)));
    let publicationId = input.publicationId?.trim();
    if (publicationId) {
      const owner = await this.store.getPublicationOwner(publicationId);
      if (!owner) {
        return {
          ok: false,
          statusCode: 404,
          errorCode: 'PUBLICATION_NOT_FOUND',
          errorMessage: 'Target publication does not exist.',
        };
      }
    } else {
      const pubRes = await this.resolveOwnedPublication(actor);
      if (!pubRes.ok || !pubRes.data) {
        return {
          ok: false,
          statusCode: pubRes.statusCode,
          errorCode: pubRes.errorCode,
          errorMessage: pubRes.errorMessage,
        };
      }
      publicationId = pubRes.data.id;
    }

    const authorEmail = (input.authorEmail ?? actor.email ?? '').trim();
    const authorHandle = (input.authorHandle ?? '').trim();
    const authorAffiliation = (input.authorAffiliation ?? '').trim();
    const { redactedBodyText, redactionCount } = redactBlindManuscript({
      bodyText,
      authorName,
      authorEmail,
      authorHandle,
      authorAffiliation,
    });
    const wordCount = countManuscriptWords(bodyText);
    const nowIso = this.nowIso();
    const idempotencyKey =
      input.idempotencyKey && input.idempotencyKey.trim().length > 0
        ? input.idempotencyKey.trim().slice(0, 128)
        : `sub-${randomUUID()}`;
    const blindToken = `NW-BLIND-${randomBytes(6).toString('hex').toUpperCase()}`;

    const created = await this.store.createSubmission({
      id: `sub_${randomUUID()}`,
      publicationId,
      blindToken,
      idempotencyKey,
      authorUserId: actor.userId,
      authorName,
      authorEmail,
      authorHandle,
      authorAffiliation,
      title,
      bodyText,
      redactedBodyText,
      redactionCount,
      genre,
      wordCount,
      language,
      simultaneousSubmission: Boolean(input.simultaneousSubmission),
      requiredReaders,
      auditId: `aud_${randomUUID()}`,
      auditSummary: `Manuscript "${title}" submitted (${wordCount} words, ${redactionCount} PII spans redacted).`,
      nowIso,
    });

    const owner = await this.store.getPublicationOwner(publicationId);
    const viewerRole: SubmissionViewerRole =
      owner === actor.userId || isAdmin(actor) ? 'editor' : 'author';

    return {
      ok: true,
      statusCode: created.replayed ? 200 : 201,
      replayed: created.replayed,
      data: projectSubmission(created.submission, viewerRole, actor.userId, nowIso),
    };
  }

  async getSubmissionForActor(
    actor: SubmissionsActor,
    submissionId: string,
  ): Promise<ServiceResult<SubmissionView>> {
    const record = await this.store.getSubmissionById(submissionId);
    if (!record) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    const owner = await this.store.getPublicationOwner(record.publicationId);
    const nowIso = this.nowIso();
    if (owner === actor.userId || isAdmin(actor)) {
      return {
        ok: true,
        statusCode: 200,
        data: projectSubmission(record, 'editor', actor.userId, nowIso),
      };
    }

    const isAssigned = record.assignments.some((a) => a.readerUserId === actor.userId);
    if (isAssigned) {
      return {
        ok: true,
        statusCode: 200,
        data: projectSubmission(record, 'reviewer', actor.userId, nowIso),
      };
    }

    if (record.authorUserId === actor.userId) {
      return {
        ok: true,
        statusCode: 200,
        data: projectSubmission(record, 'author', actor.userId, nowIso),
      };
    }

    return {
      ok: false,
      statusCode: 403,
      errorCode: 'SUBMISSION_FORBIDDEN',
      errorMessage: 'You are not authorized to view this submission.',
    };
  }

  async assignReaders(
    actor: SubmissionsActor,
    input: AssignReadersCommandInput,
  ): Promise<ServiceResult<SubmissionView>> {
    const record = await this.store.getSubmissionById(input.submissionId);
    if (!record) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    const owner = await this.store.getPublicationOwner(record.publicationId);
    if (owner !== actor.userId && !isAdmin(actor)) {
      return {
        ok: false,
        statusCode: 403,
        errorCode: 'PUBLICATION_FORBIDDEN',
        errorMessage: 'Only the publication editor can assign blind readers.',
      };
    }

    if (TERMINAL_STATUSES.has(record.status)) {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'SUBMISSION_TERMINAL',
        errorMessage: 'Cannot assign readers to a closed submission.',
      };
    }

    if (!Array.isArray(input.readers) || input.readers.length === 0 || input.readers.length > 7) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_READERS',
        errorMessage: 'Provide between 1 and 7 readers to assign.',
      };
    }

    const authorAffilNorm = record.authorAffiliation.trim().toLowerCase();
    const normalizedAssignments: Array<{
      readonly id: string;
      readonly readerUserId: string;
      readonly readerRole: PersistedReaderRole;
      readonly readerAffiliation: string;
    }> = [];
    const seenReaders = new Set<string>();

    for (const reader of input.readers) {
      const readerId = reader.readerUserId.trim();
      if (readerId.length === 0 || readerId.length > 128) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_READER_ID',
          errorMessage: 'Each reader must have a valid user ID.',
        };
      }
      if (!VALID_ROLES.has(reader.readerRole)) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_READER_ROLE',
          errorMessage: `Unsupported reader role: ${reader.readerRole}.`,
        };
      }
      if (readerId === record.authorUserId) {
        return {
          ok: false,
          statusCode: 409,
          errorCode: 'COI_SELF_REVIEW',
          errorMessage: 'Conflict of interest: the author cannot be assigned as a blind reader.',
        };
      }
      const readerAffil = (reader.readerAffiliation ?? '').trim();
      if (authorAffilNorm.length > 0 && readerAffil.toLowerCase() === authorAffilNorm) {
        return {
          ok: false,
          statusCode: 409,
          errorCode: 'COI_AFFILIATION_CONFLICT',
          errorMessage: `Conflict of interest: reader "${readerId}" shares affiliation "${readerAffil}" with the author.`,
        };
      }
      if (seenReaders.has(readerId)) continue;
      seenReaders.add(readerId);
      normalizedAssignments.push({
        id: `asg_${randomUUID()}`,
        readerUserId: readerId,
        readerRole: reader.readerRole,
        readerAffiliation: readerAffil,
      });
    }

    const nowIso = this.nowIso();
    const updated = await this.store.assignReaders({
      submissionId: record.id,
      publicationId: record.publicationId,
      actorUserId: actor.userId,
      assignments: normalizedAssignments,
      auditId: `aud_${randomUUID()}`,
      auditSummary: `Assigned ${normalizedAssignments.length} blind reader(s): ${normalizedAssignments.map((a) => `${a.readerUserId}(${a.readerRole})`).join(', ')}.`,
      nowIso,
    });

    if (!updated) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    return {
      ok: true,
      statusCode: 200,
      data: projectSubmission(updated, 'editor', actor.userId, nowIso),
    };
  }

  async recordBallot(
    actor: SubmissionsActor,
    input: RecordBallotCommandInput,
  ): Promise<ServiceResult<SubmissionView>> {
    const record = await this.store.getSubmissionById(input.submissionId);
    if (!record) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    if (TERMINAL_STATUSES.has(record.status)) {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'SUBMISSION_TERMINAL',
        errorMessage: 'Cannot record a ballot on a closed submission.',
      };
    }

    const owner = await this.store.getPublicationOwner(record.publicationId);
    const isEditor = owner === actor.userId || isAdmin(actor);
    const assignment: PersistedSubmissionAssignment | undefined = record.assignments.find(
      (a) => a.readerUserId === actor.userId,
    );

    if (!assignment && !isEditor) {
      return {
        ok: false,
        statusCode: 403,
        errorCode: 'BALLOT_FORBIDDEN',
        errorMessage: 'Only assigned blind readers or the publication editor can record ballots.',
      };
    }

    if (record.authorUserId === actor.userId) {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'COI_SELF_REVIEW',
        errorMessage: 'Authors cannot submit review ballots on their own manuscripts.',
      };
    }

    const scores = [input.voice, input.structure, input.originality, input.craft, input.thematicFit];
    for (const s of scores) {
      if (!Number.isInteger(s) || s < 1 || s > 5) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_SCORE',
          errorMessage: 'All rubric scores must be integers between 1 and 5.',
        };
      }
    }

    if (!VALID_VOTES.has(input.vote)) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_VOTE',
        errorMessage: 'Invalid ballot vote value.',
      };
    }

    const readerRole: PersistedReaderRole =
      assignment?.readerRole ??
      (input.readerRole && VALID_ROLES.has(input.readerRole) ? input.readerRole : 'managing_editor');

    const nowIso = this.nowIso();
    const updated = await this.store.upsertBallot({
      id: `bal_${randomUUID()}`,
      submissionId: record.id,
      publicationId: record.publicationId,
      readerUserId: actor.userId,
      readerRole,
      revisionRound: record.revisionRound,
      voice: input.voice,
      structure: input.structure,
      originality: input.originality,
      craft: input.craft,
      thematicFit: input.thematicFit,
      vote: input.vote,
      confidentialNote: (input.confidentialNote ?? '').trim().slice(0, 4000),
      authorFeedback: (input.authorFeedback ?? '').trim().slice(0, 4000),
      auditId: `aud_${randomUUID()}`,
      auditSummary: `Round ${record.revisionRound} ballot recorded by ${readerRole} (${input.vote}).`,
      nowIso,
    });

    if (!updated) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    const viewerRole: SubmissionViewerRole = isEditor ? 'editor' : 'reviewer';
    return {
      ok: true,
      statusCode: 200,
      data: projectSubmission(updated, viewerRole, actor.userId, nowIso),
    };
  }

  async recordDecision(
    actor: SubmissionsActor,
    input: RecordDecisionCommandInput,
  ): Promise<ServiceResult<SubmissionView>> {
    const record = await this.store.getSubmissionById(input.submissionId);
    if (!record) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    const owner = await this.store.getPublicationOwner(record.publicationId);
    if (owner !== actor.userId && !isAdmin(actor)) {
      return {
        ok: false,
        statusCode: 403,
        errorCode: 'PUBLICATION_FORBIDDEN',
        errorMessage: 'Only the publication editor can record an editorial decision.',
      };
    }

    if (record.status === 'withdrawn') {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'SUBMISSION_WITHDRAWN',
        errorMessage: 'Cannot record a decision on a withdrawn submission.',
      };
    }

    if (TERMINAL_STATUSES.has(record.status)) {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'SUBMISSION_TERMINAL',
        errorMessage: 'Cannot record a decision on an already closed submission.',
      };
    }

    if (
      input.decision !== 'accepted' &&
      input.decision !== 'revision_requested' &&
      input.decision !== 'declined'
    ) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_DECISION',
        errorMessage: 'Decision must be accepted, revision_requested, or declined.',
      };
    }

    const decisionNote = input.decisionNote.trim().slice(0, 8000);
    const nowIso = this.nowIso();
    const updated = await this.store.recordDecision({
      submissionId: record.id,
      publicationId: record.publicationId,
      actorUserId: actor.userId,
      decision: input.decision,
      decisionNote,
      auditId: `aud_${randomUUID()}`,
      auditSummary: `Editorial decision recorded: ${input.decision}.`,
      nowIso,
    });

    if (!updated) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    return {
      ok: true,
      statusCode: 200,
      data: projectSubmission(updated, 'editor', actor.userId, nowIso),
    };
  }

  async submitRevision(
    actor: SubmissionsActor,
    input: SubmitRevisionCommandInput,
  ): Promise<ServiceResult<SubmissionView>> {
    const record = await this.store.getSubmissionById(input.submissionId);
    if (!record) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    if (record.authorUserId !== actor.userId) {
      return {
        ok: false,
        statusCode: 403,
        errorCode: 'REVISION_FORBIDDEN',
        errorMessage: 'Only the original author can submit a revised manuscript.',
      };
    }

    if (record.status !== 'revision_requested') {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'REVISION_NOT_REQUESTED',
        errorMessage: 'Revisions can only be submitted when status is revision_requested.',
      };
    }

    const bodyText = input.bodyText.trim();
    if (bodyText.length < 20 || bodyText.length > 250_000) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_BODY',
        errorMessage: 'Revised manuscript body must be between 20 and 250,000 characters.',
      };
    }

    const title = (input.title ?? record.title).trim();
    const { redactedBodyText, redactionCount } = redactBlindManuscript({
      bodyText,
      authorName: record.authorName,
      authorEmail: record.authorEmail,
      authorHandle: record.authorHandle,
      authorAffiliation: record.authorAffiliation,
    });
    const wordCount = countManuscriptWords(bodyText);
    const nowIso = this.nowIso();

    const updated = await this.store.submitRevision({
      submissionId: record.id,
      publicationId: record.publicationId,
      actorUserId: actor.userId,
      title,
      bodyText,
      redactedBodyText,
      redactionCount,
      wordCount,
      auditId: `aud_${randomUUID()}`,
      auditSummary: `Author submitted revision round ${record.revisionRound + 1} (${wordCount} words).`,
      nowIso,
    });

    if (!updated) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    return {
      ok: true,
      statusCode: 200,
      data: projectSubmission(updated, 'author', actor.userId, nowIso),
    };
  }

  async withdrawSubmission(
    actor: SubmissionsActor,
    submissionId: string,
  ): Promise<ServiceResult<SubmissionView>> {
    const record = await this.store.getSubmissionById(submissionId);
    if (!record) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    const owner = await this.store.getPublicationOwner(record.publicationId);
    const isEditor = owner === actor.userId || isAdmin(actor);
    if (record.authorUserId !== actor.userId && !isEditor) {
      return {
        ok: false,
        statusCode: 403,
        errorCode: 'WITHDRAW_FORBIDDEN',
        errorMessage: 'Only the author or publication editor can withdraw this submission.',
      };
    }

    if (TERMINAL_STATUSES.has(record.status)) {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'SUBMISSION_TERMINAL',
        errorMessage: 'Cannot withdraw an already closed submission.',
      };
    }

    const nowIso = this.nowIso();
    const updated = await this.store.withdrawSubmission({
      submissionId: record.id,
      publicationId: record.publicationId,
      actorUserId: actor.userId,
      auditId: `aud_${randomUUID()}`,
      auditSummary: `Submission withdrawn by ${actor.userId}.`,
      nowIso,
    });

    if (!updated) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: 'Submission not found.',
      };
    }

    return {
      ok: true,
      statusCode: 200,
      data: projectSubmission(updated, isEditor ? 'editor' : 'author', actor.userId, nowIso),
    };
  }

  async saveSerializationPlan(
    actor: SubmissionsActor,
    input: SaveSerializationPlanInput,
  ): Promise<ServiceResult<PersistedSerializationPlan>> {
    const pubRes = await this.resolveOwnedPublication(actor, input.publicationId);
    if (!pubRes.ok || !pubRes.data) {
      return {
        ok: false,
        statusCode: pubRes.statusCode,
        errorCode: pubRes.errorCode,
        errorMessage: pubRes.errorMessage,
      };
    }

    const seriesSlug = input.seriesSlug.trim().toLowerCase();
    const seriesTitle = input.seriesTitle.trim();
    const authorName = input.authorName.trim();
    const launchDateIso = input.launchDateIso.trim();

    if (!SLUG_PATTERN.test(seriesSlug)) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_SERIES_SLUG',
        errorMessage: 'Series slug must be 2–64 lowercase alphanumeric or hyphen characters.',
      };
    }
    if (seriesTitle.length < 1 || seriesTitle.length > 160) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_SERIES_TITLE',
        errorMessage: 'Series title is required.',
      };
    }
    if (authorName.length < 1 || authorName.length > 120) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_AUTHOR_NAME',
        errorMessage: 'Author name is required.',
      };
    }
    if (!VALID_CADENCES.has(input.cadence)) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_CADENCE',
        errorMessage: 'Cadence must be weekly, biweekly, or monthly.',
      };
    }
    if (!ISO_DATE_ONLY.test(launchDateIso)) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_LAUNCH_DATE',
        errorMessage: 'Launch date must use YYYY-MM-DD format.',
      };
    }
    if (!Array.isArray(input.chapters) || input.chapters.length === 0 || input.chapters.length > 60) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_CHAPTERS',
        errorMessage: 'Provide between 1 and 60 chapters.',
      };
    }

    const normalizedChapters: PersistedSerialChapter[] = input.chapters.map((ch, idx) => ({
      chapterNumber: Math.max(1, Math.trunc(ch.chapterNumber || idx + 1)),
      slug: (ch.slug || `${seriesSlug}-ch-${idx + 1}`).trim().slice(0, 80),
      title: (ch.title || `Chapter ${idx + 1}`).trim().slice(0, 160),
      wordCount: Math.max(1, Math.trunc(ch.wordCount || 1500)),
      language: VALID_LANGUAGES.has(ch.language) ? ch.language : 'zh-CN',
      accessTier: VALID_ACCESS_TIERS.has(ch.accessTier) ? ch.accessTier : 'public',
      summary: (ch.summary || '').trim().slice(0, 500),
      readyForRelease: Boolean(ch.readyForRelease),
    }));

    const saved = await this.store.upsertSerializationPlan({
      id: input.id && input.id.trim().length > 0 ? input.id.trim() : `ser_${randomUUID()}`,
      publicationId: pubRes.data.id,
      ownerUserId: actor.userId,
      seriesSlug,
      seriesTitle,
      authorName,
      cadence: input.cadence,
      launchDateIso,
      chapters: normalizedChapters,
      nowIso: this.nowIso(),
    });

    return {
      ok: true,
      statusCode: 200,
      data: saved,
    };
  }

  async deleteSerializationPlan(
    actor: SubmissionsActor,
    planId: string,
    requestedPublicationId?: string,
  ): Promise<ServiceResult<{ readonly deleted: true; readonly id: string }>> {
    const pubRes = await this.resolveOwnedPublication(actor, requestedPublicationId);
    if (!pubRes.ok || !pubRes.data) {
      return {
        ok: false,
        statusCode: pubRes.statusCode,
        errorCode: pubRes.errorCode,
        errorMessage: pubRes.errorMessage,
      };
    }

    const deleted = await this.store.deleteSerializationPlan(pubRes.data.id, planId);
    if (!deleted) {
      return {
        ok: false,
        statusCode: 404,
        errorCode: 'SERIALIZATION_PLAN_NOT_FOUND',
        errorMessage: 'Serialization plan not found in this publication.',
      };
    }
    return {
      ok: true,
      statusCode: 200,
      data: { deleted: true, id: planId },
    };
  }
}
