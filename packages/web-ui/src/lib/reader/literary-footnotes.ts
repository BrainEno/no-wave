/**
 * Tufte-Style Literary Footnotes & Margin Sidenotes Engine.
 *
 * Parses Content Contract v1 `ArticleContentBlock[]` for standard literary
 * footnote markers (`[^1]`, `[^note-id]`, `[注1]`, `[註1]`) and footnote
 * definition paragraphs (`[^1]: ...`, `[注1]：...`).
 *
 * Design guarantees:
 * - Zero overhead on ordinary works: when no valid footnote definitions exist,
 *   `extractLiteraryFootnotes()` returns empty footnotes and leaves all blocks intact.
 * - Strict XSS/URL hygiene: inline URLs inside footnote bodies are parsed into
 *   structured text/link segments and restricted to `http:` / `https:` schemes.
 * - Author diagnostics: reports orphan references (used in body, missing definition)
 *   and unused definitions (defined, never referenced in body).
 * - Multi-reference support: a single footnote referenced multiple times gets
 *   stable back-reference anchors (`fn-ref-1-1`, `fn-ref-1-2`, ...).
 */

import type { ArticleContentBlock } from "../content.ts";
import { blockInlineRuns, blockItemInlines, inlineSegments } from "../content-inline.ts";

export type FootnoteTextSegment =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "link"; readonly label: string; readonly href: string };

export interface ResolvedFootnote {
  /** 1-based canonical display number in order of first appearance. */
  readonly number: number;
  /** Normalized identifier (e.g. `1`, `note-a`, `注1`). */
  readonly key: string;
  /** Stable DOM anchor ID (`fn-1`, `fn-2`, ...). */
  readonly anchorId: string;
  /** Raw plain-text footnote body. */
  readonly text: string;
  /** Safe parsed inline text/link segments for rendering. */
  readonly segments: readonly FootnoteTextSegment[];
  /** DOM IDs of every inline reference marker pointing to this footnote. */
  readonly refIds: readonly string[];
  /** Block IDs where this footnote was referenced (for margin sidenotes). */
  readonly referencedInBlockIds: readonly string[];
}

export interface FootnoteInlineToken {
  readonly kind: "text" | "ref";
  readonly value: string;
  readonly footnoteNumber?: number;
  readonly footnoteAnchorId?: string;
  readonly refAnchorId?: string;
}

export interface FootnoteDiagnostic {
  readonly code: "orphan_reference" | "unused_definition" | "duplicate_definition";
  readonly key: string;
  readonly blockId: string;
}

export interface ExtractedFootnotesDocument {
  /** Body blocks with pure footnote-definition paragraphs removed. */
  readonly bodyBlocks: readonly ArticleContentBlock[];
  /** Ordered resolved footnotes (1..N). */
  readonly footnotes: readonly ResolvedFootnote[];
  /** Map from body block ID -> footnotes referenced inside that block (for sidenotes). */
  readonly sidenotesByBlockId: Readonly<Record<string, readonly ResolvedFootnote[]>>;
  /** Diagnostics for author proofreading / editorial preflight. */
  readonly diagnostics: readonly FootnoteDiagnostic[];
}

/** Matches a standalone paragraph defining a footnote: `[^key]: text` or `[注1]：text`. */
const DEFINITION_LINE_RE = /^\s*(?:\[\^([A-Za-z0-9_-]{1,32})\]|\[[注註]([A-Za-z0-9_-]{1,24})\])\s*[:：]\s*(.+)$/s;

/** Matches inline footnote references inside body text: `[^key]` or `[注1]` / `[註1]`. */
const INLINE_REF_RE = /\[\^([A-Za-z0-9_-]{1,32})\]|\[[注註]([A-Za-z0-9_-]{1,24})\]/g;

/** Matches safe Markdown-style links `[label](url)` or bare `https://...` URLs inside footnote text. */
const FOOTNOTE_LINK_RE = /\[([^\]]{1,120})\]\(([^)\s]{1,500})\)|(https?:\/\/[^\s<>()[\]"'，。；：、]+)/g;

function normalizeKey(latinKey: string | undefined, cjkKey: string | undefined): string {
  if (latinKey) return latinKey.trim().toLowerCase();
  return `zh-${(cjkKey ?? "").trim().toLowerCase()}`;
}

export function sanitizeFootnoteHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/** Parses a footnote body string into safe text and http(s) link segments. */
export function parseFootnoteSegments(raw: string): FootnoteTextSegment[] {
  const segments: FootnoteTextSegment[] = [];
  let cursor = 0;
  FOOTNOTE_LINK_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = FOOTNOTE_LINK_RE.exec(raw)) !== null) {
    const start = match.index;
    if (start > cursor) {
      segments.push({ kind: "text", value: raw.slice(cursor, start) });
    }
    const mdLabel = match[1];
    const mdUrl = match[2];
    const bareUrl = match[3];
    const candidateHref = mdUrl ?? bareUrl ?? "";
    const safeHref = sanitizeFootnoteHref(candidateHref);

    if (safeHref) {
      segments.push({
        kind: "link",
        label: mdLabel ?? safeHref,
        href: safeHref,
      });
    } else {
      // Neutralize unsafe schemes (e.g. javascript:, data:) as inert plain text.
      segments.push({
        kind: "text",
        value: mdLabel ?? match[0],
      });
    }
    cursor = start + match[0].length;
  }

  if (cursor < raw.length) {
    segments.push({ kind: "text", value: raw.slice(cursor) });
  }
  return segments;
}

/**
 * Splits a plain-text paragraph into text runs and resolved footnote reference
 * tokens so renderers can emit accessible superscripts + jump links.
 */
export function tokenizeTextWithFootnotes(
  text: string,
  numberByKey: ReadonlyMap<string, number>,
  refCounterByNumber: Map<number, number>,
): FootnoteInlineToken[] {
  const tokens: FootnoteInlineToken[] = [];
  let cursor = 0;
  INLINE_REF_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INLINE_REF_RE.exec(text)) !== null) {
    const key = normalizeKey(match[1], match[2]);
    const num = numberByKey.get(key);
    if (!num) continue;

    if (match.index > cursor) {
      tokens.push({ kind: "text", value: text.slice(cursor, match.index) });
    }
    const occurrence = (refCounterByNumber.get(num) ?? 0) + 1;
    refCounterByNumber.set(num, occurrence);
    tokens.push({
      kind: "ref",
      value: `[${num}]`,
      footnoteNumber: num,
      footnoteAnchorId: `fn-${num}`,
      refAnchorId: `fn-ref-${num}-${occurrence}`,
    });
    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) {
    tokens.push({ kind: "text", value: text.slice(cursor) });
  }
  return tokens;
}

/**
 * Builds the canonical `key -> 1..N` lookup map from resolved footnotes.
 * Set `referencedOnly: true` when an output format (such as Markdown) must
 * omit unused definitions that have zero inline references.
 */
export function buildFootnoteNumberMap(
  footnotes: readonly ResolvedFootnote[],
  options: { readonly referencedOnly?: boolean } = {},
): Map<string, number> {
  const map = new Map<string, number>();
  for (const fn of footnotes) {
    if (options.referencedOnly && fn.refIds.length === 0) continue;
    map.set(fn.key, fn.number);
  }
  return map;
}

/**
 * Rewrites resolved inline footnote markers (`[^key]`, `[注1]`, `[註1]`) into
 * canonical Markdown `[^N]` syntax using the shared canonical number map.
 */
export function rewriteTextFootnotesToMarkdown(
  text: string,
  numberByKey: ReadonlyMap<string, number>,
): string {
  if (numberByKey.size === 0 || !text) return text;
  const tokens = tokenizeTextWithFootnotes(text, numberByKey, new Map<number, number>());
  return tokens
    .map((tok) => (tok.kind === "ref" && tok.footnoteNumber ? `[^${tok.footnoteNumber}]` : tok.value))
    .join("");
}

/**
 * Extracts text slices eligible for footnote resolution from any Content Contract v1 block.
 * Mirrors `<InlineRuns>` rules: inline `link` segments and `code`-marked runs are skipped so
 * renderers never emit nested `<a>` tags or mutate inline code literals, and `refIds` stay
 * 1-to-1 with rendered DOM anchors.
 */
export function extractEligibleFootnoteTexts(block: ArticleContentBlock): string[] {
  switch (block.type) {
    case "paragraph":
    case "heading":
    case "quote": {
      const runs = blockInlineRuns(block.inlines);
      if (runs.length === 0) return [block.text];
      return inlineSegments(runs)
        .filter((seg) => seg.kind === "text" && !seg.marks.includes("code"))
        .map((seg) => seg.text);
    }
    case "list": {
      const itemRuns = blockItemInlines(block.itemInlines);
      const texts: string[] = [];
      for (let i = 0; i < block.items.length; i += 1) {
        const runs = itemRuns[i] ?? [];
        if (runs.length === 0) {
          texts.push(block.items[i] ?? "");
        } else {
          for (const seg of inlineSegments(runs)) {
            if (seg.kind === "text" && !seg.marks.includes("code")) {
              texts.push(seg.text);
            }
          }
        }
      }
      return texts;
    }
    case "image":
      return block.caption ? [block.caption] : [];
    case "code":
      return [];
  }
}

/**
 * Extracts, numbers, validates, and indexes literary footnotes from Content Contract v1 blocks.
 */
export function extractLiteraryFootnotes(
  blocks: readonly ArticleContentBlock[],
): ExtractedFootnotesDocument {
  const definitions = new Map<string, { text: string; blockId: string }>();
  const definitionBlockIds = new Set<string>();
  const diagnostics: FootnoteDiagnostic[] = [];

  // Pass 1: discover footnote definition paragraphs.
  for (const block of blocks) {
    if (block.type !== "paragraph") continue;
    const match = DEFINITION_LINE_RE.exec(block.text);
    if (!match) continue;
    const key = normalizeKey(match[1], match[2]);
    const bodyText = (match[3] ?? "").trim();
    if (!bodyText) continue;

    if (definitions.has(key)) {
      diagnostics.push({
        code: "duplicate_definition",
        key,
        blockId: block.id,
      });
      definitionBlockIds.add(block.id);
      continue;
    }
    definitions.set(key, { text: bodyText, blockId: block.id });
    definitionBlockIds.add(block.id);
  }

  // Fast path: if no definitions exist, still check for orphan references for author diagnostics.
  if (definitions.size === 0) {
    for (const block of blocks) {
      if (block.type === "code") continue;
      for (const text of extractEligibleFootnoteTexts(block)) {
        INLINE_REF_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = INLINE_REF_RE.exec(text)) !== null) {
          diagnostics.push({
            code: "orphan_reference",
            key: normalizeKey(m[1], m[2]),
            blockId: block.id,
          });
        }
      }
    }
    return {
      bodyBlocks: blocks,
      footnotes: [],
      sidenotesByBlockId: {},
      diagnostics,
    };
  }

  const bodyBlocks = blocks.filter((b) => !definitionBlockIds.has(b.id));

  // Pass 2: walk body blocks in reading order to assign canonical 1..N numbering.
  const orderKeys: string[] = [];
  const keyToNumber = new Map<string, number>();
  const keyToRefIds = new Map<string, string[]>();
  const keyToBlockIds = new Map<string, string[]>();

  for (const block of bodyBlocks) {
    if (block.type === "code") continue;
    for (const text of extractEligibleFootnoteTexts(block)) {
      INLINE_REF_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = INLINE_REF_RE.exec(text)) !== null) {
        const key = normalizeKey(m[1], m[2]);
        if (!definitions.has(key)) {
          diagnostics.push({
            code: "orphan_reference",
            key,
            blockId: block.id,
          });
          continue;
        }
        let num = keyToNumber.get(key);
        if (!num) {
          orderKeys.push(key);
          num = orderKeys.length;
          keyToNumber.set(key, num);
          keyToRefIds.set(key, []);
          keyToBlockIds.set(key, []);
        }
        const refs = keyToRefIds.get(key)!;
        refs.push(`fn-ref-${num}-${refs.length + 1}`);
        const blockIds = keyToBlockIds.get(key)!;
        if (!blockIds.includes(block.id)) {
          blockIds.push(block.id);
        }
      }
    }
  }

  // Record unused definitions in diagnostics and append them cleanly after referenced notes.
  for (const [key, def] of definitions.entries()) {
    if (!keyToNumber.has(key)) {
      diagnostics.push({
        code: "unused_definition",
        key,
        blockId: def.blockId,
      });
      orderKeys.push(key);
      keyToNumber.set(key, orderKeys.length);
      keyToRefIds.set(key, []);
      keyToBlockIds.set(key, []);
    }
  }

  const footnotes: ResolvedFootnote[] = orderKeys.map((key, idx) => {
    const number = idx + 1;
    const def = definitions.get(key)!;
    return {
      number,
      key,
      anchorId: `fn-${number}`,
      text: def.text,
      segments: parseFootnoteSegments(def.text),
      refIds: keyToRefIds.get(key) ?? [],
      referencedInBlockIds: keyToBlockIds.get(key) ?? [],
    };
  });

  const sidenotesByBlockId: Record<string, ResolvedFootnote[]> = {};
  for (const note of footnotes) {
    for (const blockId of note.referencedInBlockIds) {
      const bucket = sidenotesByBlockId[blockId];
      if (bucket) bucket.push(note);
      else sidenotesByBlockId[blockId] = [note];
    }
  }

  return {
    bodyBlocks,
    footnotes,
    sidenotesByBlockId,
    diagnostics,
  };
}
