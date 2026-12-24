/**
 * Comment permalink hash parsing and builder (`#comment-<id>`).
 */

const COMMENT_HASH_PREFIX = "#comment-";
const COMMENT_ELEMENT_PREFIX = "comment-";

export function commentElementId(commentId: string): string {
  return `${COMMENT_ELEMENT_PREFIX}${commentId}`;
}

export function parseCommentIdFromHash(hash: string): string | null {
  if (!hash.startsWith(COMMENT_HASH_PREFIX)) return null;
  const raw = hash.slice(COMMENT_HASH_PREFIX.length).trim();
  if (!raw || raw.length > 128 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  return raw;
}

export function parseCommentPermalinkHash(hash: string): string | null {
  const normalized = hash.startsWith("#") ? hash : `#${hash}`;
  return parseCommentIdFromHash(normalized);
}

export function buildCommentPermalink(currentHref: string, commentId: string): string {
  try {
    const url = new URL(currentHref);
    url.hash = `comment-${encodeURIComponent(commentId)}`;
    return url.toString();
  } catch {
    return `#comment-${encodeURIComponent(commentId)}`;
  }
}

export async function copyCommentPermalink(url: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
    // Fall through to failure return when clipboard API is blocked.
  }
  return false;
}
