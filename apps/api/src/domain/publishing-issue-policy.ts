/**
 * Backend domain policy for curated literary issue publishing, release gates,
 * and archive export bounds.
 */

export interface IssueReleaseGateInput {
  readonly slug: string;
  readonly volumeNumber: number;
  readonly issueNumber: number;
  readonly entryCount: number;
  readonly totalWords: number;
  readonly archiveByteLength: number;
  readonly hasEditorialNote: boolean;
  readonly hasValidationErrors: boolean;
}

export interface IssueReleaseGateDecision {
  readonly allowed: boolean;
  readonly reasons: readonly string[];
  readonly canonicalIssueKey: string;
}

export const MAX_ISSUE_ENTRIES = 120;
export const MAX_ISSUE_ARCHIVE_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_ISSUE_SLUG_LENGTH = 80;

const ISSUE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Validates a literary issue slug for URL and archive safety. */
export function isValidIssueSlug(slug: string): boolean {
  return (
    typeof slug === "string" &&
    slug.length >= 2 &&
    slug.length <= MAX_ISSUE_SLUG_LENGTH &&
    ISSUE_SLUG_RE.test(slug)
  );
}

/** Derives a deterministic canonical issue key (`v{vol}-n{issue}-{slug}`). */
export function deriveCanonicalIssueKey(
  volumeNumber: number,
  issueNumber: number,
  slug: string,
): string {
  const safeSlug = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `v${volumeNumber}-n${issueNumber}-${safeSlug || "issue"}`;
}

/**
 * Evaluates whether a curated literary issue satisfies backend release gates
 * before publication or public archive distribution.
 */
export function evaluateIssueReleaseGate(
  input: IssueReleaseGateInput,
): IssueReleaseGateDecision {
  const reasons: string[] = [];

  if (!isValidIssueSlug(input.slug)) {
    reasons.push(
      "Issue slug must be 2-80 lowercase alphanumeric characters separated by single hyphens.",
    );
  }
  if (!Number.isInteger(input.volumeNumber) || input.volumeNumber < 1) {
    reasons.push("Volume number must be a positive integer.");
  }
  if (!Number.isInteger(input.issueNumber) || input.issueNumber < 1) {
    reasons.push("Issue number must be a positive integer.");
  }
  if (!Number.isInteger(input.entryCount) || input.entryCount < 1) {
    reasons.push("Issue must contain at least one published entry.");
  } else if (input.entryCount > MAX_ISSUE_ENTRIES) {
    reasons.push(`Issue exceeds maximum entry cap (${MAX_ISSUE_ENTRIES}).`);
  }
  if (!Number.isFinite(input.totalWords) || input.totalWords < 100) {
    reasons.push("Issue total word count must be at least 100 words.");
  }
  if (
    !Number.isFinite(input.archiveByteLength) ||
    input.archiveByteLength <= 0 ||
    input.archiveByteLength > MAX_ISSUE_ARCHIVE_BYTES
  ) {
    reasons.push(
      `Archive byte length must be between 1 and ${MAX_ISSUE_ARCHIVE_BYTES} bytes.`,
    );
  }
  if (!input.hasEditorialNote) {
    reasons.push("Editorial preface is required for public issue release.");
  }
  if (input.hasValidationErrors) {
    reasons.push("Resolve all structural/ISBN/ISSN audit errors before release.");
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    canonicalIssueKey: deriveCanonicalIssueKey(
      input.volumeNumber,
      input.issueNumber,
      input.slug,
    ),
  };
}
