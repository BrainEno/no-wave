/**
 * Moderation audit-log sanitizer & redaction guard (#415 / ADR 0026).
 *
 * Guarantees that moderation audit records (`case.read`, `decision.created`,
 * `appeal.created`, `appeal.resolved`) capture actor, action, target IDs, and
 * version transitions while strictly stripping report free text, reporter
 * identity, evidence excerpts, and credential-like tokens before persistence
 * or structured log emission.
 */

export type ModerationAuditEventKind =
  | "case.read"
  | "decision.created"
  | "hold.applied"
  | "hold.released"
  | "appeal.created"
  | "appeal.resolved";

export type RawModerationAuditInput = Readonly<{
  eventKind: ModerationAuditEventKind;
  caseId: string;
  actorUserId: string;
  targetKind: "article" | "comment" | "profile" | "message";
  targetId: string;
  previousVersion?: number | null;
  nextVersion?: number | null;
  reasonCategory?: string | null;
  occurredAtIso?: string;
  /** Potentially sensitive fields that MUST be stripped if callers pass extra keys. */
  [extraKey: string]: unknown;
}>;

export type SanitizedModerationAuditRecord = Readonly<{
  eventKind: ModerationAuditEventKind;
  caseId: string;
  actorUserId: string;
  targetKind: "article" | "comment" | "profile" | "message";
  targetId: string;
  previousVersion: number | null;
  nextVersion: number | null;
  reasonCategory: string | null;
  occurredAtIso: string;
  strippedKeys: readonly string[];
}>;

const ALLOWED_AUDIT_KEYS = new Set([
  "eventKind",
  "caseId",
  "actorUserId",
  "targetKind",
  "targetId",
  "previousVersion",
  "nextVersion",
  "reasonCategory",
  "occurredAtIso",
]);

const FORBIDDEN_SUBSTRINGS = [
  "reporter",
  "freetext",
  "free_text",
  "evidence",
  "details",
  "body",
  "statement",
  "password",
  "token",
  "secret",
];

function sanitizeId(raw: string, maxLen = 64): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_.:-]/g, "");
  return cleaned.slice(0, maxLen);
}

export function sanitizeModerationAuditEntry(
  raw: RawModerationAuditInput,
  nowIso: string = new Date().toISOString(),
): SanitizedModerationAuditRecord {
  const strippedKeys: string[] = [];

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_AUDIT_KEYS.has(key)) {
      strippedKeys.push(key);
    }
  }
  strippedKeys.sort();

  const previousVersion =
    typeof raw.previousVersion === "number" &&
    Number.isInteger(raw.previousVersion) &&
    raw.previousVersion >= 0
      ? raw.previousVersion
      : null;

  const nextVersion =
    typeof raw.nextVersion === "number" &&
    Number.isInteger(raw.nextVersion) &&
    raw.nextVersion >= 0
      ? raw.nextVersion
      : null;

  const reasonCategory =
    typeof raw.reasonCategory === "string" && raw.reasonCategory.trim().length > 0
      ? sanitizeId(raw.reasonCategory, 32)
      : null;

  return Object.freeze({
    eventKind: raw.eventKind,
    caseId: sanitizeId(raw.caseId),
    actorUserId: sanitizeId(raw.actorUserId),
    targetKind: raw.targetKind,
    targetId: sanitizeId(raw.targetId),
    previousVersion,
    nextVersion,
    reasonCategory,
    occurredAtIso:
      typeof raw.occurredAtIso === "string" && raw.occurredAtIso.trim().length > 0
        ? raw.occurredAtIso.trim()
        : nowIso,
    strippedKeys: Object.freeze(strippedKeys),
  });
}

export function assertAuditRecordHasNoSensitiveKeys(
  record: Record<string, unknown>,
): { safe: boolean; violations: readonly string[] } {
  const violations: string[] = [];
  for (const key of Object.keys(record)) {
    if (key === "strippedKeys") continue;
    const lower = key.toLowerCase();
    if (FORBIDDEN_SUBSTRINGS.some((token) => lower.includes(token))) {
      violations.push(key);
    }
  }
  return {
    safe: violations.length === 0,
    violations: Object.freeze(violations),
  };
}
