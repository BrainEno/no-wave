/**
 * Domain utilities for threaded article comments: tree assembly from flat rows,
 * bounded depth enforcement, author-reply attribution, and discussion metrics.
 */

export const MAX_COMMENT_THREAD_DEPTH = 6;

export type FlatCommentRecord = Readonly<{
  id: string;
  parentCommentId: string | null;
  authorId: string;
  content: string;
  createdAt: string;
  editedAt?: string | null;
  held?: boolean;
}>;

export type NestedCommentNode = Readonly<{
  id: string;
  parentCommentId: string | null;
  authorId: string;
  content: string;
  createdAt: string;
  editedAt: string | null;
  held: boolean;
  depth: number;
  isArticleAuthor: boolean;
  replies: readonly NestedCommentNode[];
}>;

export type CommentThreadMetrics = Readonly<{
  totalCount: number;
  rootCount: number;
  replyCount: number;
  maxDepth: number;
  uniqueAuthors: number;
  authorReplied: boolean;
  heldCount: number;
}>;

export function assembleCommentTree(
  rows: readonly FlatCommentRecord[],
  options?: { articleAuthorId?: string | null; maxDepth?: number },
): readonly NestedCommentNode[] {
  const articleAuthorId = options?.articleAuthorId ?? null;
  const maxDepth = Math.max(1, options?.maxDepth ?? MAX_COMMENT_THREAD_DEPTH);
  const byId = new Map<string, FlatCommentRecord>();
  const childrenMap = new Map<string | null, FlatCommentRecord[]>();

  for (const row of rows) {
    byId.set(row.id, row);
  }

  for (const row of rows) {
    const parentKey = row.parentCommentId && byId.has(row.parentCommentId) && row.parentCommentId !== row.id
      ? row.parentCommentId
      : null;
    const bucket = childrenMap.get(parentKey);
    if (bucket) bucket.push(row);
    else childrenMap.set(parentKey, [row]);
  }

  const visited = new Set<string>();

  function buildNode(row: FlatCommentRecord, depth: number): NestedCommentNode {
    visited.add(row.id);
    const rawChildren = depth < maxDepth ? (childrenMap.get(row.id) ?? []) : [];
    const replies: NestedCommentNode[] = [];
    for (const child of rawChildren) {
      if (visited.has(child.id)) continue;
      replies.push(buildNode(child, depth + 1));
    }
    return Object.freeze({
      id: row.id,
      parentCommentId: row.parentCommentId,
      authorId: row.authorId,
      content: row.held ? "" : row.content,
      createdAt: row.createdAt,
      editedAt: row.editedAt ?? null,
      held: Boolean(row.held),
      depth,
      isArticleAuthor: Boolean(articleAuthorId && row.authorId === articleAuthorId),
      replies: Object.freeze(replies),
    });
  }

  const roots = childrenMap.get(null) ?? [];
  return Object.freeze(roots.map((root) => buildNode(root, 1)));
}

export function computeCommentThreadMetrics(
  tree: readonly NestedCommentNode[],
): CommentThreadMetrics {
  const authors = new Set<string>();
  let totalCount = 0;
  let maxDepth = 0;
  let authorReplied = false;
  let heldCount = 0;

  function walk(nodes: readonly NestedCommentNode[]) {
    for (const node of nodes) {
      totalCount += 1;
      if (node.depth > maxDepth) maxDepth = node.depth;
      if (node.authorId) authors.add(node.authorId);
      if (node.isArticleAuthor) authorReplied = true;
      if (node.held) heldCount += 1;
      if (node.replies.length > 0) walk(node.replies);
    }
  }

  walk(tree);
  return Object.freeze({
    totalCount,
    rootCount: tree.length,
    replyCount: Math.max(0, totalCount - tree.length),
    maxDepth,
    uniqueAuthors: authors.size,
    authorReplied,
    heldCount,
  });
}

export function findCommentPath(
  tree: readonly NestedCommentNode[],
  targetId: string,
): readonly string[] {
  const path: string[] = [];

  function dfs(nodes: readonly NestedCommentNode[]): boolean {
    for (const node of nodes) {
      path.push(node.id);
      if (node.id === targetId) return true;
      if (dfs(node.replies)) return true;
      path.pop();
    }
    return false;
  }

  return dfs(tree) ? Object.freeze(path) : Object.freeze([]);
}
