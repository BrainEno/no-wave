/**
 * CJK- and Latin-Aware Literary Manuscript Diff Engine.
 *
 * Implements the Myers O(ND) shortest-edit-script algorithm at two levels:
 * 1. Block (paragraph) level with moved-paragraph detection.
 * 2. Inline token level (CJK ideographs/kana/hangul as individual tokens,
 *    Latin words as word tokens, punctuation & whitespace preserved) so
 *    editors see surgical word- and character-level redlines.
 */

export type DiffOpKind = "equal" | "insert" | "delete";

export interface InlineDiffSpan {
  readonly kind: DiffOpKind;
  readonly text: string;
}

export type BlockDiffKind =
  | "unchanged"
  | "inserted"
  | "deleted"
  | "modified"
  | "moved";

export interface BlockDiffHunk {
  readonly kind: BlockDiffKind;
  readonly baseIndex: number | null;
  readonly revisedIndex: number | null;
  readonly baseText: string;
  readonly revisedText: string;
  readonly inlineSpans: readonly InlineDiffSpan[];
  readonly similarity: number; // 0..1
}

export interface ManuscriptDiffSummary {
  readonly totalBaseBlocks: number;
  readonly totalRevisedBlocks: number;
  readonly unchangedBlocks: number;
  readonly modifiedBlocks: number;
  readonly insertedBlocks: number;
  readonly deletedBlocks: number;
  readonly movedBlocks: number;
  readonly baseCharCount: number;
  readonly revisedCharCount: number;
  readonly netCharDelta: number;
  readonly similarityRatio: number; // 0..1
  readonly hunks: readonly BlockDiffHunk[];
}

const CJK_SINGLE_RE =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
const LATIN_WORD_RE = /[A-Za-z0-9_'’]+/;
const WHITESPACE_RE = /\s+/;

/**
 * Tokenizes literary text into CJK characters, Latin words, whitespace runs,
 * and individual punctuation marks so inline diffs respect both scripts.
 */
export function tokenizeLiteraryText(text: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (CJK_SINGLE_RE.test(ch)) {
      tokens.push(ch);
      i += 1;
      continue;
    }
    const wsMatch = WHITESPACE_RE.exec(text.slice(i));
    if (wsMatch && wsMatch.index === 0) {
      tokens.push(wsMatch[0]);
      i += wsMatch[0].length;
      continue;
    }
    const wordMatch = LATIN_WORD_RE.exec(text.slice(i));
    if (wordMatch && wordMatch.index === 0) {
      tokens.push(wordMatch[0]);
      i += wordMatch[0].length;
      continue;
    }
    // Handle surrogate pairs safely
    const codePoint = text.codePointAt(i);
    const step = codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
    tokens.push(text.slice(i, i + step));
    i += step;
  }
  return tokens;
}

/**
 * Core Myers O(ND) shortest edit script over arbitrary string sequences.
 * Falls back to bounded delete+insert when edit distance exceeds `maxD`
 * to guarantee O(1) memory/time safety on pathological inputs.
 */
export function myersDiffSequence(
  a: readonly string[],
  b: readonly string[],
  maxD: number = 4096,
): readonly { readonly kind: DiffOpKind; readonly value: string }[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return b.map((value) => ({ kind: "insert", value }));
  if (m === 0) return a.map((value) => ({ kind: "delete", value }));

  const max = Math.min(n + m, maxD);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (
        k === -d ||
        (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
      ) {
        x = v[offset + k + 1]!;
      } else {
        x = v[offset + k - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }

  if (foundD < 0) {
    return [
      ...a.map((value) => ({ kind: "delete" as const, value })),
      ...b.map((value) => ({ kind: "insert" as const, value })),
    ];
  }

  // Backtrack from (n, m) through trace snapshots
  const reversed: { readonly kind: DiffOpKind; readonly value: string }[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (
      k === -d ||
      (k !== d && prevV[offset + k - 1]! < prevV[offset + k + 1]!)
    ) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[offset + prevK]!;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      reversed.push({ kind: "equal", value: a[x - 1]! });
      x -= 1;
      y -= 1;
    }
    if (x === prevX) {
      reversed.push({ kind: "insert", value: b[y - 1]! });
      y -= 1;
    } else {
      reversed.push({ kind: "delete", value: a[x - 1]! });
      x -= 1;
    }
  }

  while (x > 0 && y > 0) {
    reversed.push({ kind: "equal", value: a[x - 1]! });
    x -= 1;
    y -= 1;
  }

  reversed.reverse();
  return reversed;
}

/** Merges consecutive spans with the same DiffOpKind for compact rendering. */
export function coalesceInlineSpans(
  ops: readonly { readonly kind: DiffOpKind; readonly value: string }[],
): InlineDiffSpan[] {
  const spans: InlineDiffSpan[] = [];
  for (const op of ops) {
    const last = spans[spans.length - 1];
    if (last && last.kind === op.kind) {
      spans[spans.length - 1] = {
        kind: last.kind,
        text: last.text + op.value,
      };
    } else {
      spans.push({ kind: op.kind, text: op.value });
    }
  }
  return spans;
}

/** Computes inline token-level diff spans and normalized similarity [0, 1]. */
export function diffInlineText(
  baseText: string,
  revisedText: string,
): { readonly spans: readonly InlineDiffSpan[]; readonly similarity: number } {
  if (baseText === revisedText) {
    return {
      spans: baseText ? [{ kind: "equal", text: baseText }] : [],
      similarity: 1,
    };
  }
  const baseTokens = tokenizeLiteraryText(baseText);
  const revTokens = tokenizeLiteraryText(revisedText);
  const ops = myersDiffSequence(baseTokens, revTokens);
  const spans = coalesceInlineSpans(ops);

  let equalChars = 0;
  let totalChars = 0;
  for (const span of spans) {
    if (span.kind === "equal") {
      equalChars += span.text.length * 2;
      totalChars += span.text.length * 2;
    } else {
      totalChars += span.text.length;
    }
  }
  const similarity =
    totalChars === 0 ? 1 : Number((equalChars / totalChars).toFixed(4));
  return { spans, similarity };
}

/** Splits a manuscript into normalized paragraph blocks. */
export function splitManuscriptBlocks(markdownOrText: string): string[] {
  return markdownOrText
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

/**
 * Computes a complete block + inline diff between two literary manuscript
 * revisions, pairing adjacent delete/insert runs as `modified` hunks when
 * similar and detecting exact paragraph `moved` relocations.
 */
export function diffManuscripts(
  baseText: string,
  revisedText: string,
): ManuscriptDiffSummary {
  const baseBlocks = splitManuscriptBlocks(baseText);
  const revisedBlocks = splitManuscriptBlocks(revisedText);
  const blockOps = myersDiffSequence(baseBlocks, revisedBlocks);

  const rawHunks: BlockDiffHunk[] = [];
  let baseCursor = 0;
  let revCursor = 0;
  let i = 0;

  while (i < blockOps.length) {
    const op = blockOps[i]!;
    if (op.kind === "equal") {
      rawHunks.push({
        kind: "unchanged",
        baseIndex: baseCursor,
        revisedIndex: revCursor,
        baseText: op.value,
        revisedText: op.value,
        inlineSpans: [{ kind: "equal", text: op.value }],
        similarity: 1,
      });
      baseCursor += 1;
      revCursor += 1;
      i += 1;
      continue;
    }

    // Collect contiguous delete + insert run to pair modified paragraphs
    const deletes: { readonly idx: number; readonly text: string }[] = [];
    const inserts: { readonly idx: number; readonly text: string }[] = [];
    while (i < blockOps.length && blockOps[i]!.kind !== "equal") {
      const cur = blockOps[i]!;
      if (cur.kind === "delete") {
        deletes.push({ idx: baseCursor, text: cur.value });
        baseCursor += 1;
      } else {
        inserts.push({ idx: revCursor, text: cur.value });
        revCursor += 1;
      }
      i += 1;
    }

    // First pair exact matches inside this run as moved, then greedily pair
    // remaining blocks by highest inline similarity >= 0.40.
    const usedDeletes = new Set<number>();
    const usedInserts = new Set<number>();

    for (let insIdx = 0; insIdx < inserts.length; insIdx += 1) {
      const ins = inserts[insIdx]!;
      const exactDelIdx = deletes.findIndex(
        (del, dIdx) => !usedDeletes.has(dIdx) && del.text === ins.text,
      );
      if (exactDelIdx >= 0) {
        usedDeletes.add(exactDelIdx);
        usedInserts.add(insIdx);
        rawHunks.push({
          kind: "moved",
          baseIndex: deletes[exactDelIdx]!.idx,
          revisedIndex: ins.idx,
          baseText: deletes[exactDelIdx]!.text,
          revisedText: ins.text,
          inlineSpans: [{ kind: "equal", text: ins.text }],
          similarity: 1,
        });
      }
    }

    for (let dIdx = 0; dIdx < deletes.length; dIdx += 1) {
      if (usedDeletes.has(dIdx)) continue;
      const del = deletes[dIdx]!;
      let bestInsIdx = -1;
      let bestInline: ReturnType<typeof diffInlineText> | null = null;
      for (let insIdx = 0; insIdx < inserts.length; insIdx += 1) {
        if (usedInserts.has(insIdx)) continue;
        const candidate = diffInlineText(del.text, inserts[insIdx]!.text);
        if (
          candidate.similarity >= 0.4 &&
          (!bestInline || candidate.similarity > bestInline.similarity)
        ) {
          bestInline = candidate;
          bestInsIdx = insIdx;
        }
      }
      if (bestInsIdx >= 0 && bestInline) {
        usedDeletes.add(dIdx);
        usedInserts.add(bestInsIdx);
        const ins = inserts[bestInsIdx]!;
        rawHunks.push({
          kind: "modified",
          baseIndex: del.idx,
          revisedIndex: ins.idx,
          baseText: del.text,
          revisedText: ins.text,
          inlineSpans: bestInline.spans,
          similarity: bestInline.similarity,
        });
      }
    }

    for (let dIdx = 0; dIdx < deletes.length; dIdx += 1) {
      if (usedDeletes.has(dIdx)) continue;
      const del = deletes[dIdx]!;
      rawHunks.push({
        kind: "deleted",
        baseIndex: del.idx,
        revisedIndex: null,
        baseText: del.text,
        revisedText: "",
        inlineSpans: [{ kind: "delete", text: del.text }],
        similarity: 0,
      });
    }
    for (let insIdx = 0; insIdx < inserts.length; insIdx += 1) {
      if (usedInserts.has(insIdx)) continue;
      const ins = inserts[insIdx]!;
      rawHunks.push({
        kind: "inserted",
        baseIndex: null,
        revisedIndex: ins.idx,
        baseText: "",
        revisedText: ins.text,
        inlineSpans: [{ kind: "insert", text: ins.text }],
        similarity: 0,
      });
    }
  }

  // Detect exact paragraph relocations (deleted text matching an inserted text elsewhere)
  const deletedByText = new Map<string, number[]>();
  rawHunks.forEach((hunk, idx) => {
    if (hunk.kind === "deleted") {
      const list = deletedByText.get(hunk.baseText) ?? [];
      list.push(idx);
      deletedByText.set(hunk.baseText, list);
    }
  });

  const consumedDeletes = new Set<number>();
  const hunks: BlockDiffHunk[] = [];
  for (let idx = 0; idx < rawHunks.length; idx += 1) {
    const hunk = rawHunks[idx]!;
    if (hunk.kind === "inserted") {
      const matchingDeletes = deletedByText.get(hunk.revisedText);
      const delIdx = matchingDeletes?.shift();
      if (delIdx !== undefined) {
        consumedDeletes.add(delIdx);
        const delHunk = rawHunks[delIdx]!;
        hunks.push({
          kind: "moved",
          baseIndex: delHunk.baseIndex,
          revisedIndex: hunk.revisedIndex,
          baseText: delHunk.baseText,
          revisedText: hunk.revisedText,
          inlineSpans: [{ kind: "equal", text: hunk.revisedText }],
          similarity: 1,
        });
        continue;
      }
    }
    hunks.push(hunk);
  }

  const finalHunks = hunks.filter((hunk) => {
    if (hunk.kind !== "deleted") return true;
    const origIdx = rawHunks.indexOf(hunk);
    return !consumedDeletes.has(origIdx);
  });

  let unchangedBlocks = 0;
  let modifiedBlocks = 0;
  let insertedBlocks = 0;
  let deletedBlocks = 0;
  let movedBlocks = 0;
  let weightedSim = 0;
  let totalWeight = 0;

  for (const hunk of finalHunks) {
    const weight = Math.max(hunk.baseText.length, hunk.revisedText.length, 1);
    weightedSim += hunk.similarity * weight;
    totalWeight += weight;
    if (hunk.kind === "unchanged") unchangedBlocks += 1;
    else if (hunk.kind === "modified") modifiedBlocks += 1;
    else if (hunk.kind === "inserted") insertedBlocks += 1;
    else if (hunk.kind === "deleted") deletedBlocks += 1;
    else if (hunk.kind === "moved") movedBlocks += 1;
  }

  const baseCharCount = baseBlocks.reduce((acc, b) => acc + b.length, 0);
  const revisedCharCount = revisedBlocks.reduce((acc, b) => acc + b.length, 0);

  return {
    totalBaseBlocks: baseBlocks.length,
    totalRevisedBlocks: revisedBlocks.length,
    unchangedBlocks,
    modifiedBlocks,
    insertedBlocks,
    deletedBlocks,
    movedBlocks,
    baseCharCount,
    revisedCharCount,
    netCharDelta: revisedCharCount - baseCharCount,
    similarityRatio:
      totalWeight === 0 ? 1 : Number((weightedSim / totalWeight).toFixed(4)),
    hunks: finalHunks,
  };
}

/** Formats a ManuscriptDiffSummary as a readable Markdown editorial redline report. */
export function exportRedlineMarkdown(
  summary: ManuscriptDiffSummary,
  title: string,
): string {
  const lines: string[] = [
    `# Editorial Redline: ${title}`,
    "",
    `- Blocks: ${summary.totalBaseBlocks} -> ${summary.totalRevisedBlocks} (unchanged ${summary.unchangedBlocks}, modified ${summary.modifiedBlocks}, moved ${summary.movedBlocks}, inserted ${summary.insertedBlocks}, deleted ${summary.deletedBlocks})`,
    `- Character delta: ${summary.netCharDelta >= 0 ? "+" : ""}${summary.netCharDelta} (${summary.baseCharCount} -> ${summary.revisedCharCount})`,
    `- Similarity: ${Math.round(summary.similarityRatio * 100)}%`,
    "",
  ];

  for (const hunk of summary.hunks) {
    if (hunk.kind === "unchanged") continue;
    if (hunk.kind === "moved") {
      lines.push(
        `### [MOVED §${(hunk.baseIndex ?? 0) + 1} -> §${(hunk.revisedIndex ?? 0) + 1}]`,
      );
      lines.push(hunk.revisedText);
      lines.push("");
      continue;
    }
    if (hunk.kind === "deleted") {
      lines.push(`### [DELETED §${(hunk.baseIndex ?? 0) + 1}]`);
      lines.push(`~~${hunk.baseText}~~`);
      lines.push("");
      continue;
    }
    if (hunk.kind === "inserted") {
      lines.push(`### [INSERTED §${(hunk.revisedIndex ?? 0) + 1}]`);
      lines.push(`**${hunk.revisedText}**`);
      lines.push("");
      continue;
    }
    lines.push(
      `### [MODIFIED §${(hunk.baseIndex ?? 0) + 1} -> §${(hunk.revisedIndex ?? 0) + 1}]`,
    );
    const rendered = hunk.inlineSpans
      .map((span) => {
        if (span.kind === "delete") return `~~${span.text}~~`;
        if (span.kind === "insert") return `**${span.text}**`;
        return span.text;
      })
      .join("");
    lines.push(rendered);
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
