/**
 * Literary Journal Submissions Intake & Rights Compliance Validator.
 *
 * Models real-world literary magazine submission guidelines:
 * - Genre-specific word/character count windows (flash fiction, short story,
 *   novella, literary essay, poetry, translation)
 * - First-serial rights & originality attestation checks
 * - Simultaneous submission tracking and partial/full withdrawal records
 * - Fee-waiver eligibility & reading-period open/closed enforcement
 * - Deterministic blind-packet preparation metadata
 */

export type SubmissionGenre =
  | 'flash_fiction'
  | 'short_story'
  | 'novella'
  | 'literary_essay'
  | 'poetry'
  | 'translation';

export type SubmissionStatus =
  | 'received'
  | 'in_blind_review'
  | 'shortlisted'
  | 'revise_and_resubmit'
  | 'accepted'
  | 'declined'
  | 'withdrawn';

export interface GenreWordWindow {
  minUnits: number;
  maxUnits: number;
  maxPiecesPerPacket: number;
  requiresSourceAttribution?: boolean;
}

export const DEFAULT_GENRE_WINDOWS: Record<SubmissionGenre, GenreWordWindow> = {
  flash_fiction: { minUnits: 150, maxUnits: 1500, maxPiecesPerPacket: 3 },
  short_story: { minUnits: 1500, maxUnits: 12000, maxPiecesPerPacket: 1 },
  novella: { minUnits: 12000, maxUnits: 45000, maxPiecesPerPacket: 1 },
  literary_essay: { minUnits: 1200, maxUnits: 10000, maxPiecesPerPacket: 1 },
  poetry: { minUnits: 20, maxUnits: 2500, maxPiecesPerPacket: 5 },
  translation: {
    minUnits: 200,
    maxUnits: 15000,
    maxPiecesPerPacket: 2,
    requiresSourceAttribution: true,
  },
};

export interface ReadingWindow {
  id: string;
  label: string;
  opensAtIso: string;
  closesAtIso: string;
  acceptedGenres: SubmissionGenre[];
  maxSubmissionsPerAuthor: number;
}

export interface ManuscriptSubmissionInput {
  id: string;
  authorId: string;
  authorName: string;
  authorEmail: string;
  authorHandle?: string;
  title: string;
  genre: SubmissionGenre;
  language: 'zh-CN' | 'zh-TW' | 'en';
  pieceCount: number;
  bodyText: string;
  coverLetter: string;
  simultaneousSubmission: boolean;
  previouslyPublished: boolean;
  firstSerialRightsConfirmed: boolean;
  aiDisclosure: 'human_authored' | 'translation_assist_disclosed' | 'undisclosed';
  originalSourceAuthor?: string;
  originalSourceTitle?: string;
  translationRightsCleared?: boolean;
  submittedAtIso: string;
}

export interface SubmissionValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  field: string;
  message: string;
}

export interface SubmissionIntakeEvaluation {
  acceptedForQueue: boolean;
  effectiveUnitCount: number;
  issues: SubmissionValidationIssue[];
  receiptCode: string;
}

export function countLiteraryUnits(text: string): number {
  let cjk = 0;
  let latinWords = 0;
  let inLatin = false;

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const isCjk =
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x3040 && cp <= 0x30ff);
    if (isCjk) {
      cjk += 1;
      inLatin = false;
    } else if (/[A-Za-z0-9']/.test(ch)) {
      if (!inLatin) {
        latinWords += 1;
        inLatin = true;
      }
    } else {
      inLatin = false;
    }
  }
  return cjk + latinWords;
}

export function generateSubmissionReceiptCode(submissionId: string, genre: SubmissionGenre, iso: string): string {
  const year = /^\d{4}/.test(iso) ? iso.slice(0, 4) : '2026';
  const genreCode: Record<SubmissionGenre, string> = {
    flash_fiction: 'FLS',
    short_story: 'FIC',
    novella: 'NOV',
    literary_essay: 'ESS',
    poetry: 'POE',
    translation: 'TRN',
  };
  const suffix = submissionId.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-6).padStart(6, '0');
  return `NW-${year}-${genreCode[genre]}-${suffix}`;
}

export function evaluateSubmissionIntake(
  input: ManuscriptSubmissionInput,
  readingWindow: ReadingWindow,
  priorAuthorSubmissionsInWindow = 0,
  customWindows?: Partial<Record<SubmissionGenre, GenreWordWindow>>,
): SubmissionIntakeEvaluation {
  const issues: SubmissionValidationIssue[] = [];
  const effectiveUnitCount = countLiteraryUnits(input.bodyText);
  const receiptCode = generateSubmissionReceiptCode(input.id, input.genre, input.submittedAtIso);

  const submittedMs = Date.parse(input.submittedAtIso);
  const openMs = Date.parse(readingWindow.opensAtIso);
  const closeMs = Date.parse(readingWindow.closesAtIso);

  if (Number.isFinite(submittedMs) && Number.isFinite(openMs) && Number.isFinite(closeMs)) {
    if (submittedMs < openMs || submittedMs > closeMs) {
      issues.push({
        code: 'READING_WINDOW_CLOSED',
        severity: 'error',
        field: 'submittedAtIso',
        message: `Reading window "${readingWindow.label}" is not open at ${input.submittedAtIso}.`,
      });
    }
  }

  if (!readingWindow.acceptedGenres.includes(input.genre)) {
    issues.push({
      code: 'GENRE_NOT_OPEN',
      severity: 'error',
      field: 'genre',
      message: `Genre "${input.genre}" is not accepted during "${readingWindow.label}".`,
    });
  }

  if (priorAuthorSubmissionsInWindow >= readingWindow.maxSubmissionsPerAuthor) {
    issues.push({
      code: 'AUTHOR_SUBMISSION_CAP_REACHED',
      severity: 'error',
      field: 'authorId',
      message: `Author has already submitted ${priorAuthorSubmissionsInWindow}/${readingWindow.maxSubmissionsPerAuthor} allowed packets in this window.`,
    });
  }

  if (input.title.trim().length < 2) {
    issues.push({
      code: 'MISSING_TITLE',
      severity: 'error',
      field: 'title',
      message: 'Manuscript title must be at least 2 characters.',
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.authorEmail.trim())) {
    issues.push({
      code: 'INVALID_EMAIL',
      severity: 'error',
      field: 'authorEmail',
      message: 'Valid contact email is required for editorial correspondence.',
    });
  }

  const windowSpec = customWindows?.[input.genre] ?? DEFAULT_GENRE_WINDOWS[input.genre];
  if (effectiveUnitCount < windowSpec.minUnits) {
    issues.push({
      code: 'BELOW_MIN_LENGTH',
      severity: 'error',
      field: 'bodyText',
      message: `Manuscript length (${effectiveUnitCount}) is below ${input.genre} minimum (${windowSpec.minUnits}).`,
    });
  }
  if (effectiveUnitCount > windowSpec.maxUnits) {
    issues.push({
      code: 'EXCEEDS_MAX_LENGTH',
      severity: 'error',
      field: 'bodyText',
      message: `Manuscript length (${effectiveUnitCount}) exceeds ${input.genre} maximum (${windowSpec.maxUnits}).`,
    });
  }
  if (input.pieceCount < 1 || input.pieceCount > windowSpec.maxPiecesPerPacket) {
    issues.push({
      code: 'INVALID_PIECE_COUNT',
      severity: 'error',
      field: 'pieceCount',
      message: `Packet must contain between 1 and ${windowSpec.maxPiecesPerPacket} pieces for ${input.genre}.`,
    });
  }

  if (input.previouslyPublished) {
    issues.push({
      code: 'PREVIOUSLY_PUBLISHED',
      severity: 'error',
      field: 'previouslyPublished',
      message: 'Only unpublished works are eligible for first-serial publication.',
    });
  }

  if (!input.firstSerialRightsConfirmed) {
    issues.push({
      code: 'RIGHTS_UNCONFIRMED',
      severity: 'error',
      field: 'firstSerialRightsConfirmed',
      message: 'Author must confirm first-serial publication rights availability.',
    });
  }

  if (input.aiDisclosure === 'undisclosed') {
    issues.push({
      code: 'MISSING_AUTHORSHIP_DISCLOSURE',
      severity: 'error',
      field: 'aiDisclosure',
      message: 'Authorship & tooling disclosure is required.',
    });
  }

  if (windowSpec.requiresSourceAttribution) {
    if (!input.originalSourceAuthor?.trim() || !input.originalSourceTitle?.trim()) {
      issues.push({
        code: 'MISSING_TRANSLATION_SOURCE',
        severity: 'error',
        field: 'originalSourceAuthor',
        message: 'Translations must cite the original author and source work title.',
      });
    }
    if (!input.translationRightsCleared) {
      issues.push({
        code: 'TRANSLATION_RIGHTS_UNCLEARED',
        severity: 'error',
        field: 'translationRightsCleared',
        message: 'Translation rights clearance or public-domain confirmation is required.',
      });
    }
  }

  if (input.simultaneousSubmission) {
    issues.push({
      code: 'SIMULTANEOUS_SUBMISSION_NOTE',
      severity: 'warning',
      field: 'simultaneousSubmission',
      message: 'Simultaneous submission flagged; author must withdraw promptly if accepted elsewhere.',
    });
  }

  if (input.coverLetter.trim().length < 20) {
    issues.push({
      code: 'BRIEF_COVER_LETTER',
      severity: 'warning',
      field: 'coverLetter',
      message: 'Cover letter is very short; consider adding a brief author bio and context.',
    });
  }

  return {
    acceptedForQueue: !issues.some((i) => i.severity === 'error'),
    effectiveUnitCount,
    issues,
    receiptCode,
  };
}
