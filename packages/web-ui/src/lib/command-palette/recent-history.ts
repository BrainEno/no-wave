/**
 * Bounded, privacy-safe recent command history store backed by localStorage.
 * Stores only command IDs and timestamps (never user prose or private URLs).
 */

export interface RecentCommandEntry {
  readonly id: string;
  readonly usedAt: number;
  readonly count: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const RECENT_COMMANDS_STORAGE_KEY = "no-wave:command-palette:recent:v1";
const MAX_RECENT_ENTRIES = 8;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRecentCommands(
  storage?: StorageLike | null,
): readonly RecentCommandEntry[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(RECENT_COMMANDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const clean: RecentCommandEntry[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      const usedAt =
        typeof rec.usedAt === "number" && Number.isFinite(rec.usedAt)
          ? rec.usedAt
          : 0;
      const count =
        typeof rec.count === "number" &&
        Number.isInteger(rec.count) &&
        rec.count > 0
          ? rec.count
          : 1;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      clean.push({ id, usedAt, count });
      if (clean.length >= MAX_RECENT_ENTRIES) break;
    }
    clean.sort((a, b) => b.usedAt - a.usedAt);
    return clean;
  } catch {
    return [];
  }
}

export function recordRecentCommand(
  id: string,
  now = Date.now(),
  storage?: StorageLike | null,
): readonly RecentCommandEntry[] {
  const trimmed = id.trim();
  if (!trimmed) return readRecentCommands(storage);

  const existing = readRecentCommands(storage);
  const prev = existing.find((entry) => entry.id === trimmed);
  const nextEntry: RecentCommandEntry = {
    id: trimmed,
    usedAt: now,
    count: prev ? prev.count + 1 : 1,
  };
  const next = [
    nextEntry,
    ...existing.filter((entry) => entry.id !== trimmed),
  ].slice(0, MAX_RECENT_ENTRIES);

  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(RECENT_COMMANDS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Non-fatal: storage quota or private-mode restriction never breaks navigation.
    }
  }
  return next;
}

export function clearRecentCommands(storage?: StorageLike | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(RECENT_COMMANDS_STORAGE_KEY);
  } catch {
    // Non-fatal
  }
}
