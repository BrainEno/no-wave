import { deriveRelationshipStatus, type RelationshipStatus } from "./relationship-state.ts";

export type CachedAuthorRelationship = Readonly<{
  userId: string;
  isFollowing: boolean;
  followsViewer: boolean;
  followerCount: number;
  status: RelationshipStatus;
  updatedAtMs: number;
}>;

export type AuthorRelationshipCache = Readonly<{
  get: (userId: string) => CachedAuthorRelationship | null;
  set: (entry: Omit<CachedAuthorRelationship, "status" | "updatedAtMs">, nowMs?: number) => CachedAuthorRelationship;
  applyOptimisticFollow: (userId: string, nextFollowing: boolean, nowMs?: number) => {
    previous: CachedAuthorRelationship | null;
    next: CachedAuthorRelationship | null;
  };
  rollback: (userId: string, previous: CachedAuthorRelationship | null) => void;
  subscribe: (listener: (userId: string, value: CachedAuthorRelationship | null) => void) => () => void;
  clear: () => void;
}>;

export function createAuthorRelationshipCache(): AuthorRelationshipCache {
  const store = new Map<string, CachedAuthorRelationship>();
  const listeners = new Set<(userId: string, value: CachedAuthorRelationship | null) => void>();

  function emit(userId: string, value: CachedAuthorRelationship | null) {
    for (const listener of listeners) listener(userId, value);
  }

  return Object.freeze({
    get(userId) {
      return store.get(userId) ?? null;
    },
    set(entry, nowMs = Date.now()) {
      const record: CachedAuthorRelationship = Object.freeze({
        ...entry,
        followerCount: Math.max(0, entry.followerCount),
        status: deriveRelationshipStatus({
          isFollowing: entry.isFollowing,
          followsViewer: entry.followsViewer,
        }),
        updatedAtMs: nowMs,
      });
      store.set(entry.userId, record);
      emit(entry.userId, record);
      return record;
    },
    applyOptimisticFollow(userId, nextFollowing, nowMs = Date.now()) {
      const previous = store.get(userId) ?? null;
      if (!previous) return { previous: null, next: null };
      if (previous.isFollowing === nextFollowing) return { previous, next: previous };
      const delta = nextFollowing ? 1 : -1;
      const next: CachedAuthorRelationship = Object.freeze({
        ...previous,
        isFollowing: nextFollowing,
        followerCount: Math.max(0, previous.followerCount + delta),
        status: deriveRelationshipStatus({
          isFollowing: nextFollowing,
          followsViewer: previous.followsViewer,
        }),
        updatedAtMs: nowMs,
      });
      store.set(userId, next);
      emit(userId, next);
      return { previous, next };
    },
    rollback(userId, previous) {
      if (previous) {
        store.set(userId, previous);
        emit(userId, previous);
      } else {
        store.delete(userId);
        emit(userId, null);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clear() {
      const keys = Array.from(store.keys());
      store.clear();
      for (const key of keys) emit(key, null);
    },
  });
}
