/**
 * Deterministic recovery bundle export, import, and diff preview (issue #418).
 *
 * Allows writers to inspect, export, and verify unsaved local drafts before
 * accepting or rejecting restoration—never mutating server state automatically.
 */

import {
  RECOVERY_SCHEMA_VERSION,
  computeRecoveryChecksum,
  parseRecoveryEnvelope,
  type RecoveryDraftPayload,
  type RecoveryDraftScope,
  type StoredRecoveryEnvelope,
} from "./writing-recovery-storage.ts";

export type RecoveryDiffSummary = Readonly<{
  titleChanged: boolean;
  summaryChanged: boolean;
  bodyChanged: boolean;
  tagsChanged: boolean;
  currentWordCount: number;
  recoveredWordCount: number;
  wordCountDelta: number;
  excerpt: string;
}>;

export type RecoveryExportBundle = Readonly<{
  filename: string;
  mimeType: string;
  content: string;
  byteLength: number;
}>;

/**
 * Counts words/CJK characters consistently for Chinese and English drafts.
 */
export function countDraftWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjkChars = (trimmed.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) ?? []).length;
  const latinWords = trimmed
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, " ")
    .split(/\s+/)
    .filter((token) => /[a-zA-Z0-9]/.test(token)).length;
  return cjkChars + latinWords;
}

export function sanitizeExportFilename(title: string, savedAt: string, ext: "json" | "md"): string {
  const slugBase = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const datePart = savedAt.slice(0, 19).replace(/[:T]/g, "-").replace(/[^0-9-]/g, "");
  const safeSlug = slugBase || "untitled-draft";
  const safeDate = datePart || "snapshot";
  return `no-wave-draft-${safeSlug}-${safeDate}.${ext}`;
}

export function buildRecoveryJsonExport(
  scope: RecoveryDraftScope,
  payload: RecoveryDraftPayload,
): RecoveryExportBundle {
  const envelope: StoredRecoveryEnvelope = {
    schemaVersion: RECOVERY_SCHEMA_VERSION,
    scope,
    payload,
    checksum: computeRecoveryChecksum(scope, payload),
  };
  const content = `${JSON.stringify(envelope, null, 2)}\n`;
  return Object.freeze({
    filename: sanitizeExportFilename(payload.title, payload.savedAt, "json"),
    mimeType: "application/json;charset=utf-8",
    content,
    byteLength: new TextEncoder().encode(content).byteLength,
  });
}

export function buildRecoveryMarkdownExport(
  scope: RecoveryDraftScope,
  payload: RecoveryDraftPayload,
): RecoveryExportBundle {
  const lines: string[] = [
    "---",
    `title: ${JSON.stringify(payload.title)}`,
    `locale: ${scope.locale}`,
    `draftKey: ${JSON.stringify(scope.draftKey)}`,
    `savedAt: ${JSON.stringify(payload.savedAt)}`,
    `tags: ${JSON.stringify(payload.tags)}`,
    "---",
    "",
  ];
  if (payload.summary.trim()) {
    lines.push(`> ${payload.summary.trim().replace(/\n+/g, " ")}`, "");
  }
  lines.push(payload.bodyMarkdown, "");
  const content = lines.join("\n");
  return Object.freeze({
    filename: sanitizeExportFilename(payload.title, payload.savedAt, "md"),
    mimeType: "text/markdown;charset=utf-8",
    content,
    byteLength: new TextEncoder().encode(content).byteLength,
  });
}

export type RecoveryImportResult =
  | { kind: "ok"; envelope: StoredRecoveryEnvelope }
  | { kind: "invalid"; reason: string };

/**
 * Parses and validates an exported JSON recovery bundle.
 * Rejects tampered checksums or mismatched owner scopes when `expectedOwnerId` is provided.
 */
export function parseRecoveryJsonExport(
  rawJson: string,
  expectedOwnerId?: string,
): RecoveryImportResult {
  const envelope = parseRecoveryEnvelope(rawJson);
  if (!envelope) {
    return {
      kind: "invalid",
      reason: "Backup file failed schema or checksum verification",
    };
  }
  if (expectedOwnerId && envelope.scope.ownerId !== expectedOwnerId) {
    return {
      kind: "invalid",
      reason: "Backup file belongs to a different account",
    };
  }
  return { kind: "ok", envelope };
}

function normalizeTags(tags: readonly string[]): string {
  return [...tags].map((t) => t.trim()).filter(Boolean).sort().join(",");
}

export function summarizeRecoveryDiff(
  current: Pick<RecoveryDraftPayload, "title" | "summary" | "bodyMarkdown" | "tags">,
  recovered: Pick<RecoveryDraftPayload, "title" | "summary" | "bodyMarkdown" | "tags">,
  maxExcerptChars = 140,
): RecoveryDiffSummary {
  const currentWordCount = countDraftWords(current.bodyMarkdown);
  const recoveredWordCount = countDraftWords(recovered.bodyMarkdown);
  const flatBody = recovered.bodyMarkdown.replace(/\s+/g, " ").trim();
  const excerpt =
    flatBody.length > maxExcerptChars
      ? `${flatBody.slice(0, Math.max(0, maxExcerptChars - 1))}…`
      : flatBody;

  return Object.freeze({
    titleChanged: current.title.trim() !== recovered.title.trim(),
    summaryChanged: current.summary.trim() !== recovered.summary.trim(),
    bodyChanged: current.bodyMarkdown !== recovered.bodyMarkdown,
    tagsChanged: normalizeTags(current.tags) !== normalizeTags(recovered.tags),
    currentWordCount,
    recoveredWordCount,
    wordCountDelta: recoveredWordCount - currentWordCount,
    excerpt,
  });
}
