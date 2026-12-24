import type { InboxParticipantProfile } from "./inbox-model.ts";

export type DirectoryEntry = Readonly<{
  profile: InboxParticipantProfile;
  fetchedAtMs: number;
  isMutual: boolean;
}>;

export type ParticipantDirectory = Readonly<{
  upsert: (profiles: readonly InboxParticipantProfile[], mutualIds?: ReadonlySet<string>, nowMs?: number) => void;
  get: (userId: string, nowMs?: number) => DirectoryEntry | null;
  resolveDisplayName: (userId: string, fallback?: string) => string;
  isMutual: (userId: string) => boolean;
  findMissingIds: (userIds: readonly string[], nowMs?: number) => readonly string[];
  toProfileMap: () => ReadonlyMap<string, InboxParticipantProfile>;
  toMutualSet: () => ReadonlySet<string>;
  size: () => number;
  clear: () => void;
}>;

const DEFAULT_TTL_MS = 5 * 60_000;

export function createParticipantDirectory(options?: { ttlMs?: number }): ParticipantDirectory {
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  const entries = new Map<string, DirectoryEntry>();

  function isFresh(entry: DirectoryEntry, nowMs: number): boolean {
    return nowMs - entry.fetchedAtMs <= ttlMs;
  }

  return Object.freeze({
    upsert(profiles, mutualIds, nowMs = Date.now()) {
      for (const profile of profiles) {
        const previous = entries.get(profile.userId);
        entries.set(profile.userId, Object.freeze({
          profile: Object.freeze({ ...profile }),
          fetchedAtMs: nowMs,
          isMutual: mutualIds ? mutualIds.has(profile.userId) : (previous?.isMutual ?? false),
        }));
      }
      if (mutualIds) {
        for (const [userId, entry] of entries.entries()) {
          const nextMutual = mutualIds.has(userId);
          if (entry.isMutual !== nextMutual) {
            entries.set(userId, Object.freeze({ ...entry, isMutual: nextMutual }));
          }
        }
      }
    },
    get(userId, nowMs = Date.now()) {
      const entry = entries.get(userId);
      if (!entry || !isFresh(entry, nowMs)) return null;
      return entry;
    },
    resolveDisplayName(userId, fallback) {
      const entry = entries.get(userId);
      const name = entry?.profile.displayName?.trim();
      if (name) return name;
      return fallback ?? userId;
    },
    isMutual(userId) {
      return entries.get(userId)?.isMutual ?? false;
    },
    findMissingIds(userIds, nowMs = Date.now()) {
      const missing: string[] = [];
      const seen = new Set<string>();
      for (const id of userIds) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const entry = entries.get(id);
        if (!entry || !isFresh(entry, nowMs)) {
          missing.push(id);
        }
      }
      return Object.freeze(missing);
    },
    toProfileMap() {
      const map = new Map<string, InboxParticipantProfile>();
      for (const [id, entry] of entries.entries()) {
        map.set(id, entry.profile);
      }
      return map;
    },
    toMutualSet() {
      const set = new Set<string>();
      for (const [id, entry] of entries.entries()) {
        if (entry.isMutual) set.add(id);
      }
      return set;
    },
    size() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
  });
}
