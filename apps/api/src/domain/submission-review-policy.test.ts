import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignBlindReaders,
  evaluateSubmissionResponseSla,
  type EditorialReaderProfile,
} from './submission-review-policy.ts';

test('assignBlindReaders enforces COI rules and balances least-loaded genre readers', () => {
  const readers: EditorialReaderProfile[] = [
    {
      readerId: 'u-author',
      genres: ['literary_essay'],
      activeAssignments: 0,
      maxActiveAssignments: 5,
      declaredConflictsWithAuthorIds: [],
    },
    {
      readerId: 'r-same-org',
      genres: ['literary_essay'],
      activeAssignments: 0,
      maxActiveAssignments: 5,
      affiliation: 'National Literature Dept',
      declaredConflictsWithAuthorIds: [],
    },
    {
      readerId: 'r-coi',
      genres: ['literary_essay'],
      activeAssignments: 0,
      maxActiveAssignments: 5,
      declaredConflictsWithAuthorIds: ['u-author'],
    },
    {
      readerId: 'r-busy',
      genres: ['literary_essay'],
      activeAssignments: 4,
      maxActiveAssignments: 5,
      declaredConflictsWithAuthorIds: [],
    },
    {
      readerId: 'r-light',
      genres: ['literary_essay'],
      activeAssignments: 1,
      maxActiveAssignments: 5,
      declaredConflictsWithAuthorIds: [],
    },
  ];

  const result = assignBlindReaders(
    {
      submissionId: 'sub-1',
      authorId: 'u-author',
      authorAffiliation: 'national literature dept',
      genre: 'literary_essay',
      requiredReaders: 2,
    },
    readers,
  );

  assert.equal(result.fullyStaffed, true);
  assert.deepEqual(result.assignedReaderIds, ['r-light', 'r-busy']);
  assert.equal(result.excludedReasons.length, 3);
});

test('evaluateSubmissionResponseSla flags warning and breached windows accurately', () => {
  const warn = evaluateSubmissionResponseSla('2026-10-01T00:00:00Z', '2026-11-20T00:00:00Z', 60);
  assert.equal(warn.warning, true);
  assert.equal(warn.breached, false);

  const breached = evaluateSubmissionResponseSla('2026-10-01T00:00:00Z', '2026-12-10T00:00:00Z', 60);
  assert.equal(breached.breached, true);
});
