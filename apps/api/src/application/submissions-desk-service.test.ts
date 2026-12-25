import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SubmissionsDeskService,
  computeBallotConsensus,
} from './submissions-desk-service.ts';

function buildServiceWithReaders(): SubmissionsDeskService {
  const service = new SubmissionsDeskService();
  service.registerReader({
    readerId: 'reader-self',
    genres: ['essay', 'fiction'],
    activeAssignments: 0,
    maxActiveAssignments: 5,
    affiliation: 'Harbor Univ',
    declaredConflictsWithAuthorIds: [],
  });
  service.registerReader({
    readerId: 'reader-coi',
    genres: ['essay'],
    activeAssignments: 0,
    maxActiveAssignments: 5,
    affiliation: 'North Press',
    declaredConflictsWithAuthorIds: ['author-1'],
  });
  service.registerReader({
    readerId: 'reader-ok-a',
    genres: ['essay', 'criticism'],
    activeAssignments: 1,
    maxActiveAssignments: 4,
    affiliation: 'South Review',
    declaredConflictsWithAuthorIds: [],
  });
  service.registerReader({
    readerId: 'reader-ok-b',
    genres: ['essay'],
    activeAssignments: 0,
    maxActiveAssignments: 4,
    affiliation: 'East Journal',
    declaredConflictsWithAuthorIds: [],
  });
  return service;
}

test('enforces COI guardrails, quorum ballots, consensus acceptance, and releases reader capacity', () => {
  const service = buildServiceWithReaders();

  const submitted = service.submitManuscript({
    idempotencyKey: 'sub-idem-1',
    authorId: 'author-1',
    authorName: '林晚照',
    authorAffiliation: 'Harbor Univ',
    title: '港口雾夜手记',
    genre: 'essay',
    wordCount: 3600,
    language: 'zh-CN',
    simultaneousSubmission: false,
    requiredReaders: 2,
    nowIso: '2026-10-01T10:00:00Z',
  });

  assert.equal(submitted.ok, true);
  assert.equal(submitted.replayed, false);
  const sub = submitted.data!;
  assert.ok(sub.blindToken.startsWith('NW-ESS-'));

  // Idempotent submission replay
  const replay = service.submitManuscript({
    idempotencyKey: 'sub-idem-1',
    authorId: 'author-1',
    authorName: '林晚照',
    authorAffiliation: 'Harbor Univ',
    title: '港口雾夜手记',
    genre: 'essay',
    wordCount: 3600,
    language: 'zh-CN',
    simultaneousSubmission: false,
    requiredReaders: 2,
    nowIso: '2026-10-01T10:01:00Z',
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.data?.submissionId, sub.submissionId);

  // Assign reviewers: excludes shared affiliation & declared COI
  const assigned = service.assignReviewers({
    submissionId: sub.submissionId,
    editorId: 'ed-1',
    nowIso: '2026-10-02T10:00:00Z',
  });
  assert.equal(assigned.ok, true);
  assert.equal(assigned.data?.fullyStaffed, true);
  assert.deepEqual(assigned.data?.submission.assignedReaderIds, ['reader-ok-b', 'reader-ok-a']);
  assert.equal(service.getReader('reader-ok-b')?.activeAssignments, 1);
  assert.equal(service.getReader('reader-ok-a')?.activeAssignments, 2);

  // First ballot recorded; quorum not yet reached
  const b1 = service.recordBallot({
    submissionId: sub.submissionId,
    ballot: {
      readerId: 'reader-ok-b',
      submittedAtIso: '2026-10-10T10:00:00Z',
      voice: 5,
      structure: 4,
      originality: 5,
      craft: 5,
      thematicFit: 5,
      vote: 'strong_yes',
      confidentialNote: 'Strong editorial fit.',
      authorFeedback: 'Vivid imagery.',
    },
  });
  assert.equal(b1.ok, true);
  assert.equal(b1.data?.consensus.quorumReached, false);

  // Decision blocked before quorum
  const premature = service.recordEditorialDecision({
    submissionId: sub.submissionId,
    decision: 'accepted',
    editorId: 'ed-1',
    note: 'Premature accept',
    nowIso: '2026-10-11T10:00:00Z',
  });
  assert.equal(premature.ok, false);
  assert.equal(premature.errorCode, 'QUORUM_NOT_REACHED');

  // Second ballot reaches quorum
  const b2 = service.recordBallot({
    submissionId: sub.submissionId,
    ballot: {
      readerId: 'reader-ok-a',
      submittedAtIso: '2026-10-12T10:00:00Z',
      voice: 4,
      structure: 4,
      originality: 5,
      craft: 4,
      thematicFit: 5,
      vote: 'yes',
      confidentialNote: 'Ready for winter issue.',
      authorFeedback: 'Tighten paragraph 4.',
    },
  });
  assert.equal(b2.ok, true);
  assert.equal(b2.data?.consensus.quorumReached, true);
  assert.equal(b2.data?.consensus.recommendation, 'accept');

  // Decision recorded and reader capacity released
  const decided = service.recordEditorialDecision({
    submissionId: sub.submissionId,
    decision: 'accepted',
    editorId: 'ed-1',
    note: 'Accepted for Issue 12.',
    nowIso: '2026-10-15T10:00:00Z',
  });
  assert.equal(decided.ok, true);
  assert.equal(decided.data?.status, 'accepted');
  assert.equal(service.getReader('reader-ok-b')?.activeAssignments, 0);
  assert.equal(service.getReader('reader-ok-a')?.activeAssignments, 1);
});

test('supports revision resubmission round, author withdrawal, and 60-day SLA audit', () => {
  const service = buildServiceWithReaders();

  const sub1 = service.submitManuscript({
    idempotencyKey: 'sub-rev-1',
    authorId: 'author-2',
    authorName: '周明远',
    title: '旧船坞纪事',
    genre: 'essay',
    wordCount: 4200,
    language: 'zh-CN',
    simultaneousSubmission: true,
    requiredReaders: 1,
    nowIso: '2026-09-01T00:00:00Z',
  }).data!;

  const assigned2 = service.assignReviewers({
    submissionId: sub1.submissionId,
    editorId: 'ed-1',
    nowIso: '2026-09-02T00:00:00Z',
  });
  const assignedReaderId = assigned2.data!.submission.assignedReaderIds[0];

  // Check SLA breach after 65 days
  const slaReport = service.auditSlaCompliance('2026-11-06T00:00:00Z', 60);
  assert.equal(slaReport.activeCount, 1);
  assert.deepEqual(slaReport.breachedIds, [sub1.submissionId]);
  assert.equal(slaReport.breachRatio, 1);

  service.recordBallot({
    submissionId: sub1.submissionId,
    ballot: {
      readerId: assignedReaderId,
      submittedAtIso: '2026-11-07T00:00:00Z',
      voice: 4,
      structure: 3,
      originality: 4,
      craft: 3,
      thematicFit: 4,
      vote: 'neutral',
      confidentialNote: 'Needs structural trim.',
      authorFeedback: 'Condense part II.',
    },
  });

  const consensus = computeBallotConsensus(service.getSubmission(sub1.submissionId)!);
  assert.equal(consensus.recommendation, 'revision_requested');

  service.recordEditorialDecision({
    submissionId: sub1.submissionId,
    decision: 'revision_requested',
    editorId: 'ed-1',
    note: 'Please revise and resubmit.',
    nowIso: '2026-11-08T00:00:00Z',
  });

  const revised = service.submitRevision({
    submissionId: sub1.submissionId,
    authorId: 'author-2',
    updatedWordCount: 3850,
    summaryNote: 'Condensed section II by 350 characters.',
    nowIso: '2026-11-15T00:00:00Z',
  });
  assert.equal(revised.ok, true);
  assert.equal(revised.data?.revisionRound, 2);
  assert.equal(revised.data?.status, 'received');

  const withdrawn = service.withdrawSubmission({
    submissionId: sub1.submissionId,
    authorId: 'author-2',
    reason: 'Accepted elsewhere under simultaneous submission.',
    nowIso: '2026-11-20T00:00:00Z',
  });
  assert.equal(withdrawn.ok, true);
  assert.equal(withdrawn.data?.status, 'withdrawn');
});

test('enforces server-side RBAC and blind-review PII isolation across actor roles', () => {
  const service = buildServiceWithReaders();

  const submitted = service.submitManuscript({
    idempotencyKey: 'sub-rbac-1',
    authorId: 'author-1',
    authorName: '林晚照',
    authorAffiliation: 'Harbor Univ',
    title: '盲审隐私测试稿',
    genre: 'essay',
    wordCount: 3100,
    language: 'zh-CN',
    simultaneousSubmission: false,
    requiredReaders: 2,
    nowIso: '2026-10-01T10:00:00Z',
  }).data!;

  service.assignReviewers({
    submissionId: submitted.submissionId,
    editorId: 'ed-1',
    nowIso: '2026-10-02T10:00:00Z',
  });

  service.recordBallot({
    submissionId: submitted.submissionId,
    ballot: {
      readerId: 'reader-ok-b',
      submittedAtIso: '2026-10-03T10:00:00Z',
      voice: 5,
      structure: 4,
      originality: 5,
      craft: 5,
      thematicFit: 5,
      vote: 'strong_yes',
      confidentialNote: 'Confidential note from reader-ok-b',
      authorFeedback: 'Strong imagery in opening section.',
    },
  });

  service.recordBallot({
    submissionId: submitted.submissionId,
    ballot: {
      readerId: 'reader-ok-a',
      submittedAtIso: '2026-10-04T10:00:00Z',
      voice: 4,
      structure: 4,
      originality: 4,
      craft: 4,
      thematicFit: 4,
      vote: 'yes',
      confidentialNote: 'Confidential note from reader-ok-a',
      authorFeedback: 'Consider tightening the ending.',
    },
  });

  // 1. Assigned reviewer gets blind view: NO authorId/authorName/authorAffiliation, ONLY own ballot
  const reviewerView = service.getSubmissionForActor({
    submissionId: submitted.submissionId,
    actorId: 'reader-ok-b',
    actorRole: 'reviewer',
  });
  assert.equal(reviewerView.ok, true);
  assert.equal(reviewerView.data?.viewMode, 'reviewer_blind');
  assert.equal('authorId' in (reviewerView.data ?? {}), false);
  assert.equal('authorName' in (reviewerView.data ?? {}), false);
  assert.equal('authorAffiliation' in (reviewerView.data ?? {}), false);
  assert.equal(reviewerView.data?.ballots.length, 1);
  assert.equal(reviewerView.data?.ballots[0]?.readerId, 'reader-ok-b');

  // 2. Unassigned reviewer is strictly forbidden
  const unassignedView = service.getSubmissionForActor({
    submissionId: submitted.submissionId,
    actorId: 'reader-coi',
    actorRole: 'reviewer',
  });
  assert.equal(unassignedView.ok, false);
  assert.equal(unassignedView.errorCode, 'FORBIDDEN');

  // 3. Author sees own submission, but NEVER confidential editorial notes or reader identities
  const authorView = service.getSubmissionForActor({
    submissionId: submitted.submissionId,
    actorId: 'author-1',
    actorRole: 'author',
  });
  assert.equal(authorView.ok, true);
  assert.equal(authorView.data?.viewMode, 'author_self');
  if (authorView.data?.viewMode === 'author_self') {
    assert.deepEqual(authorView.data.authorFeedbacks, [
      'Strong imagery in opening section.',
      'Consider tightening the ending.',
    ]);
  }
  assert.equal(JSON.stringify(authorView.data).includes('Confidential note'), false);
  assert.equal(JSON.stringify(authorView.data).includes('reader-ok-b'), false);

  // 4. Different author or unrelated member is strictly forbidden
  const otherAuthorView = service.getSubmissionForActor({
    submissionId: submitted.submissionId,
    actorId: 'author-2',
    actorRole: 'author',
  });
  assert.equal(otherAuthorView.ok, false);
  assert.equal(otherAuthorView.errorCode, 'FORBIDDEN');

  const memberView = service.getSubmissionForActor({
    submissionId: submitted.submissionId,
    actorId: 'random-user',
    actorRole: 'member',
  });
  assert.equal(memberView.ok, false);
  assert.equal(memberView.errorCode, 'FORBIDDEN');

  // 5. Editor receives full unredacted view
  const editorView = service.getSubmissionForActor({
    submissionId: submitted.submissionId,
    actorId: 'ed-1',
    actorRole: 'editor',
  });
  assert.equal(editorView.ok, true);
  assert.equal(editorView.data?.viewMode, 'editor_full');
  if (editorView.data?.viewMode === 'editor_full') {
    assert.equal(editorView.data.submission.authorId, 'author-1');
    assert.equal(editorView.data.submission.ballots.length, 2);
  }
});
