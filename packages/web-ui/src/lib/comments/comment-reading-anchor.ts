import type { CommentNode } from "./thread-model.ts";

/**
 * Tracks the reader's last-seen comment timestamp per article slug so returning
 * readers can spot newly arrived replies immediately.
 */

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const ANCHOR_PREFIX = "no-wave:comments:last-seen:v1:";

export function commentAnchorKey(slug: string): string {
  return `${ANCHOR_PREFIX}${slug}`;
}

export function readLastSeenCommentTimestamp(
  slug: string,
  storage?: StorageLike | null,
): number | null {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return null;
  try {
    const raw = store.getItem(commentAnchorKey(slug));
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function writeLastSeenCommentTimestamp(
  slug: string,
  timestampMs: number,
  storage?: StorageLike | null,
): void {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store || !Number.isFinite(timestampMs)) return;
  try {
    store.setItem(commentAnchorKey(slug), String(Math.floor(timestampMs)));
  } catch {
    // Ignore quota errors cleanly.
  }
}

export function findNewCommentIdsSince<T extends CommentNode>(
  comments: readonly T[],
  lastSeenMs: number | null,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (lastSeenMs === null) return ids;
  const cutoff = lastSeenMs;

  function visit(nodes: readonly CommentNode[]) {
    for (const node of nodes) {
      const createdMs = Date.parse(node.createdAt);
      if (Number.isFinite(createdMs) && createdMs > cutoff) {
        ids.add(node.id);
      }
      if (node.replies && node.replies.length > 0) {
        visit(node.replies);
      }
    }
  }

  visit(comments);
  return ids;
}
