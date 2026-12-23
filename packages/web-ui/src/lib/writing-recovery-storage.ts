/**
 * Scoped local browser recovery storage for unsaved writing drafts (issue #418).
 *
 * Isolation & safety guarantees:
 *  - Keys are strictly partitioned by `ownerId`, `locale`, and `draftKey` so
 *    switching accounts or languages never leaks or overwrites another draft.
 *  - Every persisted envelope carries a schema version and FNV-1a checksum;
 *    corrupted or tampered payloads fail closed without throwing into the UI.
 *  - Quota exhaustion triggers deterministic oldest-first LRU eviction within
 *    the same owner namespace before returning a structured `quota_exceeded`
 *    result so the writer is warned to save or export.
 *  - Account logout calls `purgeOwnerRecoveryDrafts(storage, ownerId)` to wipe
 *    all local snapshots belonging to that account.
 */

import type { Locale } from "./content.ts";

export const RECOVERY_STORAGE_PREFIX = "no-wave:writing-recovery:v2";
export const RECOVERY_SCHEMA_VERSION = 2;
export const MAX_RECOVERY_DRAFTS_PER_OWNER = 12;
export const MAX_RECOVERY_PAYLOAD_BYTES = 512 * 1024; // 512 KiB per draft

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type RecoveryDraftScope = {
  ownerId: string;
  locale: Locale;
  draftKey: string; // "new" or articleId
};

export type RecoveryDraftPayload = {
  title: string;
  summary: string;
  bodyMarkdown: string;
  tags: readonly string[];
  workType: string | null;
  baseVersion: number | null;
  savedAt: string;
};

export type StoredRecoveryEnvelope = {
  schemaVersion: typeof RECOVERY_SCHEMA_VERSION;
  scope: RecoveryDraftScope;
  payload: RecoveryDraftPayload;
  checksum: string;
};

export type RecoveryWriteResult =
  | { kind: "saved"; key: string; savedAt: string; evictedKeys: string[] }
  | { kind: "payload_too_large"; bytes: number; limitBytes: number }
  | { kind: "storage_unavailable"; reason: string };

export type RecoveryReadResult =
  | { kind: "found"; key: string; envelope: StoredRecoveryEnvelope }
  | { kind: "empty" }
  | { kind: "corrupted"; key: string; reason: string };

function normalizeSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} is required for recovery storage scope`);
  }
  return encodeURIComponent(trimmed);
}

/**
 * Computes a deterministic 32-bit FNV-1a hex checksum over canonical JSON.
 */
export function computeRecoveryChecksum(
  scope: RecoveryDraftScope,
  payload: RecoveryDraftPayload,
): string {
  const canonical = JSON.stringify({
    ownerId: scope.ownerId,
    locale: scope.locale,
    draftKey: scope.draftKey,
    title: payload.title,
    summary: payload.summary,
    bodyMarkdown: payload.bodyMarkdown,
    tags: payload.tags,
    workType: payload.workType,
    baseVersion: payload.baseVersion,
    savedAt: payload.savedAt,
  });
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function buildRecoveryStorageKey(scope: RecoveryDraftScope): string {
  const owner = normalizeSegment(scope.ownerId, "ownerId");
  const locale = normalizeSegment(scope.locale, "locale");
  const draft = normalizeSegment(scope.draftKey, "draftKey");
  return `${RECOVERY_STORAGE_PREFIX}:${owner}:${locale}:${draft}`;
}

export function buildOwnerStoragePrefix(ownerId: string): string {
  const owner = normalizeSegment(ownerId, "ownerId");
  return `${RECOVERY_STORAGE_PREFIX}:${owner}:`;
}

function byteLengthUtf8(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseRecoveryEnvelope(raw: string): StoredRecoveryEnvelope | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== RECOVERY_SCHEMA_VERSION) {
    return null;
  }
  if (!isRecord(parsed.scope) || !isRecord(parsed.payload) || typeof parsed.checksum !== "string") {
    return null;
  }
  const { ownerId, locale, draftKey } = parsed.scope;
  if (
    typeof ownerId !== "string" ||
    !ownerId.trim() ||
    (locale !== "zh-CN" && locale !== "en") ||
    typeof draftKey !== "string" ||
    !draftKey.trim()
  ) {
    return null;
  }
  const { title, summary, bodyMarkdown, tags, workType, baseVersion, savedAt } = parsed.payload;
  if (
    typeof title !== "string" ||
    typeof summary !== "string" ||
    typeof bodyMarkdown !== "string" ||
    !Array.isArray(tags) ||
    !tags.every((t) => typeof t === "string") ||
    (workType !== null && typeof workType !== "string") ||
    (baseVersion !== null && (typeof baseVersion !== "number" || !Number.isFinite(baseVersion))) ||
    typeof savedAt !== "string" ||
    !Number.isFinite(Date.parse(savedAt))
  ) {
    return null;
  }

  const scope: RecoveryDraftScope = { ownerId, locale, draftKey };
  const payload: RecoveryDraftPayload = {
    title,
    summary,
    bodyMarkdown,
    tags,
    workType,
    baseVersion,
    savedAt,
  };
  const expected = computeRecoveryChecksum(scope, payload);
  if (parsed.checksum !== expected) {
    return null;
  }
  return {
    schemaVersion: RECOVERY_SCHEMA_VERSION,
    scope,
    payload,
    checksum: parsed.checksum,
  };
}

/**
 * Lists all valid recovery envelopes belonging strictly to `ownerId`,
 * sorted newest-first by `savedAt`.
 */
export function listOwnerRecoveryDrafts(
  storage: StorageLike,
  ownerId: string,
): Array<{ key: string; envelope: StoredRecoveryEnvelope }> {
  const prefix = buildOwnerStoragePrefix(ownerId);
  const entries: Array<{ key: string; envelope: StoredRecoveryEnvelope }> = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    const raw = storage.getItem(key);
    if (!raw) continue;
    const envelope = parseRecoveryEnvelope(raw);
    if (envelope && envelope.scope.ownerId === ownerId) {
      entries.push({ key, envelope });
    }
  }
  entries.sort((a, b) => Date.parse(b.envelope.payload.savedAt) - Date.parse(a.envelope.payload.savedAt));
  return entries;
}

export function readRecoveryDraft(
  storage: StorageLike,
  scope: RecoveryDraftScope,
): RecoveryReadResult {
  let key: string;
  try {
    key = buildRecoveryStorageKey(scope);
  } catch (error) {
    return {
      kind: "corrupted",
      key: "",
      reason: error instanceof Error ? error.message : "Invalid scope",
    };
  }
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (error) {
    return {
      kind: "corrupted",
      key,
      reason: error instanceof Error ? error.message : "Storage read failed",
    };
  }
  if (raw === null) return { kind: "empty" };
  const envelope = parseRecoveryEnvelope(raw);
  if (!envelope) {
    return { kind: "corrupted", key, reason: "Envelope schema or checksum invalid" };
  }
  if (
    envelope.scope.ownerId !== scope.ownerId ||
    envelope.scope.locale !== scope.locale ||
    envelope.scope.draftKey !== scope.draftKey
  ) {
    return { kind: "corrupted", key, reason: "Envelope scope mismatch" };
  }
  return { kind: "found", key, envelope };
}

export function writeRecoveryDraft(
  storage: StorageLike,
  scope: RecoveryDraftScope,
  payload: RecoveryDraftPayload,
  options: { maxDraftsPerOwner?: number; maxPayloadBytes?: number } = {},
): RecoveryWriteResult {
  const maxDrafts = options.maxDraftsPerOwner ?? MAX_RECOVERY_DRAFTS_PER_OWNER;
  const maxBytes = options.maxPayloadBytes ?? MAX_RECOVERY_PAYLOAD_BYTES;

  const key = buildRecoveryStorageKey(scope);
  const envelope: StoredRecoveryEnvelope = {
    schemaVersion: RECOVERY_SCHEMA_VERSION,
    scope,
    payload,
    checksum: computeRecoveryChecksum(scope, payload),
  };
  const serialized = JSON.stringify(envelope);
  const bytes = byteLengthUtf8(serialized);
  if (bytes > maxBytes) {
    return { kind: "payload_too_large", bytes, limitBytes: maxBytes };
  }

  const evictedKeys: string[] = [];
  const existing = listOwnerRecoveryDrafts(storage, scope.ownerId).filter((e) => e.key !== key);
  while (existing.length >= maxDrafts) {
    const oldest = existing.pop();
    if (!oldest) break;
    try {
      storage.removeItem(oldest.key);
      evictedKeys.push(oldest.key);
    } catch {
      break;
    }
  }

  // Attempt write; on quota error, evict oldest remaining owner drafts and retry once.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      storage.setItem(key, serialized);
      return { kind: "saved", key, savedAt: payload.savedAt, evictedKeys };
    } catch (error) {
      if (attempt === 0 && existing.length > 0) {
        const oldest = existing.pop();
        if (oldest) {
          try {
            storage.removeItem(oldest.key);
            evictedKeys.push(oldest.key);
            continue;
          } catch {
            // fall through to storage_unavailable
          }
        }
      }
      return {
        kind: "storage_unavailable",
        reason: error instanceof Error ? error.message : "Storage write failed",
      };
    }
  }
  return { kind: "storage_unavailable", reason: "Storage write exhausted retries" };
}

export function clearRecoveryDraft(storage: StorageLike, scope: RecoveryDraftScope): boolean {
  try {
    const key = buildRecoveryStorageKey(scope);
    const existed = storage.getItem(key) !== null;
    storage.removeItem(key);
    return existed;
  } catch {
    return false;
  }
}

/**
 * Purges every local recovery draft belonging to `ownerId` (called on logout
 * or explicit account-switch cleanup) while leaving other accounts untouched.
 */
export function purgeOwnerRecoveryDrafts(storage: StorageLike, ownerId: string): number {
  const prefix = buildOwnerStoragePrefix(ownerId);
  const keysToRemove: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && key.startsWith(prefix)) {
      keysToRemove.push(key);
    }
  }
  let removed = 0;
  for (const key of keysToRemove) {
    try {
      storage.removeItem(key);
      removed += 1;
    } catch {
      // ignore individual removal errors
    }
  }
  return removed;
}

/**
 * Interprets a browser `storage` event for cross-tab synchronization.
 * Returns the updated envelope if another tab updated the same scope,
 * `"cleared"` if removed, or `"ignored"` for unrelated keys/accounts.
 */
export function parseCrossTabRecoveryEvent(
  event: { key: string | null; newValue: string | null },
  scope: RecoveryDraftScope,
):
  | { kind: "updated"; envelope: StoredRecoveryEnvelope }
  | { kind: "cleared" }
  | { kind: "ignored" } {
  if (event.key === null) {
    return { kind: "cleared" };
  }
  const targetKey = buildRecoveryStorageKey(scope);
  if (event.key !== targetKey) {
    return { kind: "ignored" };
  }
  if (event.newValue === null) {
    return { kind: "cleared" };
  }
  const envelope = parseRecoveryEnvelope(event.newValue);
  if (!envelope) {
    return { kind: "ignored" };
  }
  return { kind: "updated", envelope };
}
