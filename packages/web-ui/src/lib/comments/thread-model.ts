/**
 * Recursive comment tree model for literary article discussions:
 * total counting, sorting, filtering, thread collapse, author-badge detection,
 * and immutable optimistic tree operations (reply, edit, delete).
 */

export type CommentNodeLike = {
  id: string;
  authorId?: string;
  content: string;
  createdAt: string;
  editedAt?: string | null;
  author?: { displayName?: string; username?: string } | null;
  replies?: CommentNodeLike[];
};

export type CommentNode = CommentNodeLike;

export type CommentSortOrder = "newest" | "oldest" | "most-replies";
export type CommentFilterMode = "all" | "author" | "mine";

export function countAllComments<T extends CommentNodeLike>(comments: readonly T[]): number {
  let total = 0;
  for (const comment of comments) {
    total += 1;
    if (Array.isArray(comment.replies) && comment.replies.length > 0) {
      total += countAllComments(comment.replies);
    }
  }
  return total;
}

export function countDescendants<T extends CommentNodeLike>(comment: T): number {
  if (!Array.isArray(comment.replies) || comment.replies.length === 0) return 0;
  return countAllComments(comment.replies);
}

export function containsMatchingComment<T extends CommentNodeLike>(
  comment: T,
  predicate: (node: CommentNodeLike) => boolean,
): boolean {
  if (predicate(comment)) return true;
  if (!Array.isArray(comment.replies)) return false;
  return comment.replies.some((child) => containsMatchingComment(child, predicate));
}

export function filterAndSortComments<T extends CommentNodeLike>(input: {
  comments: readonly T[];
  sort: CommentSortOrder;
  filter: CommentFilterMode;
  articleAuthorId?: string | null;
  viewerId?: string | null;
}): T[] {
  const { comments, sort, filter, articleAuthorId = null, viewerId = null } = input;
  const filtered = comments.filter((comment) => {
    if (filter === "author") {
      if (!articleAuthorId) return false;
      return containsMatchingComment(comment, (node) => node.authorId === articleAuthorId);
    }
    if (filter === "mine") {
      if (!viewerId) return false;
      return containsMatchingComment(comment, (node) => node.authorId === viewerId);
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (sort === "most-replies") {
      const diff = countDescendants(b) - countDescendants(a);
      if (diff !== 0) return diff;
    }
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return sort === "oldest" ? ta - tb : tb - ta;
    }
    return sort === "oldest" ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id);
  });
  return sorted;
}

export function insertReplyInTree<T extends CommentNodeLike>(
  comments: readonly T[],
  parentId: string,
  reply: T,
): T[] {
  return comments.map((comment) => {
    if (comment.id === parentId) {
      const existingReplies = Array.isArray(comment.replies) ? comment.replies : [];
      return {
        ...comment,
        replies: [...existingReplies, reply],
      };
    }
    if (Array.isArray(comment.replies) && comment.replies.length > 0) {
      const nextReplies = insertReplyInTree(comment.replies as T[], parentId, reply);
      if (nextReplies !== comment.replies) {
        return { ...comment, replies: nextReplies };
      }
    }
    return comment;
  });
}

export function removeCommentFromTree<T extends CommentNodeLike>(
  comments: readonly T[],
  targetId: string,
): T[] {
  const out: T[] = [];
  for (const comment of comments) {
    if (comment.id === targetId) continue;
    if (Array.isArray(comment.replies) && comment.replies.length > 0) {
      out.push({
        ...comment,
        replies: removeCommentFromTree(comment.replies as T[], targetId),
      });
    } else {
      out.push(comment);
    }
  }
  return out;
}

export function findAncestorIds<T extends CommentNodeLike>(
  comments: readonly T[],
  targetId: string,
): string[] {
  for (const comment of comments) {
    if (comment.id === targetId) return [];
    if (Array.isArray(comment.replies) && comment.replies.length > 0) {
      const childPath = findAncestorIds(comment.replies as T[], targetId);
      if (
        childPath.length > 0 ||
        comment.replies.some((reply) => reply.id === targetId)
      ) {
        return [comment.id, ...childPath];
      }
    }
  }
  return [];
}
