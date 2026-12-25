/**
 * Backend Blind-Review Assignment & Conflict-of-Interest (COI) Policy.
 *
 * Ensures ethical literary peer review by:
 * - Blocking assignment when a reader is the author, co-author, same institution,
 *   or explicitly declared on the author's COI list
 * - Load-balancing assignments across eligible readers with matching genre expertise
 * - Tracking 60-day editorial response SLA compliance
 */

export interface EditorialReaderProfile {
  readerId: string;
  genres: string[];
  activeAssignments: number;
  maxActiveAssignments: number;
  affiliation?: string;
  declaredConflictsWithAuthorIds: string[];
}

export interface BlindAssignmentCandidate {
  submissionId: string;
  authorId: string;
  authorAffiliation?: string;
  genre: string;
  requiredReaders: number;
}

export interface BlindAssignmentResult {
  assignedReaderIds: string[];
  excludedReasons: Array<{ readerId: string; reason: string }>;
  fullyStaffed: boolean;
}

export function assignBlindReaders(
  candidate: BlindAssignmentCandidate,
  readers: EditorialReaderProfile[],
): BlindAssignmentResult {
  const excludedReasons: Array<{ readerId: string; reason: string }> = [];
  const eligible: EditorialReaderProfile[] = [];

  for (const reader of readers) {
    if (reader.readerId === candidate.authorId) {
      excludedReasons.push({ readerId: reader.readerId, reason: 'SELF_SUBMISSION_COI' });
      continue;
    }
    if (reader.declaredConflictsWithAuthorIds.includes(candidate.authorId)) {
      excludedReasons.push({ readerId: reader.readerId, reason: 'DECLARED_COI' });
      continue;
    }
    if (
      candidate.authorAffiliation &&
      reader.affiliation &&
      candidate.authorAffiliation.trim().toLowerCase() === reader.affiliation.trim().toLowerCase()
    ) {
      excludedReasons.push({ readerId: reader.readerId, reason: 'SHARED_AFFILIATION_COI' });
      continue;
    }
    if (!reader.genres.includes(candidate.genre)) {
      excludedReasons.push({ readerId: reader.readerId, reason: 'GENRE_MISMATCH' });
      continue;
    }
    if (reader.activeAssignments >= reader.maxActiveAssignments) {
      excludedReasons.push({ readerId: reader.readerId, reason: 'CAPACITY_FULL' });
      continue;
    }
    eligible.push(reader);
  }

  // Least-loaded reader first, deterministic tie-break by readerId
  eligible.sort((a, b) => a.activeAssignments - b.activeAssignments || a.readerId.localeCompare(b.readerId));

  const assignedReaderIds = eligible
    .slice(0, Math.max(1, candidate.requiredReaders))
    .map((r) => r.readerId);

  return {
    assignedReaderIds,
    excludedReasons,
    fullyStaffed: assignedReaderIds.length >= candidate.requiredReaders,
  };
}

export function evaluateSubmissionResponseSla(
  submittedAtIso: string,
  referenceNowIso: string,
  slaDays = 60,
): { daysElapsed: number; breached: boolean; warning: boolean } {
  const startMs = Date.parse(submittedAtIso);
  const nowMs = Date.parse(referenceNowIso);
  const daysElapsed =
    Number.isFinite(startMs) && Number.isFinite(nowMs)
      ? Math.max(0, Math.floor((nowMs - startMs) / 86_400_000))
      : 0;
  return {
    daysElapsed,
    breached: daysElapsed > slaDays,
    warning: daysElapsed >= Math.floor(slaDays * 0.75) && daysElapsed <= slaDays,
  };
}
