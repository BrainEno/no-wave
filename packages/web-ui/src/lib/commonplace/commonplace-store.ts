/**
 * Cross-Article Commonplace Book Store (摘录本 / 札记馆).
 *
 * Aggregates every per-work passage annotation stored under `nw-passages-v1:*`
 * into a unified, queryable, local-first literary commonplace book, enriched
 * with thematic dossiers, reader tags, review schedules, and work metadata.
 *
 * Design principles:
 * - Zero backend dependency: all state stays private in the reader's browser.
 * - Strict runtime validation on every read and import (malformed entries are
 *   dropped cleanly rather than crashing the UI).
 * - Bounded capacities (dossiers, tags, backup size) to prevent quota abuse.
 */

import type { Locale, WorkType } from "../content.ts";
import {
  PASSAGE_STORAGE_PREFIX,
  parsePassages,
  type Passage,
} from "../passages.ts";
import type { ShelfRecord } from "../reading-shelf.ts";

export const COMMONPLACE_META_STORAGE_KEY = "nw-commonplace-meta-v1";
export const COMMONPLACE_BACKUP_VERSION = 1 as const;
export const MAX_DOSSIERS = 40;
export const MAX_TAGS_PER_ENTRY = 8;
export const MAX_TAG_LENGTH = 32;
export const MAX_DOSSIER_TITLE_LENGTH = 64;
export const MAX_DOSSIER_DESC_LENGTH = 200;
export const MAX_BACKUP_BYTES = 1_048_576; // 1 MiB

export type ReviewStatus = "active" | "archived";

export interface PassageReviewState {
  /** Number of completed resurfacing reviews (0 = never reviewed). */
  readonly reviewCount: number;
  /** Current interval in days before the next resurfacing. */
  readonly intervalDays: number;
  /** Epoch ms when the passage was last reviewed (0 if never). */
  readonly lastReviewedAt: number;
  /** Epoch ms when the passage is next eligible for resurfacing. */
  readonly nextReviewAt: number;
  /** Whether the passage participates in daily resurfacing. */
  readonly status: ReviewStatus;
}

export interface CommonplaceDossier {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PassageMetaOverlay {
  readonly dossierIds: readonly string[];
  readonly tags: readonly string[];
  readonly review: PassageReviewState;
  readonly favorite: boolean;
}

export interface CommonplaceMetaStore {
  readonly version: 1;
  readonly dossiers: readonly CommonplaceDossier[];
  /** Keyed by `${slug}::${passageId}`. */
  readonly overlays: Readonly<Record<string, PassageMetaOverlay>>;
}

export interface CommonplaceEntry {
  /** Stable composite identity `${slug}::${passage.id}`. */
  readonly key: string;
  readonly slug: string;
  readonly passage: Passage;
  readonly workTitle: string;
  readonly authorName: string;
  readonly workType: WorkType;
  readonly locale: Locale;
  readonly dossierIds: readonly string[];
  readonly tags: readonly string[];
  readonly review: PassageReviewState;
  readonly favorite: boolean;
}

export interface CommonplaceBackupPayload {
  readonly version: typeof COMMONPLACE_BACKUP_VERSION;
  readonly exportedAt: string;
  readonly dossiers: readonly CommonplaceDossier[];
  readonly entries: readonly {
    readonly slug: string;
    readonly passage: Passage;
    readonly overlay: PassageMetaOverlay;
  }[];
}

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function commonplaceEntryKey(slug: string, passageId: string): string {
  return `${slug}::${passageId}`;
}

export function createDefaultReviewState(createdAt: number): PassageReviewState {
  const base = Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0;
  return {
    reviewCount: 0,
    intervalDays: 1,
    lastReviewedAt: 0,
    nextReviewAt: base,
    status: "active",
  };
}

export function createEmptyMetaStore(): CommonplaceMetaStore {
  return {
    version: 1,
    dossiers: [],
    overlays: {},
  };
}

export function normalizeTag(raw: string): string | null {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return null;
  const chars = Array.from(cleaned);
  if (chars.length > MAX_TAG_LENGTH) {
    return chars.slice(0, MAX_TAG_LENGTH).join("");
  }
  return cleaned;
}

export function normalizeTagList(raw: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = normalizeTag(item);
    if (!tag) continue;
    const folded = tag.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    out.push(tag);
    if (out.length >= MAX_TAGS_PER_ENTRY) break;
  }
  return out;
}

function parseReviewState(raw: unknown, fallbackCreatedAt: number): PassageReviewState {
  if (!raw || typeof raw !== "object") {
    return createDefaultReviewState(fallbackCreatedAt);
  }
  const obj = raw as Record<string, unknown>;
  const reviewCount =
    typeof obj.reviewCount === "number" && Number.isInteger(obj.reviewCount) && obj.reviewCount >= 0
      ? Math.min(obj.reviewCount, 10_000)
      : 0;
  const intervalDays =
    typeof obj.intervalDays === "number" && Number.isFinite(obj.intervalDays) && obj.intervalDays >= 1
      ? Math.min(Math.round(obj.intervalDays), 365)
      : 1;
  const lastReviewedAt =
    typeof obj.lastReviewedAt === "number" && Number.isFinite(obj.lastReviewedAt) && obj.lastReviewedAt >= 0
      ? obj.lastReviewedAt
      : 0;
  const nextReviewAt =
    typeof obj.nextReviewAt === "number" && Number.isFinite(obj.nextReviewAt) && obj.nextReviewAt >= 0
      ? obj.nextReviewAt
      : fallbackCreatedAt;
  const status: ReviewStatus = obj.status === "archived" ? "archived" : "active";
  return { reviewCount, intervalDays, lastReviewedAt, nextReviewAt, status };
}

function parseDossier(raw: unknown): CommonplaceDossier | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.title !== "string" || !obj.title.trim()) return null;
  const title = Array.from(obj.title.trim()).slice(0, MAX_DOSSIER_TITLE_LENGTH).join("");
  const description =
    typeof obj.description === "string"
      ? Array.from(obj.description.trim()).slice(0, MAX_DOSSIER_DESC_LENGTH).join("")
      : "";
  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : 0;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt;
  return {
    id: obj.id.trim().slice(0, 80),
    title,
    description,
    createdAt,
    updatedAt,
  };
}

export function parseCommonplaceMetaStore(raw: string | null): CommonplaceMetaStore {
  if (!raw) return createEmptyMetaStore();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return createEmptyMetaStore();
  }
  if (!parsed || typeof parsed !== "object") return createEmptyMetaStore();
  const obj = parsed as Record<string, unknown>;

  const dossiers: CommonplaceDossier[] = [];
  const validDossierIds = new Set<string>();
  if (Array.isArray(obj.dossiers)) {
    for (const item of obj.dossiers) {
      const dossier = parseDossier(item);
      if (!dossier || validDossierIds.has(dossier.id)) continue;
      validDossierIds.add(dossier.id);
      dossiers.push(dossier);
      if (dossiers.length >= MAX_DOSSIERS) break;
    }
  }

  const overlays: Record<string, PassageMetaOverlay> = {};
  if (obj.overlays && typeof obj.overlays === "object" && !Array.isArray(obj.overlays)) {
    for (const [key, val] of Object.entries(obj.overlays as Record<string, unknown>)) {
      if (!key.includes("::") || !val || typeof val !== "object") continue;
      const item = val as Record<string, unknown>;
      const dossierIds = Array.isArray(item.dossierIds)
        ? [...new Set(item.dossierIds.filter((id): id is string => typeof id === "string" && validDossierIds.has(id)))]
        : [];
      const tags = Array.isArray(item.tags) ? normalizeTagList(item.tags) : [];
      const review = parseReviewState(item.review, 0);
      const favorite = item.favorite === true;
      overlays[key] = { dossierIds, tags, review, favorite };
    }
  }

  return { version: 1, dossiers, overlays };
}

export function loadCommonplaceMetaStore(storage: StorageLike | null): CommonplaceMetaStore {
  if (!storage) return createEmptyMetaStore();
  try {
    return parseCommonplaceMetaStore(storage.getItem(COMMONPLACE_META_STORAGE_KEY));
  } catch {
    return createEmptyMetaStore();
  }
}

export function saveCommonplaceMetaStore(
  storage: StorageLike | null,
  store: CommonplaceMetaStore,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(COMMONPLACE_META_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

/**
 * Scans every `nw-passages-v1:<slug>` key in `storage` and combines it with
 * reading-shelf metadata and the commonplace overlay store.
 */
export function collectCommonplaceEntries(
  storage: StorageLike | null,
  shelfRecords: readonly ShelfRecord[],
  meta: CommonplaceMetaStore,
  defaultLocale: Locale = "zh-CN",
): CommonplaceEntry[] {
  if (!storage) return [];

  const shelfBySlug = new Map<string, ShelfRecord>();
  for (const record of shelfRecords) {
    if (!shelfBySlug.has(record.slug)) {
      shelfBySlug.set(record.slug, record);
    }
  }

  const entries: CommonplaceEntry[] = [];
  const totalKeys = storage.length;
  for (let i = 0; i < totalKeys; i += 1) {
    const storageKey = storage.key(i);
    if (!storageKey || !storageKey.startsWith(PASSAGE_STORAGE_PREFIX)) continue;
    const slug = storageKey.slice(PASSAGE_STORAGE_PREFIX.length).trim();
    if (!slug) continue;

    let raw: string | null = null;
    try {
      raw = storage.getItem(storageKey);
    } catch {
      continue;
    }
    const passages = parsePassages(raw);
    if (passages.length === 0) continue;

    const shelf = shelfBySlug.get(slug);
    const workTitle = shelf?.title || slug;
    const authorName = shelf?.author || "";
    const workType: WorkType = shelf?.workType ?? "other";
    const locale: Locale = shelf?.locale ?? defaultLocale;

    for (const passage of passages) {
      const key = commonplaceEntryKey(slug, passage.id);
      const overlay = meta.overlays[key];
      entries.push({
        key,
        slug,
        passage,
        workTitle,
        authorName,
        workType,
        locale,
        dossierIds: overlay?.dossierIds ?? [],
        tags: overlay?.tags ?? [],
        review: overlay?.review ?? createDefaultReviewState(passage.createdAt),
        favorite: overlay?.favorite ?? false,
      });
    }
  }

  return entries.sort((a, b) => b.passage.updatedAt - a.passage.updatedAt);
}

/** Pure helper: create or update a thematic dossier. */
export function upsertDossier(
  store: CommonplaceMetaStore,
  input: { id?: string; title: string; description?: string; nowMs?: number },
): { store: CommonplaceMetaStore; dossier: CommonplaceDossier } | { error: "empty_title" | "limit_reached" } {
  const title = Array.from(input.title.trim()).slice(0, MAX_DOSSIER_TITLE_LENGTH).join("");
  if (!title) return { error: "empty_title" };
  const description = Array.from((input.description ?? "").trim())
    .slice(0, MAX_DOSSIER_DESC_LENGTH)
    .join("");
  const now = input.nowMs ?? Date.now();

  if (input.id) {
    const existing = store.dossiers.find((d) => d.id === input.id);
    if (existing) {
      const updated: CommonplaceDossier = {
        ...existing,
        title,
        description,
        updatedAt: now,
      };
      return {
        dossier: updated,
        store: {
          ...store,
          dossiers: store.dossiers.map((d) => (d.id === existing.id ? updated : d)),
        },
      };
    }
  }

  if (store.dossiers.length >= MAX_DOSSIERS) {
    return { error: "limit_reached" };
  }

  const id = input.id?.trim().slice(0, 80) || `dos-${now.toString(36)}-${store.dossiers.length + 1}`;
  const created: CommonplaceDossier = {
    id,
    title,
    description,
    createdAt: now,
    updatedAt: now,
  };
  return {
    dossier: created,
    store: {
      ...store,
      dossiers: [...store.dossiers, created],
    },
  };
}

/** Pure helper: delete a dossier and detach it from all overlays. */
export function removeDossier(store: CommonplaceMetaStore, dossierId: string): CommonplaceMetaStore {
  const nextDossiers = store.dossiers.filter((d) => d.id !== dossierId);
  if (nextDossiers.length === store.dossiers.length) return store;
  const nextOverlays: Record<string, PassageMetaOverlay> = {};
  for (const [key, overlay] of Object.entries(store.overlays)) {
    nextOverlays[key] = {
      ...overlay,
      dossierIds: overlay.dossierIds.filter((id) => id !== dossierId),
    };
  }
  return { ...store, dossiers: nextDossiers, overlays: nextOverlays };
}

/** Pure helper: update overlay fields for a specific passage key. */
export function updateEntryOverlay(
  store: CommonplaceMetaStore,
  key: string,
  fallbackCreatedAt: number,
  updater: (current: PassageMetaOverlay) => PassageMetaOverlay,
): CommonplaceMetaStore {
  const existing: PassageMetaOverlay = store.overlays[key] ?? {
    dossierIds: [],
    tags: [],
    review: createDefaultReviewState(fallbackCreatedAt),
    favorite: false,
  };
  const updated = updater(existing);
  const validDossiers = new Set(store.dossiers.map((d) => d.id));
  const sanitized: PassageMetaOverlay = {
    dossierIds: [...new Set(updated.dossierIds.filter((id) => validDossiers.has(id)))],
    tags: normalizeTagList(updated.tags),
    review: updated.review,
    favorite: Boolean(updated.favorite),
  };
  return {
    ...store,
    overlays: {
      ...store.overlays,
      [key]: sanitized,
    },
  };
}

/** Builds a portable JSON backup of all passages + dossiers + review metadata. */
export function buildCommonplaceBackup(
  entries: readonly CommonplaceEntry[],
  meta: CommonplaceMetaStore,
  nowIso = new Date().toISOString(),
): CommonplaceBackupPayload {
  return {
    version: COMMONPLACE_BACKUP_VERSION,
    exportedAt: nowIso,
    dossiers: meta.dossiers,
    entries: entries.map((entry) => ({
      slug: entry.slug,
      passage: entry.passage,
      overlay: {
        dossierIds: entry.dossierIds,
        tags: entry.tags,
        review: entry.review,
        favorite: entry.favorite,
      },
    })),
  };
}

/**
 * Projects updated commonplace metadata onto already-loaded entries in O(n)
 * without re-scanning or re-parsing every `nw-passages-v1:*` key in storage.
 */
export function applyMetaToEntries(
  entries: readonly CommonplaceEntry[],
  meta: CommonplaceMetaStore,
): CommonplaceEntry[] {
  return entries.map((entry) => {
    const overlay = meta.overlays[entry.key];
    return {
      ...entry,
      dossierIds: overlay?.dossierIds ?? [],
      tags: overlay?.tags ?? [],
      review: overlay?.review ?? createDefaultReviewState(entry.passage.createdAt),
      favorite: overlay?.favorite ?? false,
    };
  });
}

export type CommonplaceBackupErrorReason =
  | "too_large"
  | "invalid_json"
  | "unsupported_version"
  | "quota_exceeded"
  | "storage_error";

export type CommonplaceBackupPreview =
  | {
      readonly ok: true;
      readonly exportedAt: string;
      readonly totalEntriesInFile: number;
      readonly newPassages: number;
      readonly updatedPassages: number;
      readonly skippedPassages: number;
      readonly newDossiers: number;
      readonly updatedDossiers: number;
    }
  | { readonly ok: false; readonly reason: "too_large" | "invalid_json" | "unsupported_version" };

export type CommonplaceRestoreResult =
  | {
      readonly ok: true;
      readonly importedPassages: number;
      readonly updatedPassages: number;
      readonly skippedPassages: number;
      readonly importedDossiers: number;
      readonly meta: CommonplaceMetaStore;
    }
  | { readonly ok: false; readonly reason: CommonplaceBackupErrorReason };

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; code?: unknown };
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014
  );
}

interface PreparedRestorePlan {
  readonly exportedAt: string;
  readonly totalEntriesInFile: number;
  readonly newPassages: number;
  readonly updatedPassages: number;
  readonly skippedPassages: number;
  readonly newDossiers: number;
  readonly updatedDossiers: number;
  readonly nextMeta: CommonplaceMetaStore;
  readonly bySlug: Map<string, Passage[]>;
}

function prepareRestorePlan(
  rawJson: string,
  storage: StorageLike | null,
  currentMeta: CommonplaceMetaStore,
): { ok: true; plan: PreparedRestorePlan } | { ok: false; reason: "too_large" | "invalid_json" | "unsupported_version" } {
  if (new TextEncoder().encode(rawJson).byteLength > MAX_BACKUP_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid_json" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== COMMONPLACE_BACKUP_VERSION || !Array.isArray(obj.entries)) {
    return { ok: false, reason: "unsupported_version" };
  }

  let nextMeta: CommonplaceMetaStore = {
    version: 1,
    dossiers: [...currentMeta.dossiers],
    overlays: { ...currentMeta.overlays },
  };

  let newDossiers = 0;
  let updatedDossiers = 0;
  if (Array.isArray(obj.dossiers)) {
    const byId = new Map(nextMeta.dossiers.map((d) => [d.id, d] as const));
    const mergedDossiers = [...nextMeta.dossiers];
    for (const rawDos of obj.dossiers) {
      const dossier = parseDossier(rawDos);
      if (!dossier) continue;
      const existing = byId.get(dossier.id);
      if (!existing) {
        if (mergedDossiers.length >= MAX_DOSSIERS) continue;
        mergedDossiers.push(dossier);
        byId.set(dossier.id, dossier);
        newDossiers += 1;
      } else if (dossier.updatedAt > existing.updatedAt) {
        const idx = mergedDossiers.findIndex((d) => d.id === dossier.id);
        if (idx !== -1) mergedDossiers[idx] = dossier;
        byId.set(dossier.id, dossier);
        updatedDossiers += 1;
      }
    }
    nextMeta = { ...nextMeta, dossiers: mergedDossiers };
  }

  const bySlug = new Map<string, Passage[]>();
  let newPassages = 0;
  let updatedPassages = 0;
  let skippedPassages = 0;

  for (const item of obj.entries) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.slug !== "string" || !rec.slug.trim()) continue;
    const slug = rec.slug.trim();
    const validPassages = parsePassages(JSON.stringify([rec.passage]));
    if (validPassages.length === 0) continue;
    const passage = validPassages[0]!;

    let bucket = bySlug.get(slug);
    if (!bucket) {
      let rawExisting: string | null = null;
      if (storage) {
        try {
          rawExisting = storage.getItem(`${PASSAGE_STORAGE_PREFIX}${slug}`);
        } catch {
          rawExisting = null;
        }
      }
      bucket = [...parsePassages(rawExisting)];
      bySlug.set(slug, bucket);
    }

    const existingIdx = bucket.findIndex((p) => p.id === passage.id);
    let passageChanged = false;
    if (existingIdx === -1) {
      bucket.push(passage);
      newPassages += 1;
      passageChanged = true;
    } else if (passage.updatedAt > bucket[existingIdx]!.updatedAt) {
      bucket[existingIdx] = passage;
      updatedPassages += 1;
      passageChanged = true;
    } else {
      skippedPassages += 1;
    }

    if (rec.overlay && typeof rec.overlay === "object") {
      const ov = rec.overlay as Record<string, unknown>;
      const key = commonplaceEntryKey(slug, passage.id);
      const incomingDossiers = Array.isArray(ov.dossierIds)
        ? ov.dossierIds.filter((id): id is string => typeof id === "string")
        : [];
      const incomingTags = Array.isArray(ov.tags) ? normalizeTagList(ov.tags) : [];
      const incomingReview = parseReviewState(ov.review, passage.createdAt);
      const incomingFavorite = ov.favorite === true;

      nextMeta = updateEntryOverlay(nextMeta, key, passage.createdAt, (existingOverlay) => {
        if (passageChanged) {
          return {
            dossierIds: incomingDossiers,
            tags: incomingTags,
            review: incomingReview,
            favorite: incomingFavorite,
          };
        }
        // Local passage is newer or equal: merge metadata non-destructively.
        return {
          dossierIds: [...existingOverlay.dossierIds, ...incomingDossiers],
          tags: [...existingOverlay.tags, ...incomingTags],
          review:
            incomingReview.lastReviewedAt > existingOverlay.review.lastReviewedAt
              ? incomingReview
              : existingOverlay.review,
          favorite: existingOverlay.favorite || incomingFavorite,
        };
      });
    }
  }

  return {
    ok: true,
    plan: {
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : "",
      totalEntriesInFile: obj.entries.length,
      newPassages,
      updatedPassages,
      skippedPassages,
      newDossiers,
      updatedDossiers,
      nextMeta,
      bySlug,
    },
  };
}

/**
 * Validates a commonplace JSON backup without mutating storage, returning exact
 * import/update/skip counts for user confirmation.
 */
export function inspectCommonplaceBackup(
  rawJson: string,
  storage: StorageLike | null,
  currentMeta: CommonplaceMetaStore,
): CommonplaceBackupPreview {
  const prepared = prepareRestorePlan(rawJson, storage, currentMeta);
  if (!prepared.ok) return prepared;
  const { plan } = prepared;
  return {
    ok: true,
    exportedAt: plan.exportedAt,
    totalEntriesInFile: plan.totalEntriesInFile,
    newPassages: plan.newPassages,
    updatedPassages: plan.updatedPassages,
    skippedPassages: plan.skippedPassages,
    newDossiers: plan.newDossiers,
    updatedDossiers: plan.updatedDossiers,
  };
}

/**
 * Validates and transactionally merges a commonplace JSON backup into browser storage.
 * Snapshots every touched storage key before writing; if any write fails (e.g.
 * `QuotaExceededError`), all previously written keys are rolled back cleanly.
 */
export function restoreCommonplaceBackup(
  rawJson: string,
  storage: StorageLike | null,
  currentMeta: CommonplaceMetaStore,
): CommonplaceRestoreResult {
  const prepared = prepareRestorePlan(rawJson, storage, currentMeta);
  if (!prepared.ok) return prepared;
  if (!storage) {
    return { ok: false, reason: "storage_error" };
  }

  const { plan } = prepared;
  const snapshots: Array<{ key: string; prev: string | null }> = [];
  const writtenKeys: Array<{ key: string; prev: string | null }> = [];

  try {
    // Snapshot every key we plan to touch before any mutation.
    for (const slug of plan.bySlug.keys()) {
      const storageKey = `${PASSAGE_STORAGE_PREFIX}${slug}`;
      snapshots.push({ key: storageKey, prev: storage.getItem(storageKey) });
    }
    snapshots.push({
      key: COMMONPLACE_META_STORAGE_KEY,
      prev: storage.getItem(COMMONPLACE_META_STORAGE_KEY),
    });

    // Execute writes while tracking every completed write for rollback.
    let snapIdx = 0;
    for (const [slug, passages] of plan.bySlug.entries()) {
      const snap = snapshots[snapIdx]!;
      snapIdx += 1;
      storage.setItem(snap.key, JSON.stringify(passages.slice(0, 50)));
      writtenKeys.push(snap);
    }

    const metaSnap = snapshots[snapshots.length - 1]!;
    storage.setItem(metaSnap.key, JSON.stringify(plan.nextMeta));
    writtenKeys.push(metaSnap);
  } catch (err) {
    // Roll back every key that was written in reverse order.
    for (let i = writtenKeys.length - 1; i >= 0; i -= 1) {
      const entry = writtenKeys[i]!;
      try {
        if (entry.prev === null) {
          if (typeof storage.removeItem === "function") {
            storage.removeItem(entry.key);
          } else {
            storage.setItem(
              entry.key,
              entry.key === COMMONPLACE_META_STORAGE_KEY
                ? JSON.stringify(currentMeta)
                : "[]",
            );
          }
        } else {
          storage.setItem(entry.key, entry.prev);
        }
      } catch {
        /* Best-effort rollback if storage is completely locked */
      }
    }
    return {
      ok: false,
      reason: isQuotaExceededError(err) ? "quota_exceeded" : "storage_error",
    };
  }

  return {
    ok: true,
    importedPassages: plan.newPassages + plan.updatedPassages,
    updatedPassages: plan.updatedPassages,
    skippedPassages: plan.skippedPassages,
    importedDossiers: plan.newDossiers,
    meta: plan.nextMeta,
  };
}
