import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditBlindPacketForLeaks,
  buildBlindReadingPacket,
  composeEditorialDecisionLetter,
  evaluateBlindReviewConsensus,
} from './blind-review-engine.ts';
import { buildSerialReleaseSchedule } from './serialization-planner.ts';
import {
  evaluateSubmissionIntake,
  type ManuscriptSubmissionInput,
  type ReadingWindow,
} from './submission-intake.ts';
import { getSubmissionsDeskCopy } from './submissions-copy.ts';

const WINDOW: ReadingWindow = {
  id: 'win-2026-winter',
  label: 'Winter 2026 Open Reading',
  opensAtIso: '2026-11-01T00:00:00Z',
  closesAtIso: '2027-01-31T23:59:59Z',
  acceptedGenres: ['literary_essay', 'short_story', 'poetry', 'translation'],
  maxSubmissionsPerAuthor: 2,
};

test('evaluateSubmissionIntake validates reading window, length bounds, rights, and translation source', () => {
  const validEssay: ManuscriptSubmissionInput = {
    id: 'sub-9942',
    authorId: 'u-1',
    authorName: '林晚照',
    authorEmail: 'lin@example.com',
    title: '港口雾夜手记',
    genre: 'literary_essay',
    language: 'zh-CN',
    pieceCount: 1,
    bodyText: '冬夜的港口总有一种金属般的寂静。'.repeat(100),
    coverLetter: '这是一篇关于冬日港口与记忆的散文，未曾在任何媒体发表。',
    simultaneousSubmission: false,
    previouslyPublished: false,
    firstSerialRightsConfirmed: true,
    aiDisclosure: 'human_authored',
    submittedAtIso: '2026-12-10T10:00:00Z',
  };

  const ok = evaluateSubmissionIntake(validEssay, WINDOW, 0);
  assert.equal(ok.acceptedForQueue, true);
  assert.ok(ok.receiptCode.startsWith('NW-2026-ESS-'));

  const badTranslation: ManuscriptSubmissionInput = {
    ...validEssay,
    genre: 'translation',
    bodyText: 'Too short.',
    previouslyPublished: true,
    firstSerialRightsConfirmed: false,
    aiDisclosure: 'undisclosed',
    translationRightsCleared: false,
  };
  const bad = evaluateSubmissionIntake(badTranslation, WINDOW, 2);
  assert.equal(bad.acceptedForQueue, false);
  const codes = new Set(bad.issues.map((i) => i.code));
  assert.ok(codes.has('AUTHOR_SUBMISSION_CAP_REACHED'));
  assert.ok(codes.has('BELOW_MIN_LENGTH'));
  assert.ok(codes.has('PREVIOUSLY_PUBLISHED'));
  assert.ok(codes.has('MISSING_TRANSLATION_SOURCE'));
});

test('buildBlindReadingPacket strips author PII, URLs, Markdown links, Unicode obfuscation, and file metadata', () => {
  const identity = {
    authorName: 'Elena Rostova',
    authorEmail: 'elena@rostova.org',
    authorHandle: '@erostova',
    authorAffiliation: 'Northern Harbor University',
  };
  const packet = buildBlindReadingPacket('pkt-1', {
    manuscriptTitle: 'Harbor Elegy',
    bodyText: [
      'By El\u200Bena Rostova (elena@rostova.org, @erostova) — Northern Harbor University',
      'Portfolio: [Bio](https://rostova.org/bio) and www.rostova.org/cv and ORCID 0000-0002-1825-0097',
      'Contact: elena [at] rostova [dot] org | Internal file: /Users/elena/drafts/harbor_final.docx',
      '',
      'The fog rose early.',
    ].join('\n'),
    ...identity,
    documentMetadata: {
      creator: 'Elena Rostova',
      filePath: '/Users/elena/drafts/harbor_final.docx',
      internalId: 'docx-99812',
    },
  });

  assert.ok(packet.totalRedactions >= 7);
  assert.deepEqual(auditBlindPacketForLeaks(packet, identity), []);
  assert.ok(!/https?:\/\//i.test(packet.anonymizedBody));
  assert.ok(!/www\./i.test(packet.anonymizedBody));
  assert.ok(!/0000-0002-1825-0097/.test(packet.anonymizedBody));
  assert.ok(!/harbor_final\.docx/i.test(packet.anonymizedBody));
  assert.ok(packet.anonymizedBody.includes('The fog rose early.'));
  assert.equal('documentMetadata' in packet, false);

  const split = evaluateBlindReviewConsensus([
    {
      readerId: 'r1',
      readerRole: 'first_reader',
      submittedAtIso: '2026-12-12T00:00:00Z',
      scores: { voice: 5, structure: 5, originality: 5, craft: 5, thematicFit: 5 },
      vote: 'strong_yes',
      craftNotes: 'Luminous prose.',
    },
    {
      readerId: 'r2',
      readerRole: 'genre_editor',
      submittedAtIso: '2026-12-13T00:00:00Z',
      scores: { voice: 2, structure: 2, originality: 2, craft: 2, thematicFit: 2 },
      vote: 'no',
      craftNotes: 'Pacing sags in middle.',
    },
  ]);

  assert.equal(split.isSplitDecision, true);
  assert.equal(split.recommendedAction, 'needs_tiebreaker');

  const letter = composeEditorialDecisionLetter({
    locale: 'zh',
    template: 'accept',
    authorName: '林晚照',
    manuscriptTitle: '港口雾夜手记',
    issueTitle: '第十二期',
    editorName: '陈屿',
  });
  assert.ok(letter.subject.includes('录用通知'));
  assert.ok(letter.body.includes('《第十二期》'));
});

test('buildSerialReleaseSchedule schedules chapters and detects pacing/access warnings', () => {
  const report = buildSerialReleaseSchedule({
    seriesId: 'ser-1',
    seriesSlug: 'harbor-chronicles',
    seriesTitle: '港口编年史',
    authorName: '林晚照',
    cadence: 'weekly',
    launchDateIso: '2027-01-01',
    chapters: [
      { chapterNumber: 1, slug: 'ch-1', title: '第一章', wordCount: 3000, language: 'zh-CN', accessTier: 'subscriber_only', summary: '开篇', readyForRelease: true },
      { chapterNumber: 2, slug: 'ch-2', title: '第二章', wordCount: 3200, language: 'zh-CN', accessTier: 'subscriber_only', summary: '展开', readyForRelease: false },
    ],
  });

  assert.equal(report.totalChapters, 2);
  assert.equal(report.schedule[0].releaseDateIso, '2027-01-01');
  assert.equal(report.schedule[1].releaseDateIso, '2027-01-08');
  assert.equal(report.schedule[0].nextSlug, 'ch-2');
  assert.equal(report.readinessPercent, 50);
  assert.ok(report.pacingWarnings.length >= 2);
});

test('submissions English copy contains zero Han characters', () => {
  assert.equal(/[\u4e00-\u9fff]/.test(JSON.stringify(getSubmissionsDeskCopy('en'))), false);
});
