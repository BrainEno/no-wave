/**
 * Literary Journal Submissions & Double-Blind Peer Review Service.
 *
 * Manages manuscript intake, deterministic blind anonymization, COI-safe
 * reader assignment, quorum ballot scoring, SLA breach auditing, editorial
 * decision dispatch, and revision resubmissions.
 */

import { createHash } from 'node:crypto';
import {
  assignBlindReaders,
  evaluateSubmissionResponseSla,
  type EditorialReaderProfile,
} from '../domain/submission-review-policy.ts';

export type SubmissionStatus =
  | 'received'
  | 'under_review'
  | 'revision_requested'
  | 'accepted'
  | 'declined'
  | 'withdrawn';

export type BallotVote = 'strong_yes' | 'yes' | 'neutral' | 'no' | 'strong_no';

export interface ReviewBallotRecord {
  readonly readerId: string;
  readonly submittedAtIso: string;
  readonly voice: number;
  readonly structure: number;
  readonly originality: number;
  readonly craft: number;
  readonly thematicFit: number;
  readonly vote: BallotVote;
  readonly confidentialNote: string;
  readonly authorFeedback: string;
}

export interface SubmissionAuditEntry {
  readonly timestampIso: string;
  readonly actorId: string;
  readonly action:
    | 'submitted'
    | 'readers_assigned'
    | 'ballot_recorded'
    | 'decision_recorded'
    | 'revision_submitted'
    | 'withdrawn';
  readonly summary: string;
}

export interface SubmissionRecord {
  readonly submissionId: string;
  readonly blindToken: string;
  readonly idempotencyKey: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly authorAffiliation?: string;
  readonly title: string;
  readonly genre: string;
  readonly wordCount: number;
  readonly language: 'zh-CN' | 'zh-TW' | 'en';
  readonly simultaneousSubmission: boolean;
  readonly status: SubmissionStatus;
  readonly revisionRound: number;
  readonly requiredReaders: number;
  readonly assignedReaderIds: readonly string[];
  readonly ballots: readonly ReviewBallotRecord[];
  readonly decisionNote?: string;
  readonly submittedAtIso: string;
  readonly updatedAtIso: string;
  readonly decidedAtIso?: string;
  readonly auditLog: readonly SubmissionAuditEntry[];
}

export interface SubmitManuscriptCommand {
  readonly idempotencyKey: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly authorAffiliation?: string;
  readonly title: string;
  readonly genre: string;
  readonly wordCount: number;
  readonly language: 'zh-CN' | 'zh-TW' | 'en';
  readonly simultaneousSubmission: boolean;
  readonly requiredReaders?: number;
  readonly nowIso: string;
}

export interface BallotConsensusSummary {
  readonly ballotCount: number;
  readonly requiredReaders: number;
  readonly quorumReached: boolean;
  readonly weightedScore: number;
  readonly voteScore: number;
  readonly recommendation: 'accept' | 'revision_requested' | 'decline' | 'pending_quorum';
}

export interface SubmissionSlaAuditReport {
  readonly evaluatedAtIso: string;
  readonly activeCount: number;
  readonly warningIds: readonly string[];
  readonly breachedIds: readonly string[];
  readonly breachRatio: number;
}

export interface SubmissionsResult<T = SubmissionRecord> {
  readonly ok: boolean;
  readonly replayed?: boolean;
  readonly data?: T;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

const VOTE_WEIGHT: Record<BallotVote, number> = {
  strong_yes: 2,
  yes: 1,
  neutral: 0,
  no: -1,
  strong_no: -2,
};

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(5, Math.round(value)));
}

function deriveBlindToken(submissionId: string, genre: string): string {
  const hash = createHash('sha256')
    .update(`${submissionId}:${genre}:nw-blind-v1`)
    .digest('hex')
    .slice(0, 8)
    .toUpperCase();
  const prefix = genre.replace(/[^a-zA-Z]/g, '').slice(0, 3).toUpperCase() || 'LIT';
  return `NW-${prefix}-${hash}`;
}

export function computeBallotConsensus(
  submission: SubmissionRecord,
): BallotConsensusSummary {
  const count = submission.ballots.length;
  const quorumReached = count >= submission.requiredReaders;

  if (count === 0) {
    return {
      ballotCount: 0,
      requiredReaders: submission.requiredReaders,
      quorumReached: false,
      weightedScore: 0,
      voteScore: 0,
      recommendation: 'pending_quorum',
    };
  }

  const totalRubric = submission.ballots.reduce((sum, b) => {
    const rubric =
      b.voice * 0.25 +
      b.structure * 0.2 +
      b.originality * 0.2 +
      b.craft * 0.2 +
      b.thematicFit * 0.15;
    return sum + rubric;
  }, 0);

  const weightedScore = Number((totalRubric / count).toFixed(2));
  const voteScore = Number(
    (
      submission.ballots.reduce((sum, b) => sum + VOTE_WEIGHT[b.vote], 0) / count
    ).toFixed(2),
  );

  if (!quorumReached) {
    return {
      ballotCount: count,
      requiredReaders: submission.requiredReaders,
      quorumReached: false,
      weightedScore,
      voteScore,
      recommendation: 'pending_quorum',
    };
  }

  let recommendation: BallotConsensusSummary['recommendation'] = 'decline';
  if (weightedScore >= 4.0 && voteScore >= 0.75) {
    recommendation = 'accept';
  } else if (weightedScore >= 3.2 && voteScore >= 0) {
    recommendation = 'revision_requested';
  }

  return {
    ballotCount: count,
    requiredReaders: submission.requiredReaders,
    quorumReached: true,
    weightedScore,
    voteScore,
    recommendation,
  };
}

export class SubmissionsDeskService {
  private readonly submissions = new Map<string, SubmissionRecord>();
  private readonly byIdempotencyKey = new Map<string, string>();
  private readonly readers = new Map<string, EditorialReaderProfile>();
  private seq = 0;

  registerReader(profile: EditorialReaderProfile): void {
    this.readers.set(profile.readerId, {
      ...profile,
      genres: [...profile.genres],
      declaredConflictsWithAuthorIds: [...profile.declaredConflictsWithAuthorIds],
    });
  }

  getReader(readerId: string): EditorialReaderProfile | null {
    return this.readers.get(readerId) ?? null;
  }

  submitManuscript(cmd: SubmitManuscriptCommand): SubmissionsResult {
    const existingId = this.byIdempotencyKey.get(cmd.idempotencyKey);
    if (existingId) {
      const existing = this.submissions.get(existingId);
      if (existing) {
        return { ok: true, replayed: true, data: existing };
      }
    }

    const title = cmd.title.trim();
    if (title.length < 2 || title.length > 180) {
      return {
        ok: false,
        errorCode: 'INVALID_TITLE_LENGTH',
        errorMessage: 'Submission title must be between 2 and 180 characters.',
      };
    }

    if (!Number.isFinite(cmd.wordCount) || cmd.wordCount < 100 || cmd.wordCount > 80_000) {
      return {
        ok: false,
        errorCode: 'WORD_COUNT_OUT_OF_RANGE',
        errorMessage: 'Word count must be between 100 and 80,000 units.',
      };
    }

    this.seq += 1;
    const submissionId = `sub_${this.seq.toString().padStart(5, '0')}`;
    const requiredReaders = Math.max(1, Math.min(5, Math.trunc(cmd.requiredReaders ?? 2)));

    const record: SubmissionRecord = {
      submissionId,
      blindToken: deriveBlindToken(submissionId, cmd.genre),
      idempotencyKey: cmd.idempotencyKey,
      authorId: cmd.authorId,
      authorName: cmd.authorName.trim(),
      authorAffiliation: cmd.authorAffiliation?.trim() || undefined,
      title,
      genre: cmd.genre.trim().toLowerCase(),
      wordCount: Math.trunc(cmd.wordCount),
      language: cmd.language,
      simultaneousSubmission: cmd.simultaneousSubmission,
      status: 'received',
      revisionRound: 1,
      requiredReaders,
      assignedReaderIds: [],
      ballots: [],
      submittedAtIso: cmd.nowIso,
      updatedAtIso: cmd.nowIso,
      auditLog: [
        {
          timestampIso: cmd.nowIso,
          actorId: cmd.authorId,
          action: 'submitted',
          summary: `Submitted "${title}" (${cmd.wordCount} units, genre=${cmd.genre}).`,
        },
      ],
    };

    this.submissions.set(submissionId, record);
    this.byIdempotencyKey.set(cmd.idempotencyKey, submissionId);
    return { ok: true, replayed: false, data: record };
  }

  /**
   * Assigns eligible blind readers while enforcing conflict-of-interest rules
   * and capacity ceilings, incrementing reader active workloads atomically.
   */
  assignReviewers(params: {
    readonly submissionId: string;
    readonly editorId: string;
    readonly nowIso: string;
  }): SubmissionsResult<{
    submission: SubmissionRecord;
    fullyStaffed: boolean;
    excludedReasons: Array<{ readerId: string; reason: string }>;
  }> {
    const sub = this.submissions.get(params.submissionId);
    if (!sub) {
      return {
        ok: false,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: `Submission ${params.submissionId} was not found.`,
      };
    }

    if (sub.status !== 'received' && sub.status !== 'revision_requested') {
      return {
        ok: false,
        errorCode: 'INVALID_STATUS_FOR_ASSIGNMENT',
        errorMessage: `Cannot assign reviewers in status ${sub.status}.`,
      };
    }

    const pool = Array.from(this.readers.values());
    const assignment = assignBlindReaders(
      {
        submissionId: sub.submissionId,
        authorId: sub.authorId,
        authorAffiliation: sub.authorAffiliation,
        genre: sub.genre,
        requiredReaders: sub.requiredReaders,
      },
      pool,
    );

    if (assignment.assignedReaderIds.length === 0) {
      return {
        ok: false,
        errorCode: 'NO_ELIGIBLE_READERS',
        errorMessage: 'No conflict-free readers with capacity are available for this genre.',
      };
    }

    for (const readerId of assignment.assignedReaderIds) {
      const profile = this.readers.get(readerId);
      if (profile) {
        profile.activeAssignments += 1;
      }
    }

    const updated: SubmissionRecord = {
      ...sub,
      status: 'under_review',
      assignedReaderIds: assignment.assignedReaderIds,
      updatedAtIso: params.nowIso,
      auditLog: [
        ...sub.auditLog,
        {
          timestampIso: params.nowIso,
          actorId: params.editorId,
          action: 'readers_assigned',
          summary: `Assigned ${assignment.assignedReaderIds.length}/${sub.requiredReaders} blind readers.`,
        },
      ],
    };

    this.submissions.set(sub.submissionId, updated);
    return {
      ok: true,
      data: {
        submission: updated,
        fullyStaffed: assignment.fullyStaffed,
        excludedReasons: assignment.excludedReasons,
      },
    };
  }

  recordBallot(params: {
    readonly submissionId: string;
    readonly ballot: ReviewBallotRecord;
  }): SubmissionsResult<{
    submission: SubmissionRecord;
    consensus: BallotConsensusSummary;
  }> {
    const sub = this.submissions.get(params.submissionId);
    if (!sub) {
      return {
        ok: false,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: `Submission ${params.submissionId} was not found.`,
      };
    }

    if (sub.status !== 'under_review') {
      return {
        ok: false,
        errorCode: 'SUBMISSION_NOT_UNDER_REVIEW',
        errorMessage: `Submission is in status ${sub.status}.`,
      };
    }

    if (!sub.assignedReaderIds.includes(params.ballot.readerId)) {
      return {
        ok: false,
        errorCode: 'READER_NOT_ASSIGNED',
        errorMessage: `Reader ${params.ballot.readerId} is not assigned to ${sub.blindToken}.`,
      };
    }

    if (sub.ballots.some((b) => b.readerId === params.ballot.readerId)) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_BALLOT',
        errorMessage: `Reader ${params.ballot.readerId} has already submitted a ballot.`,
      };
    }

    const sanitizedBallot: ReviewBallotRecord = {
      ...params.ballot,
      voice: clampScore(params.ballot.voice),
      structure: clampScore(params.ballot.structure),
      originality: clampScore(params.ballot.originality),
      craft: clampScore(params.ballot.craft),
      thematicFit: clampScore(params.ballot.thematicFit),
    };

    const updated: SubmissionRecord = {
      ...sub,
      ballots: [...sub.ballots, sanitizedBallot],
      updatedAtIso: sanitizedBallot.submittedAtIso,
      auditLog: [
        ...sub.auditLog,
        {
          timestampIso: sanitizedBallot.submittedAtIso,
          actorId: sanitizedBallot.readerId,
          action: 'ballot_recorded',
          summary: `Recorded ballot (vote=${sanitizedBallot.vote}).`,
        },
      ],
    };

    this.submissions.set(sub.submissionId, updated);
    return {
      ok: true,
      data: {
        submission: updated,
        consensus: computeBallotConsensus(updated),
      },
    };
  }

  recordEditorialDecision(params: {
    readonly submissionId: string;
    readonly decision: 'accepted' | 'revision_requested' | 'declined';
    readonly editorId: string;
    readonly note: string;
    readonly nowIso: string;
    readonly overrideQuorum?: boolean;
  }): SubmissionsResult {
    const sub = this.submissions.get(params.submissionId);
    if (!sub) {
      return {
        ok: false,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: `Submission ${params.submissionId} was not found.`,
      };
    }

    if (sub.status !== 'under_review') {
      return {
        ok: false,
        errorCode: 'INVALID_DECISION_STATE',
        errorMessage: `Cannot record decision from status ${sub.status}.`,
      };
    }

    const consensus = computeBallotConsensus(sub);
    if (!consensus.quorumReached && !params.overrideQuorum) {
      return {
        ok: false,
        errorCode: 'QUORUM_NOT_REACHED',
        errorMessage: `Quorum requires ${sub.requiredReaders} ballots, got ${sub.ballots.length}.`,
      };
    }

    // Release active reader assignments once a decision closes the round
    for (const readerId of sub.assignedReaderIds) {
      const profile = this.readers.get(readerId);
      if (profile && profile.activeAssignments > 0) {
        profile.activeAssignments -= 1;
      }
    }

    const updated: SubmissionRecord = {
      ...sub,
      status: params.decision,
      decisionNote: params.note.trim(),
      decidedAtIso: params.nowIso,
      updatedAtIso: params.nowIso,
      auditLog: [
        ...sub.auditLog,
        {
          timestampIso: params.nowIso,
          actorId: params.editorId,
          action: 'decision_recorded',
          summary: `Editorial decision: ${params.decision}.`,
        },
      ],
    };

    this.submissions.set(sub.submissionId, updated);
    return { ok: true, data: updated };
  }

  submitRevision(params: {
    readonly submissionId: string;
    readonly authorId: string;
    readonly updatedWordCount: number;
    readonly summaryNote: string;
    readonly nowIso: string;
  }): SubmissionsResult {
    const sub = this.submissions.get(params.submissionId);
    if (!sub) {
      return {
        ok: false,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: `Submission ${params.submissionId} was not found.`,
      };
    }

    if (sub.authorId !== params.authorId) {
      return {
        ok: false,
        errorCode: 'FORBIDDEN_AUTHOR',
        errorMessage: 'Only the original author may submit a revision.',
      };
    }

    if (sub.status !== 'revision_requested') {
      return {
        ok: false,
        errorCode: 'REVISION_NOT_REQUESTED',
        errorMessage: `Submission is not awaiting revision (status=${sub.status}).`,
      };
    }

    const updated: SubmissionRecord = {
      ...sub,
      status: 'received',
      revisionRound: sub.revisionRound + 1,
      wordCount: Math.trunc(params.updatedWordCount),
      assignedReaderIds: [],
      ballots: [],
      updatedAtIso: params.nowIso,
      auditLog: [
        ...sub.auditLog,
        {
          timestampIso: params.nowIso,
          actorId: params.authorId,
          action: 'revision_submitted',
          summary: `Submitted revision round ${sub.revisionRound + 1}: ${params.summaryNote.trim()}`,
        },
      ],
    };

    this.submissions.set(sub.submissionId, updated);
    return { ok: true, data: updated };
  }

  withdrawSubmission(params: {
    readonly submissionId: string;
    readonly authorId: string;
    readonly reason: string;
    readonly nowIso: string;
  }): SubmissionsResult {
    const sub = this.submissions.get(params.submissionId);
    if (!sub) {
      return {
        ok: false,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: `Submission ${params.submissionId} was not found.`,
      };
    }

    if (sub.authorId !== params.authorId) {
      return {
        ok: false,
        errorCode: 'FORBIDDEN_AUTHOR',
        errorMessage: 'Only the submitting author may withdraw a manuscript.',
      };
    }

    if (sub.status === 'accepted' || sub.status === 'declined' || sub.status === 'withdrawn') {
      return {
        ok: false,
        errorCode: 'ALREADY_TERMINAL',
        errorMessage: `Cannot withdraw submission in status ${sub.status}.`,
      };
    }

    if (sub.status === 'under_review') {
      for (const readerId of sub.assignedReaderIds) {
        const profile = this.readers.get(readerId);
        if (profile && profile.activeAssignments > 0) {
          profile.activeAssignments -= 1;
        }
      }
    }

    const updated: SubmissionRecord = {
      ...sub,
      status: 'withdrawn',
      decisionNote: params.reason.trim(),
      updatedAtIso: params.nowIso,
      auditLog: [
        ...sub.auditLog,
        {
          timestampIso: params.nowIso,
          actorId: params.authorId,
          action: 'withdrawn',
          summary: `Withdrawn by author: ${params.reason.trim()}`,
        },
      ],
    };

    this.submissions.set(sub.submissionId, updated);
    return { ok: true, data: updated };
  }

  auditSlaCompliance(referenceNowIso: string, slaDays = 60): SubmissionSlaAuditReport {
    const warningIds: string[] = [];
    const breachedIds: string[] = [];
    let activeCount = 0;

    for (const sub of this.submissions.values()) {
      if (sub.status === 'received' || sub.status === 'under_review') {
        activeCount += 1;
        const sla = evaluateSubmissionResponseSla(
          sub.submittedAtIso,
          referenceNowIso,
          slaDays,
        );
        if (sla.breached) {
          breachedIds.push(sub.submissionId);
        } else if (sla.warning) {
          warningIds.push(sub.submissionId);
        }
      }
    }

    return {
      evaluatedAtIso: referenceNowIso,
      activeCount,
      warningIds,
      breachedIds,
      breachRatio:
        activeCount > 0 ? Number((breachedIds.length / activeCount).toFixed(4)) : 0,
    };
  }

  getSubmission(submissionId: string): SubmissionRecord | null {
    return this.submissions.get(submissionId) ?? null;
  }

  /**
   * Enforces server-side double-blind access control:
   * - `editor` / `managing_editor`: full record access
   * - `author`: access ONLY to their own submissions (other submissions -> FORBIDDEN)
   * - `reviewer`: access ONLY to assigned submissions, returning a strictly
   *   anonymized view with `authorId`, `authorName`, `authorAffiliation`, and
   *   other reviewers' `confidentialNote` completely stripped
   * - `member` / unauthenticated: always FORBIDDEN
   */
  getSubmissionForActor(params: {
    readonly submissionId: string;
    readonly actorId: string;
    readonly actorRole: 'author' | 'reviewer' | 'editor' | 'managing_editor' | 'member';
  }): SubmissionsResult<
    | {
        readonly viewMode: 'editor_full';
        readonly submission: SubmissionRecord;
      }
    | {
        readonly viewMode: 'author_self';
        readonly submissionId: string;
        readonly blindToken: string;
        readonly title: string;
        readonly genre: string;
        readonly wordCount: number;
        readonly language: 'zh-CN' | 'zh-TW' | 'en';
        readonly status: SubmissionStatus;
        readonly revisionRound: number;
        readonly submittedAtIso: string;
        readonly updatedAtIso: string;
        readonly authorFeedbacks: readonly string[];
      }
    | {
        readonly viewMode: 'reviewer_blind';
        readonly submissionId: string;
        readonly blindToken: string;
        readonly title: string;
        readonly genre: string;
        readonly wordCount: number;
        readonly language: 'zh-CN' | 'zh-TW' | 'en';
        readonly status: SubmissionStatus;
        readonly revisionRound: number;
        readonly requiredReaders: number;
        readonly ballots: readonly ReviewBallotRecord[];
      }
  > {
    const sub = this.submissions.get(params.submissionId);
    if (!sub) {
      return {
        ok: false,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorMessage: `Submission ${params.submissionId} was not found.`,
      };
    }

    if (params.actorRole === 'editor' || params.actorRole === 'managing_editor') {
      return { ok: true, data: { viewMode: 'editor_full', submission: sub } };
    }

    if (params.actorRole === 'author') {
      if (sub.authorId !== params.actorId) {
        return {
          ok: false,
          errorCode: 'FORBIDDEN',
          errorMessage: 'Authors may only access their own submissions.',
        };
      }
      // Strictly strip reviewer identities and confidential editorial notes from author view
      const authorFeedbacks = sub.ballots
        .map((b) => b.authorFeedback.trim())
        .filter((feedback) => feedback.length > 0);
      return {
        ok: true,
        data: {
          viewMode: 'author_self',
          submissionId: sub.submissionId,
          blindToken: sub.blindToken,
          title: sub.title,
          genre: sub.genre,
          wordCount: sub.wordCount,
          language: sub.language,
          status: sub.status,
          revisionRound: sub.revisionRound,
          submittedAtIso: sub.submittedAtIso,
          updatedAtIso: sub.updatedAtIso,
          authorFeedbacks,
        },
      };
    }

    if (params.actorRole === 'reviewer') {
      if (!sub.assignedReaderIds.includes(params.actorId)) {
        return {
          ok: false,
          errorCode: 'FORBIDDEN',
          errorMessage: 'Reviewers may only access submissions assigned to them.',
        };
      }
      // Strictly strip all author PII and other reviewers' confidential notes
      const ownBallots = sub.ballots.filter((b) => b.readerId === params.actorId);
      return {
        ok: true,
        data: {
          viewMode: 'reviewer_blind',
          submissionId: sub.submissionId,
          blindToken: sub.blindToken,
          title: sub.title,
          genre: sub.genre,
          wordCount: sub.wordCount,
          language: sub.language,
          status: sub.status,
          revisionRound: sub.revisionRound,
          requiredReaders: sub.requiredReaders,
          ballots: ownBallots,
        },
      };
    }

    return {
      ok: false,
      errorCode: 'FORBIDDEN',
      errorMessage: 'Caller does not have permission to view this submission.',
    };
  }
}
