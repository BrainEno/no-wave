/**
 * Paragraph-level diff and conflict classifier for durable writing recovery (#418).
 *
 * Compares a local browser recovery snapshot against a read-only server article
 * snapshot (without mutating server state or auto-merging into the editor) so
 * authors can see exact field & paragraph deltas before choosing what to restore.
 */

export type ComparableDraftFields = Readonly<{
  title: string;
  excerpt: string;
  markdown: string;
  tags: readonly string[];
  locale: string;
  revision: number | null;
}>;

export type FieldDelta = Readonly<{
  field: "title" | "excerpt" | "locale" | "tags";
  changed: boolean;
  localValue: string;
  serverValue: string;
}>;

export type ParagraphDiffKind = "unchanged" | "added" | "removed" | "modified";

export type ParagraphDiffHunk = Readonly<{
  index: number;
  kind: ParagraphDiffKind;
  localText: string | null;
  serverText: string | null;
}>;

export type RecoveryConflictRelation =
  | "equivalent"
  | "local_ahead"
  | "server_ahead"
  | "diverged"
  | "unlinked_local_draft";

export type RecoveryDiffReport = Readonly<{
  relation: RecoveryConflictRelation;
  hasAnyDifference: boolean;
  fieldDeltas: readonly FieldDelta[];
  changedFieldCount: number;
  paragraphHunks: readonly ParagraphDiffHunk[];
  truncatedHunks: boolean;
  stats: Readonly<{
    unchangedParagraphs: number;
    addedParagraphs: number;
    removedParagraphs: number;
    modifiedParagraphs: number;
    localCharCount: number;
    serverCharCount: number;
    charDelta: number;
  }>;
}>;

export const DEFAULT_MAX_DIFF_HUNKS = 40;

export function splitNormalizedParagraphs(markdown: string): string[] {
  const normalized = markdown.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  return normalized
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

export function normalizeTagList(tags: readonly string[]): string[] {
  const cleaned = tags
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  return Array.from(new Set(cleaned)).sort((a, b) => a.localeCompare(b));
}

export function computeFieldDeltas(
  local: ComparableDraftFields,
  server: ComparableDraftFields,
): readonly FieldDelta[] {
  const localTags = normalizeTagList(local.tags).join(", ");
  const serverTags = normalizeTagList(server.tags).join(", ");

  const deltas: FieldDelta[] = [
    {
      field: "title",
      changed: local.title.trim() !== server.title.trim(),
      localValue: local.title.trim(),
      serverValue: server.title.trim(),
    },
    {
      field: "excerpt",
      changed: local.excerpt.trim() !== server.excerpt.trim(),
      localValue: local.excerpt.trim(),
      serverValue: server.excerpt.trim(),
    },
    {
      field: "locale",
      changed: local.locale.trim() !== server.locale.trim(),
      localValue: local.locale.trim(),
      serverValue: server.locale.trim(),
    },
    {
      field: "tags",
      changed: localTags !== serverTags,
      localValue: localTags,
      serverValue: serverTags,
    },
  ];

  return Object.freeze(deltas);
}

/**
 * Computes a bounded paragraph-level diff between server (baseline) and local
 * (candidate) markdown using an O(N*M) LCS table capped safely for browser UI.
 */
export function diffParagraphs(
  serverParagraphs: readonly string[],
  localParagraphs: readonly string[],
  maxHunks: number = DEFAULT_MAX_DIFF_HUNKS,
): {
  hunks: readonly ParagraphDiffHunk[];
  truncated: boolean;
  stats: {
    unchanged: number;
    added: number;
    removed: number;
    modified: number;
  };
} {
  const n = serverParagraphs.length;
  const m = localParagraphs.length;

  // Guard against quadratic blowup on extremely long drafts by falling back to positional alignment.
  if (n * m > 250_000) {
    const rawHunks: ParagraphDiffHunk[] = [];
    const maxLen = Math.max(n, m);
    let unchanged = 0;
    let added = 0;
    let removed = 0;
    let modified = 0;

    for (let i = 0; i < maxLen; i += 1) {
      const s = serverParagraphs[i] ?? null;
      const l = localParagraphs[i] ?? null;
      if (s === l && s !== null) {
        unchanged += 1;
        rawHunks.push({ index: i, kind: "unchanged", localText: l, serverText: s });
      } else if (s === null && l !== null) {
        added += 1;
        rawHunks.push({ index: i, kind: "added", localText: l, serverText: null });
      } else if (s !== null && l === null) {
        removed += 1;
        rawHunks.push({ index: i, kind: "removed", localText: null, serverText: s });
      } else {
        modified += 1;
        rawHunks.push({ index: i, kind: "modified", localText: l, serverText: s });
      }
    }

    const truncated = rawHunks.length > maxHunks;
    return {
      hunks: Object.freeze(rawHunks.slice(0, maxHunks)),
      truncated,
      stats: { unchanged, added, removed, modified },
    };
  }

  // Standard LCS dynamic programming table
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (serverParagraphs[i] === localParagraphs[j]) {
        dp[i]![j] = (dp[i + 1]?.[j + 1] ?? 0) + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]?.[j] ?? 0, dp[i]?.[j + 1] ?? 0);
      }
    }
  }

  // Walk LCS table to emit ordered diff operations
  const ops: Array<{ kind: "unchanged" | "removed" | "added"; text: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (serverParagraphs[i] === localParagraphs[j]) {
      ops.push({ kind: "unchanged", text: serverParagraphs[i]! });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      ops.push({ kind: "removed", text: serverParagraphs[i]! });
      i += 1;
    } else {
      ops.push({ kind: "added", text: localParagraphs[j]! });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ kind: "removed", text: serverParagraphs[i]! });
    i += 1;
  }
  while (j < m) {
    ops.push({ kind: "added", text: localParagraphs[j]! });
    j += 1;
  }

  // Coalesce adjacent removed + added pairs into "modified" hunks for readability
  const coalesced: ParagraphDiffHunk[] = [];
  let unchanged = 0;
  let added = 0;
  let removed = 0;
  let modified = 0;

  let idx = 0;
  while (idx < ops.length) {
    const cur = ops[idx]!;
    const next = ops[idx + 1];
    if (cur.kind === "removed" && next?.kind === "added") {
      modified += 1;
      coalesced.push({
        index: coalesced.length,
        kind: "modified",
        serverText: cur.text,
        localText: next.text,
      });
      idx += 2;
      continue;
    }

    if (cur.kind === "unchanged") {
      unchanged += 1;
      coalesced.push({
        index: coalesced.length,
        kind: "unchanged",
        serverText: cur.text,
        localText: cur.text,
      });
    } else if (cur.kind === "added") {
      added += 1;
      coalesced.push({
        index: coalesced.length,
        kind: "added",
        serverText: null,
        localText: cur.text,
      });
    } else {
      removed += 1;
      coalesced.push({
        index: coalesced.length,
        kind: "removed",
        serverText: cur.text,
        localText: null,
      });
    }
    idx += 1;
  }

  const truncated = coalesced.length > maxHunks;
  return {
    hunks: Object.freeze(coalesced.slice(0, maxHunks)),
    truncated,
    stats: { unchanged, added, removed, modified },
  };
}

export function classifyRecoveryRelation(params: {
  localBaseRevision: number | null;
  serverRevision: number | null;
  hasContentDifference: boolean;
}): RecoveryConflictRelation {
  if (params.serverRevision === null) {
    return "unlinked_local_draft";
  }
  if (!params.hasContentDifference) {
    return "equivalent";
  }
  if (params.localBaseRevision === null) {
    return "diverged";
  }
  if (params.serverRevision > params.localBaseRevision) {
    return "diverged";
  }
  if (params.serverRevision < params.localBaseRevision) {
    return "server_ahead";
  }
  return "local_ahead";
}

export function compareRecoveryToServer(
  local: ComparableDraftFields,
  server: ComparableDraftFields | null,
  maxHunks: number = DEFAULT_MAX_DIFF_HUNKS,
): RecoveryDiffReport {
  const localParagraphs = splitNormalizedParagraphs(local.markdown);
  const localCharCount = local.markdown.trim().length;

  if (!server) {
    const hunks: ParagraphDiffHunk[] = localParagraphs
      .slice(0, maxHunks)
      .map((text, index) => ({
        index,
        kind: "added",
        localText: text,
        serverText: null,
      }));
    return Object.freeze({
      relation: "unlinked_local_draft",
      hasAnyDifference: true,
      fieldDeltas: Object.freeze([]),
      changedFieldCount: 0,
      paragraphHunks: Object.freeze(hunks),
      truncatedHunks: localParagraphs.length > maxHunks,
      stats: Object.freeze({
        unchangedParagraphs: 0,
        addedParagraphs: localParagraphs.length,
        removedParagraphs: 0,
        modifiedParagraphs: 0,
        localCharCount,
        serverCharCount: 0,
        charDelta: localCharCount,
      }),
    });
  }

  const fieldDeltas = computeFieldDeltas(local, server);
  const changedFieldCount = fieldDeltas.filter((d) => d.changed).length;
  const serverParagraphs = splitNormalizedParagraphs(server.markdown);
  const serverCharCount = server.markdown.trim().length;

  const paragraphDiff = diffParagraphs(
    serverParagraphs,
    localParagraphs,
    maxHunks,
  );
  const hasParagraphDiff =
    paragraphDiff.stats.added > 0 ||
    paragraphDiff.stats.removed > 0 ||
    paragraphDiff.stats.modified > 0;
  const hasAnyDifference = changedFieldCount > 0 || hasParagraphDiff;

  const relation = classifyRecoveryRelation({
    localBaseRevision: local.revision,
    serverRevision: server.revision,
    hasContentDifference: hasAnyDifference,
  });

  return Object.freeze({
    relation,
    hasAnyDifference,
    fieldDeltas,
    changedFieldCount,
    paragraphHunks: paragraphDiff.hunks,
    truncatedHunks: paragraphDiff.truncated,
    stats: Object.freeze({
      unchangedParagraphs: paragraphDiff.stats.unchanged,
      addedParagraphs: paragraphDiff.stats.added,
      removedParagraphs: paragraphDiff.stats.removed,
      modifiedParagraphs: paragraphDiff.stats.modified,
      localCharCount,
      serverCharCount,
      charDelta: localCharCount - serverCharCount,
    }),
  });
}
