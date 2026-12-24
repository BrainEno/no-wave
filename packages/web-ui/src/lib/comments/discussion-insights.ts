import type { CommentNode } from "./thread-model.ts";

export type DiscussionSummary = Readonly<{
  totalComments: number;
  topLevelCount: number;
  replyCount: number;
  maxDepth: number;
  uniqueParticipants: number;
  authorReplied: boolean;
  firstAuthorCommentId: string | null;
  mostDiscussedRootId: string | null;
}>;

export function analyzeDiscussion<T extends CommentNode>(
  comments: readonly T[],
  articleAuthorId?: string | null,
): DiscussionSummary {
  const participants = new Set<string>();
  let totalComments = 0;
  let maxDepth = 0;
  let firstAuthorCommentId: string | null = null;
  let mostDiscussedRootId: string | null = null;
  let mostReplies = 0;

  function countSubtree(node: T, depth: number): number {
    totalComments += 1;
    if (depth > maxDepth) maxDepth = depth;
    if (node.authorId) participants.add(node.authorId);
    if (articleAuthorId && node.authorId === articleAuthorId && firstAuthorCommentId === null) {
      firstAuthorCommentId = node.id;
    }
    let subtreeReplies = 0;
    if (node.replies && node.replies.length > 0) {
      for (const child of node.replies) {
        subtreeReplies += 1 + countSubtree(child as T, depth + 1);
      }
    }
    return subtreeReplies;
  }

  for (const root of comments) {
    const descendants = countSubtree(root, 1);
    if (descendants > mostReplies) {
      mostReplies = descendants;
      mostDiscussedRootId = root.id;
    }
  }

  return Object.freeze({
    totalComments,
    topLevelCount: comments.length,
    replyCount: Math.max(0, totalComments - comments.length),
    maxDepth,
    uniqueParticipants: participants.size,
    authorReplied: firstAuthorCommentId !== null,
    firstAuthorCommentId,
    mostDiscussedRootId,
  });
}

export function flattenVisibleCommentIds<T extends CommentNode>(
  comments: readonly T[],
  collapsedIds: ReadonlySet<string>,
): readonly string[] {
  const ids: string[] = [];
  function visit(nodes: readonly T[]) {
    for (const node of nodes) {
      ids.push(node.id);
      if (!collapsedIds.has(node.id) && node.replies && node.replies.length > 0) {
        visit(node.replies as readonly T[]);
      }
    }
  }
  visit(comments);
  return Object.freeze(ids);
}
