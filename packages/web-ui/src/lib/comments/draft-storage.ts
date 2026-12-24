/**
 * Lightweight local draft storage for article comment replies so readers
 * never lose a thoughtful response on accidental navigation.
 */

import type { StorageLike } from "../messaging/draft-store.ts";

const COMMENT_DRAFT_PREFIX = "nw.comment.reply.v1:";
const COMMENT_DRAFT_TTL_MS = 3 * 24 * 60 * 60_000;

function replyDraftKey(articleSlug: string, parentCommentId: string): string {
  return `${COMMENT_DRAFT_PREFIX}${encodeURIComponent(articleSlug)}:${encodeURIComponent(parentCommentId)}`;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function readCommentReplyDraft(
  articleSlug: string,
  parentCommentId: string,
  options: { storage?: StorageLike | null; now?: () => number } = {},
): string {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage || !articleSlug || !parentCommentId) return "";
  const now = options.now ?? (() => Date.now());
  const key = replyDraftKey(articleSlug, parentCommentId);
  try {
    const raw = storage.getItem(key);
    if (!raw) return "";
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return "";
    const record = parsed as Record<string, unknown>;
    if (typeof record.text !== "string" || typeof record.updatedAt !== "number") return "";
    if (now() - record.updatedAt > COMMENT_DRAFT_TTL_MS) {
      storage.removeItem(key);
      return "";
    }
    return record.text;
  } catch {
    return "";
  }
}

export function writeCommentReplyDraft(
  articleSlug: string,
  parentCommentId: string,
  text: string,
  options: { storage?: StorageLike | null; now?: () => number } = {},
): boolean {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage || !articleSlug || !parentCommentId) return false;
  const now = options.now ?? (() => Date.now());
  const key = replyDraftKey(articleSlug, parentCommentId);
  try {
    if (text.trim().length === 0) {
      storage.removeItem(key);
      return true;
    }
    storage.setItem(key, JSON.stringify({ text, updatedAt: now() }));
    return true;
  } catch {
    return false;
  }
}

export function clearCommentReplyDraft(
  articleSlug: string,
  parentCommentId: string,
  options: { storage?: StorageLike | null } = {},
): void {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage || !articleSlug || !parentCommentId) return;
  try {
    storage.removeItem(replyDraftKey(articleSlug, parentCommentId));
  } catch {
    // Ignore cleanup errors.
  }
}
