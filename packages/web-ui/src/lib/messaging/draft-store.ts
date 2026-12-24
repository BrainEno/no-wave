/**
 * Per-account, per-conversation volatile in-memory message draft cache with
 * TTL expiry and cross-account isolation. Private message drafts must never be
 * persisted to browser localStorage or sessionStorage (ADR 0070 privacy rule).
 */

export type StoredChatDraft = Readonly<{
  body: string;
  replyToMessageId: string | null;
  updatedAt: number;
}>;

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const DRAFT_PREFIX = "nw.chat.draft.v1:";
const DRAFT_TTL_MS = 7 * 24 * 60 * 60_000;

const volatileDraftMap = new Map<string, string>();
const volatileStorage: StorageLike = {
  get length() {
    return volatileDraftMap.size;
  },
  key(index: number) {
    return [...volatileDraftMap.keys()][index] ?? null;
  },
  getItem(k: string) {
    return volatileDraftMap.get(k) ?? null;
  },
  setItem(k: string, v: string) {
    volatileDraftMap.set(k, v);
  },
  removeItem(k: string) {
    volatileDraftMap.delete(k);
  },
};

function draftKey(actorId: string, conversationId: string): string {
  return `${DRAFT_PREFIX}${encodeURIComponent(actorId)}:${encodeURIComponent(conversationId)}`;
}

function defaultStorage(): StorageLike {
  return volatileStorage;
}

export function readChatDraft(
  actorId: string | null,
  conversationId: string,
  options: { storage?: StorageLike | null; now?: () => number } = {},
): StoredChatDraft | null {
  if (!actorId || !conversationId) return null;
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return null;
  const now = options.now ?? (() => Date.now());
  const key = draftKey(actorId, conversationId);
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.body !== "string" || typeof record.updatedAt !== "number") return null;
    if (now() - record.updatedAt > DRAFT_TTL_MS) {
      storage.removeItem(key);
      return null;
    }
    const replyToMessageId =
      typeof record.replyToMessageId === "string" && record.replyToMessageId.length > 0
        ? record.replyToMessageId
        : null;
    if (record.body.trim().length === 0 && replyToMessageId === null) {
      storage.removeItem(key);
      return null;
    }
    return Object.freeze({
      body: record.body,
      replyToMessageId,
      updatedAt: record.updatedAt,
    });
  } catch {
    return null;
  }
}

export function writeChatDraft(
  actorId: string | null,
  conversationId: string,
  draft: { body: string; replyToMessageId?: string | null },
  options: { storage?: StorageLike | null; now?: () => number } = {},
): boolean {
  if (!actorId || !conversationId) return false;
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return false;
  const now = options.now ?? (() => Date.now());
  const key = draftKey(actorId, conversationId);
  const replyTo = draft.replyToMessageId ?? null;
  if (draft.body.trim().length === 0 && replyTo === null) {
    try {
      storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }
  try {
    const payload: StoredChatDraft = {
      body: draft.body,
      replyToMessageId: replyTo,
      updatedAt: now(),
    };
    storage.setItem(key, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearChatDraft(
  actorId: string | null,
  conversationId: string,
  options: { storage?: StorageLike | null } = {},
): void {
  if (!actorId || !conversationId) return;
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return;
  try {
    storage.removeItem(draftKey(actorId, conversationId));
  } catch {
    // Ignore storage failures during cleanup.
  }
}

export function purgeChatDraftsForOtherActors(
  activeActorId: string | null,
  options: { storage?: StorageLike | null } = {},
): number {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return 0;
  const keepPrefix = activeActorId ? `${DRAFT_PREFIX}${encodeURIComponent(activeActorId)}:` : null;
  const keysToDelete: string[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
      if (!keepPrefix || !k.startsWith(keepPrefix)) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      storage.removeItem(k);
    }
  } catch {
    return keysToDelete.length;
  }
  return keysToDelete.length;
}
