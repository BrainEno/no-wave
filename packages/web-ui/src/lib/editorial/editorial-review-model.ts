/**
 * Editorial Margin Notes & Proofreading Checklist Model.
 *
 * Supports anchored proofreading annotations with deterministic fuzzy
 * re-anchoring when a manuscript is edited, status transitions, sign-off
 * readiness checks, and Markdown proofreading sheet exports.
 */

export type MarginNoteCategory =
  | "typo"
  | "style"
  | "fact-check"
  | "structure"
  | "copyright";

export type MarginNoteStatus = "open" | "accepted" | "deferred" | "wontfix";

export interface MarginNoteAnchor {
  readonly exactQuote: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface EditorialMarginNote {
  readonly id: string;
  readonly category: MarginNoteCategory;
  readonly status: MarginNoteStatus;
  readonly authorName: string;
  readonly createdAt: string;
  readonly comment: string;
  readonly suggestedReplacement?: string;
  readonly anchor: MarginNoteAnchor;
}

export interface ReanchoredMarginNote {
  readonly note: EditorialMarginNote;
  readonly matchKind: "exact-offset" | "exact-quote" | "context-match" | "orphaned";
  readonly resolvedStart: number | null;
  readonly resolvedEnd: number | null;
}

export interface ProofreadingSignOffSummary {
  readonly totalNotes: number;
  readonly openCount: number;
  readonly acceptedCount: number;
  readonly deferredCount: number;
  readonly wontfixCount: number;
  readonly blockingOpenCount: number; // open typo / fact-check / copyright notes
  readonly canSignOff: boolean;
}

const CONTEXT_WINDOW = 24;

/** Creates a quote-and-context anchor from a character range in the manuscript. */
export function createMarginNoteAnchor(
  manuscript: string,
  startOffset: number,
  endOffset: number,
): MarginNoteAnchor {
  const safeStart = Math.max(0, Math.min(manuscript.length, startOffset));
  const safeEnd = Math.max(safeStart, Math.min(manuscript.length, endOffset));
  return {
    exactQuote: manuscript.slice(safeStart, safeEnd),
    prefix: manuscript.slice(Math.max(0, safeStart - CONTEXT_WINDOW), safeStart),
    suffix: manuscript.slice(safeEnd, Math.min(manuscript.length, safeEnd + CONTEXT_WINDOW)),
    startOffset: safeStart,
    endOffset: safeEnd,
  };
}

/**
 * Re-anchors a margin note against a revised manuscript using a 3-tier strategy:
 * 1. Exact offset match
 * 2. Context-scored exact quote search (prefix + suffix match)
 * 3. First exact quote fallback, else `orphaned`
 */
export function reanchorMarginNote(
  note: EditorialMarginNote,
  revisedManuscript: string,
): ReanchoredMarginNote {
  const { exactQuote, prefix, suffix, startOffset, endOffset } = note.anchor;
  if (!exactQuote) {
    return {
      note,
      matchKind: "orphaned",
      resolvedStart: null,
      resolvedEnd: null,
    };
  }

  // Tier 1: exact offset still holds
  if (
    startOffset >= 0 &&
    endOffset <= revisedManuscript.length &&
    revisedManuscript.slice(startOffset, endOffset) === exactQuote
  ) {
    return {
      note,
      matchKind: "exact-offset",
      resolvedStart: startOffset,
      resolvedEnd: endOffset,
    };
  }

  // Find all occurrences of exactQuote
  const positions: number[] = [];
  let cursor = 0;
  while (cursor <= revisedManuscript.length - exactQuote.length) {
    const found = revisedManuscript.indexOf(exactQuote, cursor);
    if (found < 0) break;
    positions.push(found);
    cursor = found + 1;
  }

  if (positions.length === 1) {
    const pos = positions[0]!;
    return {
      note,
      matchKind: "exact-quote",
      resolvedStart: pos,
      resolvedEnd: pos + exactQuote.length,
    };
  }

  if (positions.length > 1) {
    // Score each candidate by prefix/suffix overlap and distance from original offset
    let bestPos = positions[0]!;
    let bestScore = -1;
    for (const pos of positions) {
      const actualPrefix = revisedManuscript.slice(
        Math.max(0, pos - prefix.length),
        pos,
      );
      const actualSuffix = revisedManuscript.slice(
        pos + exactQuote.length,
        pos + exactQuote.length + suffix.length,
      );
      let score = 0;
      if (prefix && actualPrefix === prefix) score += 100;
      if (suffix && actualSuffix === suffix) score += 100;
      score -= Math.min(50, Math.abs(pos - startOffset) / 50);
      if (score > bestScore) {
        bestScore = score;
        bestPos = pos;
      }
    }
    return {
      note,
      matchKind: "context-match",
      resolvedStart: bestPos,
      resolvedEnd: bestPos + exactQuote.length,
    };
  }

  return {
    note,
    matchKind: "orphaned",
    resolvedStart: null,
    resolvedEnd: null,
  };
}

/** Re-anchors an entire list of margin notes against a revised manuscript. */
export function reanchorAllMarginNotes(
  notes: readonly EditorialMarginNote[],
  revisedManuscript: string,
): ReanchoredMarginNote[] {
  return notes.map((note) => reanchorMarginNote(note, revisedManuscript));
}

/** Summarizes proofreading resolution and determines whether editorial sign-off is clear. */
export function summarizeProofreadingSignOff(
  notes: readonly EditorialMarginNote[],
): ProofreadingSignOffSummary {
  let openCount = 0;
  let acceptedCount = 0;
  let deferredCount = 0;
  let wontfixCount = 0;
  let blockingOpenCount = 0;

  for (const note of notes) {
    if (note.status === "open") {
      openCount += 1;
      if (
        note.category === "typo" ||
        note.category === "fact-check" ||
        note.category === "copyright"
      ) {
        blockingOpenCount += 1;
      }
    } else if (note.status === "accepted") {
      acceptedCount += 1;
    } else if (note.status === "deferred") {
      deferredCount += 1;
    } else {
      wontfixCount += 1;
    }
  }

  return {
    totalNotes: notes.length,
    openCount,
    acceptedCount,
    deferredCount,
    wontfixCount,
    blockingOpenCount,
    canSignOff: blockingOpenCount === 0,
  };
}

/** Exports proofreading margin notes as a clean Markdown review dossier. */
export function exportProofreadingSheetMarkdown(
  title: string,
  notes: readonly EditorialMarginNote[],
): string {
  const summary = summarizeProofreadingSignOff(notes);
  const lines: string[] = [
    `# Editorial Proofreading Sheet: ${title}`,
    "",
    `- Total notes: ${summary.totalNotes} (open ${summary.openCount}, accepted ${summary.acceptedCount}, deferred ${summary.deferredCount}, wontfix ${summary.wontfixCount})`,
    `- Blocking open issues: ${summary.blockingOpenCount}`,
    `- Sign-off status: ${summary.canSignOff ? "CLEAR" : "BLOCKED"}`,
    "",
  ];

  notes.forEach((note, idx) => {
    lines.push(
      `## ${idx + 1}. [${note.status.toUpperCase()}] (${note.category}) — ${note.authorName}`,
    );
    lines.push(`- Quote: \`${note.anchor.exactQuote.replace(/`/g, "'")}\``);
    lines.push(`- Comment: ${note.comment}`);
    if (note.suggestedReplacement !== undefined) {
      lines.push(
        `- Suggested replacement: \`${note.suggestedReplacement.replace(/`/g, "'")}\``,
      );
    }
    lines.push("");
  });

  return `${lines.join("\n").trimEnd()}\n`;
}
