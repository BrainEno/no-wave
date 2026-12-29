import { getSnapshotBranchCopy } from "./snapshot-branch-copy.ts";
import {
  computeFingerprint,
  countLiteraryWords,
  createLocalStorageAdapter,
  readJsonStorage,
  sanitizeStorageSegment,
  writeJsonStorage,
  type CraftLocale,
  type StorageLike,
} from "./storage.ts";

export interface SnapshotRecord {
  readonly id: string;
  readonly branchId: string;
  readonly label: string;
  readonly note: string;
  readonly content: string;
  readonly fingerprint: string;
  readonly wordCount: number;
  readonly paragraphCount: number;
  readonly createdAt: string;
  readonly pinned: boolean;
}

export interface BranchRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly parentBranchId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly snapshots: readonly SnapshotRecord[];
}

export interface BranchWorkspace {
  readonly version: 1;
  readonly workKey: string;
  readonly activeBranchId: string;
  readonly updatedAt: string;
  readonly branches: readonly BranchRecord[];
}

export type InlineDiffKind = "equal" | "added" | "removed";

export interface InlineDiffSpan {
  readonly kind: InlineDiffKind;
  readonly text: string;
}

export type ParagraphDiffKind = "equal" | "added" | "removed" | "modified";

export interface ParagraphDiffHunk {
  readonly id: string;
  readonly kind: ParagraphDiffKind;
  readonly baseIndex: number | null;
  readonly targetIndex: number | null;
  readonly baseText: string;
  readonly targetText: string;
  readonly inlineSpans: readonly InlineDiffSpan[];
  readonly wordDelta: number;
}

export interface ManuscriptDiffResult {
  readonly hunks: readonly ParagraphDiffHunk[];
  readonly addedParagraphs: number;
  readonly removedParagraphs: number;
  readonly modifiedParagraphs: number;
  readonly unchangedParagraphs: number;
  readonly netWordDelta: number;
  readonly usedFallbackAlignment: boolean;
}

export interface CommitSnapshotOptions {
  readonly branchId: string;
  readonly content: string;
  readonly label?: string;
  readonly note?: string;
  readonly pinned?: boolean;
  readonly force?: boolean;
  readonly maxUnpinnedPerBranch?: number;
  readonly locale?: CraftLocale;
}

export interface CommitSnapshotResult {
  readonly workspace: BranchWorkspace;
  readonly snapshot: SnapshotRecord;
  readonly created: boolean;
}

const BRANCH_STORAGE_PREFIX = "nw-branches-v1:";
const DEFAULT_MAX_UNPINNED = 40;
const PARAGRAPH_LCS_MAX_CELLS = 250_000;
const TOKEN_LCS_MAX_CELLS = 80_000;

function branchStorageKey(workKey: string): string {
  return `${BRANCH_STORAGE_PREFIX}${sanitizeStorageSegment(workKey)}`;
}

function makeRecordId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Splits a manuscript into non-empty normalized paragraphs for diffing and cherry-picking.
 */
export function splitDiffParagraphs(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  return normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * Creates a fresh branch workspace seeded with a main branch and optional initial snapshot.
 */
export function createInitialBranchWorkspace(
  workKey: string,
  initialContent: string,
  locale: CraftLocale = "zh-CN",
): BranchWorkspace {
  const copy = getSnapshotBranchCopy(locale);
  const now = new Date().toISOString();
  const mainId = "branch-main";
  const paragraphs = splitDiffParagraphs(initialContent);
  const initialSnap: SnapshotRecord = {
    id: makeRecordId("snap"),
    branchId: mainId,
    label: copy.initialSnapshotLabel,
    note: "",
    content: initialContent,
    fingerprint: computeFingerprint(initialContent),
    wordCount: countLiteraryWords(initialContent),
    paragraphCount: paragraphs.length,
    createdAt: now,
    pinned: true,
  };

  return {
    version: 1,
    workKey: sanitizeStorageSegment(workKey),
    activeBranchId: mainId,
    updatedAt: now,
    branches: [
      {
        id: mainId,
        name: copy.defaultMainBranchName,
        description: copy.defaultMainBranchDescription,
        parentBranchId: null,
        createdAt: now,
        updatedAt: now,
        snapshots: [initialSnap],
      },
    ],
  };
}

export function loadBranchWorkspace(
  workKey: string,
  fallbackContent = "",
  locale: CraftLocale = "zh-CN",
  storage: StorageLike | null = createLocalStorageAdapter(),
): BranchWorkspace {
  const saved = readJsonStorage<BranchWorkspace>(storage, branchStorageKey(workKey));
  if (
    saved &&
    saved.version === 1 &&
    Array.isArray(saved.branches) &&
    saved.branches.length > 0
  ) {
    return saved;
  }
  return createInitialBranchWorkspace(workKey, fallbackContent, locale);
}

export function saveBranchWorkspace(
  workspace: BranchWorkspace,
  storage: StorageLike | null = createLocalStorageAdapter(),
): boolean {
  return writeJsonStorage(storage, branchStorageKey(workspace.workKey), workspace);
}

/**
 * Commits a new snapshot onto a branch, deduplicating against the branch's latest fingerprint
 * and pruning oldest unpinned snapshots when exceeding maxUnpinnedPerBranch.
 */
export function commitSnapshot(
  workspace: BranchWorkspace,
  options: CommitSnapshotOptions,
): CommitSnapshotResult {
  const copy = getSnapshotBranchCopy(options.locale ?? "zh-CN");
  const targetBranch = workspace.branches.find((b) => b.id === options.branchId);
  if (!targetBranch) {
    throw new Error(`Branch not found: ${options.branchId}`);
  }

  const fingerprint = computeFingerprint(options.content);
  const latest = targetBranch.snapshots[targetBranch.snapshots.length - 1];
  if (latest && latest.fingerprint === fingerprint && !options.force) {
    return { workspace, snapshot: latest, created: false };
  }

  const now = new Date().toISOString();
  const snapshot: SnapshotRecord = {
    id: makeRecordId("snap"),
    branchId: targetBranch.id,
    label: (options.label ?? "").trim() || `${copy.autoSnapshotLabel} #${targetBranch.snapshots.length + 1}`,
    note: (options.note ?? "").trim(),
    content: options.content,
    fingerprint,
    wordCount: countLiteraryWords(options.content),
    paragraphCount: splitDiffParagraphs(options.content).length,
    createdAt: now,
    pinned: Boolean(options.pinned),
  };

  const maxUnpinned = Math.max(5, options.maxUnpinnedPerBranch ?? DEFAULT_MAX_UNPINNED);
  const appended = [...targetBranch.snapshots, snapshot];
  const unpinnedIds = appended.filter((s) => !s.pinned).map((s) => s.id);
  const dropCount = Math.max(0, unpinnedIds.length - maxUnpinned);
  const dropSet = new Set(unpinnedIds.slice(0, dropCount));
  const retained = appended.filter((s) => !dropSet.has(s.id));

  const nextWorkspace: BranchWorkspace = {
    ...workspace,
    updatedAt: now,
    branches: workspace.branches.map((b) =>
      b.id === targetBranch.id ? { ...b, updatedAt: now, snapshots: retained } : b,
    ),
  };

  return { workspace: nextWorkspace, snapshot, created: true };
}

/**
 * Creates an experimental branch forked from a specific source branch/snapshot.
 */
export function createBranch(
  workspace: BranchWorkspace,
  params: {
    readonly name: string;
    readonly description?: string;
    readonly sourceBranchId: string;
    readonly sourceSnapshotId?: string;
    readonly seedContent?: string;
    readonly locale?: CraftLocale;
  },
): { readonly workspace: BranchWorkspace; readonly branch: BranchRecord } {
  const copy = getSnapshotBranchCopy(params.locale ?? "zh-CN");
  const sourceBranch =
    workspace.branches.find((b) => b.id === params.sourceBranchId) ?? workspace.branches[0]!;
  const sourceSnapshot =
    (params.sourceSnapshotId
      ? sourceBranch.snapshots.find((s) => s.id === params.sourceSnapshotId)
      : sourceBranch.snapshots[sourceBranch.snapshots.length - 1]) ?? null;

  const content = params.seedContent ?? sourceSnapshot?.content ?? "";
  const now = new Date().toISOString();
  const branchId = makeRecordId("branch");
  const initialSnap: SnapshotRecord = {
    id: makeRecordId("snap"),
    branchId,
    label: copy.forkSnapshotLabel(sourceBranch.name),
    note: sourceSnapshot ? `base:${sourceSnapshot.id}` : "",
    content,
    fingerprint: computeFingerprint(content),
    wordCount: countLiteraryWords(content),
    paragraphCount: splitDiffParagraphs(content).length,
    createdAt: now,
    pinned: true,
  };

  const branch: BranchRecord = {
    id: branchId,
    name: params.name.trim() || `draft-${workspace.branches.length + 1}`,
    description: (params.description ?? "").trim(),
    parentBranchId: sourceBranch.id,
    createdAt: now,
    updatedAt: now,
    snapshots: [initialSnap],
  };

  return {
    branch,
    workspace: {
      ...workspace,
      activeBranchId: branch.id,
      updatedAt: now,
      branches: [...workspace.branches, branch],
    },
  };
}

export function switchActiveBranch(
  workspace: BranchWorkspace,
  branchId: string,
): BranchWorkspace {
  if (!workspace.branches.some((b) => b.id === branchId)) return workspace;
  return {
    ...workspace,
    activeBranchId: branchId,
    updatedAt: new Date().toISOString(),
  };
}

export function deleteBranch(workspace: BranchWorkspace, branchId: string): BranchWorkspace {
  if (branchId === "branch-main" || workspace.branches.length <= 1) {
    return workspace;
  }
  const remaining = workspace.branches.filter((b) => b.id !== branchId);
  const nextActive =
    workspace.activeBranchId === branchId ? remaining[0]!.id : workspace.activeBranchId;
  return {
    ...workspace,
    activeBranchId: nextActive,
    updatedAt: new Date().toISOString(),
    branches: remaining,
  };
}

export function togglePinSnapshot(
  workspace: BranchWorkspace,
  branchId: string,
  snapshotId: string,
): BranchWorkspace {
  const now = new Date().toISOString();
  return {
    ...workspace,
    updatedAt: now,
    branches: workspace.branches.map((b) =>
      b.id !== branchId
        ? b
        : {
            ...b,
            updatedAt: now,
            snapshots: b.snapshots.map((s) =>
              s.id === snapshotId ? { ...s, pinned: !s.pinned } : s,
            ),
          },
    ),
  };
}

export function deleteSnapshot(
  workspace: BranchWorkspace,
  branchId: string,
  snapshotId: string,
): BranchWorkspace {
  const now = new Date().toISOString();
  return {
    ...workspace,
    updatedAt: now,
    branches: workspace.branches.map((b) => {
      if (b.id !== branchId || b.snapshots.length <= 1) return b;
      return {
        ...b,
        updatedAt: now,
        snapshots: b.snapshots.filter((s) => s.id !== snapshotId),
      };
    }),
  };
}

function tokenizeForInlineDiff(text: string): string[] {
  // Tokenize CJK ideographs individually, Latin words as units, punctuation & whitespace preserved.
  return text.match(/[\u4E00-\u9FFF\u3400-\u4DBF]|[A-Za-z0-9_'-]+|\s+|[^\s\u4E00-\u9FFF\u3400-\u4DBFA-Za-z0-9_'-]+/g) ?? [];
}

function mergeAdjacentSpans(spans: readonly InlineDiffSpan[]): InlineDiffSpan[] {
  const merged: InlineDiffSpan[] = [];
  for (const span of spans) {
    if (!span.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === span.kind) {
      merged[merged.length - 1] = { kind: prev.kind, text: prev.text + span.text };
    } else {
      merged.push(span);
    }
  }
  return merged;
}

/**
 * Bounded token-level LCS diff for modified paragraphs.
 * Degrades gracefully to prefix/suffix diff when token matrix exceeds TOKEN_LCS_MAX_CELLS.
 */
export function computeInlineTokenDiff(
  baseText: string,
  targetText: string,
  maxCells = TOKEN_LCS_MAX_CELLS,
): InlineDiffSpan[] {
  if (baseText === targetText) {
    return baseText ? [{ kind: "equal", text: baseText }] : [];
  }
  const a = tokenizeForInlineDiff(baseText);
  const b = tokenizeForInlineDiff(targetText);
  const m = a.length;
  const n = b.length;

  // Trim common prefix and suffix before running DP.
  let prefix = 0;
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    a[m - 1 - suffix] === b[n - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = a.slice(prefix, m - suffix);
  const midB = b.slice(prefix, n - suffix);
  const prefixText = a.slice(0, prefix).join("");
  const suffixText = suffix > 0 ? a.slice(m - suffix).join("") : "";

  const spans: InlineDiffSpan[] = [];
  if (prefixText) spans.push({ kind: "equal", text: prefixText });

  if (midA.length === 0 && midB.length === 0) {
    if (suffixText) spans.push({ kind: "equal", text: suffixText });
    return mergeAdjacentSpans(spans);
  }

  if (midA.length * midB.length > maxCells) {
    if (midA.length > 0) spans.push({ kind: "removed", text: midA.join("") });
    if (midB.length > 0) spans.push({ kind: "added", text: midB.join("") });
    if (suffixText) spans.push({ kind: "equal", text: suffixText });
    return mergeAdjacentSpans(spans);
  }

  const rows = midA.length + 1;
  const cols = midB.length + 1;
  const dp = new Uint32Array(rows * cols);

  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      if (midA[i] === midB[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
      } else {
        const down = dp[(i + 1) * cols + j]!;
        const right = dp[i * cols + (j + 1)]!;
        dp[i * cols + j] = down >= right ? down : right;
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      spans.push({ kind: "equal", text: midA[i]! });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
      spans.push({ kind: "removed", text: midA[i]! });
      i += 1;
    } else {
      spans.push({ kind: "added", text: midB[j]! });
      j += 1;
    }
  }
  while (i < midA.length) {
    spans.push({ kind: "removed", text: midA[i]! });
    i += 1;
  }
  while (j < midB.length) {
    spans.push({ kind: "added", text: midB[j]! });
    j += 1;
  }

  if (suffixText) spans.push({ kind: "equal", text: suffixText });
  return mergeAdjacentSpans(spans);
}

interface RawParagraphOp {
  readonly kind: "equal" | "removed" | "added";
  readonly baseIndex: number | null;
  readonly targetIndex: number | null;
  readonly text: string;
}

function computeLinearFallbackOps(
  baseParas: readonly string[],
  targetParas: readonly string[],
): RawParagraphOp[] {
  const targetIndexByHash = new Map<string, number[]>();
  targetParas.forEach((p, idx) => {
    const h = computeFingerprint(p);
    const list = targetIndexByHash.get(h) ?? [];
    list.push(idx);
    targetIndexByHash.set(h, list);
  });

  const ops: RawParagraphOp[] = [];
  let tCursor = 0;

  for (let bIdx = 0; bIdx < baseParas.length; bIdx += 1) {
    const bText = baseParas[bIdx]!;
    const h = computeFingerprint(bText);
    const candidates = targetIndexByHash.get(h) ?? [];
    const matchIdx = candidates.find((idx) => idx >= tCursor && targetParas[idx] === bText);
    if (matchIdx !== undefined) {
      while (tCursor < matchIdx) {
        ops.push({
          kind: "added",
          baseIndex: null,
          targetIndex: tCursor,
          text: targetParas[tCursor]!,
        });
        tCursor += 1;
      }
      ops.push({ kind: "equal", baseIndex: bIdx, targetIndex: matchIdx, text: bText });
      tCursor = matchIdx + 1;
    } else {
      ops.push({ kind: "removed", baseIndex: bIdx, targetIndex: null, text: bText });
    }
  }

  while (tCursor < targetParas.length) {
    ops.push({
      kind: "added",
      baseIndex: null,
      targetIndex: tCursor,
      text: targetParas[tCursor]!,
    });
    tCursor += 1;
  }

  return ops;
}

/**
 * Computes a paragraph-anchored manuscript diff with inline token-level highlighting
 * for modified paragraphs and OOM-safe fallback for very large novels.
 */
export function computeManuscriptDiff(
  baseText: string,
  targetText: string,
  maxCells = PARAGRAPH_LCS_MAX_CELLS,
): ManuscriptDiffResult {
  const baseParas = splitDiffParagraphs(baseText);
  const targetParas = splitDiffParagraphs(targetText);
  let rawOps: RawParagraphOp[] = [];
  let usedFallbackAlignment = false;

  if (baseParas.length * targetParas.length > maxCells) {
    usedFallbackAlignment = true;
    rawOps = computeLinearFallbackOps(baseParas, targetParas);
  } else {
    const rows = baseParas.length + 1;
    const cols = targetParas.length + 1;
    const dp = new Uint32Array(rows * cols);

    for (let i = baseParas.length - 1; i >= 0; i -= 1) {
      for (let j = targetParas.length - 1; j >= 0; j -= 1) {
        if (baseParas[i] === targetParas[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * cols + j]!;
          const right = dp[i * cols + (j + 1)]!;
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < baseParas.length && j < targetParas.length) {
      if (baseParas[i] === targetParas[j]) {
        rawOps.push({ kind: "equal", baseIndex: i, targetIndex: j, text: baseParas[i]! });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
        rawOps.push({ kind: "removed", baseIndex: i, targetIndex: null, text: baseParas[i]! });
        i += 1;
      } else {
        rawOps.push({ kind: "added", baseIndex: null, targetIndex: j, text: targetParas[j]! });
        j += 1;
      }
    }
    while (i < baseParas.length) {
      rawOps.push({ kind: "removed", baseIndex: i, targetIndex: null, text: baseParas[i]! });
      i += 1;
    }
    while (j < targetParas.length) {
      rawOps.push({ kind: "added", baseIndex: null, targetIndex: j, text: targetParas[j]! });
      j += 1;
    }
  }

  // Pair adjacent removed + added paragraphs into "modified" hunks with inline token diffs.
  const hunks: ParagraphDiffHunk[] = [];
  let addedParagraphs = 0;
  let removedParagraphs = 0;
  let modifiedParagraphs = 0;
  let unchangedParagraphs = 0;
  let netWordDelta = 0;
  let idx = 0;

  while (idx < rawOps.length) {
    const op = rawOps[idx]!;
    if (op.kind === "equal") {
      unchangedParagraphs += 1;
      hunks.push({
        id: `hunk-${hunks.length + 1}`,
        kind: "equal",
        baseIndex: op.baseIndex,
        targetIndex: op.targetIndex,
        baseText: op.text,
        targetText: op.text,
        inlineSpans: [{ kind: "equal", text: op.text }],
        wordDelta: 0,
      });
      idx += 1;
      continue;
    }

    // Collect contiguous removed/added block and pair 1-to-1 as modified paragraphs.
    const removedBatch: RawParagraphOp[] = [];
    const addedBatch: RawParagraphOp[] = [];
    while (idx < rawOps.length && rawOps[idx]!.kind !== "equal") {
      if (rawOps[idx]!.kind === "removed") {
        removedBatch.push(rawOps[idx]!);
      } else {
        addedBatch.push(rawOps[idx]!);
      }
      idx += 1;
    }

    const pairCount = Math.min(removedBatch.length, addedBatch.length);
    for (let k = 0; k < pairCount; k += 1) {
      const rem = removedBatch[k]!;
      const add = addedBatch[k]!;
      const delta = countLiteraryWords(add.text) - countLiteraryWords(rem.text);
      modifiedParagraphs += 1;
      netWordDelta += delta;
      hunks.push({
        id: `hunk-${hunks.length + 1}`,
        kind: "modified",
        baseIndex: rem.baseIndex,
        targetIndex: add.targetIndex,
        baseText: rem.text,
        targetText: add.text,
        inlineSpans: computeInlineTokenDiff(rem.text, add.text),
        wordDelta: delta,
      });
    }

    for (let k = pairCount; k < removedBatch.length; k += 1) {
      const rem = removedBatch[k]!;
      const delta = -countLiteraryWords(rem.text);
      removedParagraphs += 1;
      netWordDelta += delta;
      hunks.push({
        id: `hunk-${hunks.length + 1}`,
        kind: "removed",
        baseIndex: rem.baseIndex,
        targetIndex: null,
        baseText: rem.text,
        targetText: "",
        inlineSpans: [{ kind: "removed", text: rem.text }],
        wordDelta: delta,
      });
    }

    for (let k = pairCount; k < addedBatch.length; k += 1) {
      const add = addedBatch[k]!;
      const delta = countLiteraryWords(add.text);
      addedParagraphs += 1;
      netWordDelta += delta;
      hunks.push({
        id: `hunk-${hunks.length + 1}`,
        kind: "added",
        baseIndex: null,
        targetIndex: add.targetIndex,
        baseText: "",
        targetText: add.text,
        inlineSpans: [{ kind: "added", text: add.text }],
        wordDelta: delta,
      });
    }
  }

  return {
    hunks,
    addedParagraphs,
    removedParagraphs,
    modifiedParagraphs,
    unchangedParagraphs,
    netWordDelta,
    usedFallbackAlignment,
  };
}

/**
 * Selectively cherry-picks specific paragraph diff hunks from targetText onto baseText.
 * Unselected hunks keep baseText intact.
 */
export function cherryPickParagraphHunks(
  diff: ManuscriptDiffResult,
  selectedHunkIds: readonly string[],
): string {
  const selected = new Set(selectedHunkIds);
  const output: string[] = [];

  for (const hunk of diff.hunks) {
    if (hunk.kind === "equal") {
      output.push(hunk.baseText);
      continue;
    }
    const adoptTarget = selected.has(hunk.id);
    if (hunk.kind === "modified") {
      output.push(adoptTarget ? hunk.targetText : hunk.baseText);
    } else if (hunk.kind === "added") {
      if (adoptTarget) output.push(hunk.targetText);
    } else if (hunk.kind === "removed") {
      if (!adoptTarget) output.push(hunk.baseText);
    }
  }

  return output.join("\n\n");
}

/**
 * Exports a branch workspace as portable pretty-printed JSON.
 */
export function exportBranchArchiveJson(workspace: BranchWorkspace): string {
  return JSON.stringify(workspace, null, 2);
}

/**
 * Imports and validates a branch archive JSON string.
 */
export function importBranchArchiveJson(
  rawJson: string,
  fallbackWorkKey: string,
  locale: CraftLocale = "zh-CN",
): { readonly ok: true; readonly workspace: BranchWorkspace } | { readonly ok: false; readonly error: string } {
  const copy = getSnapshotBranchCopy(locale);
  try {
    const parsed = JSON.parse(rawJson) as Partial<BranchWorkspace>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.branches) || parsed.branches.length === 0) {
      return { ok: false, error: copy.archiveInvalidError };
    }
    const validBranches = parsed.branches.filter(
      (b): b is BranchRecord =>
        Boolean(b && typeof b.id === "string" && typeof b.name === "string" && Array.isArray(b.snapshots)),
    );
    if (validBranches.length === 0) {
      return { ok: false, error: copy.archiveInvalidError };
    }
    const activeBranchId = validBranches.some((b) => b.id === parsed.activeBranchId)
      ? (parsed.activeBranchId as string)
      : validBranches[0]!.id;
    return {
      ok: true,
      workspace: {
        version: 1,
        workKey: sanitizeStorageSegment(parsed.workKey || fallbackWorkKey),
        activeBranchId,
        updatedAt: new Date().toISOString(),
        branches: validBranches,
      },
    };
  } catch {
    return { ok: false, error: copy.archiveInvalidError };
  }
}
