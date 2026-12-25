/**
 * Bilingual Literary Style & Typography Linter.
 *
 * Audits Chinese (`zh-CN`) and English (`en`) manuscripts against house-style
 * presets (`nowave-literary`, `academic-essay`, `poetry-verse`,
 * `translation-strict`) and generates deterministic, non-overlapping safe
 * auto-fix patches.
 */

import type { Locale } from "../content.ts";

export type StylePresetId =
  | "nowave-literary"
  | "academic-essay"
  | "poetry-verse"
  | "translation-strict";

export type StyleIssueSeverity = "error" | "warning" | "suggestion";

export type StyleRuleId =
  | "INVISIBLE_CHAR"
  | "CJK_HALFWIDTH_PUNCT"
  | "CJK_ELLIPSIS"
  | "CJK_STRAIGHT_QUOTES"
  | "CJK_LATIN_SPACING"
  | "BREATHLESS_SENTENCE"
  | "HEADING_LEVEL_SKIP"
  | "UNSAFE_LINK_SCHEME"
  | "MISSING_IMAGE_ALT"
  | "EN_DOUBLE_SPACE"
  | "EN_PASSIVE_VOICE"
  | "TRAILING_WHITESPACE";

export interface StyleFixRange {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export interface StyleDiagnostic {
  readonly ruleId: StyleRuleId;
  readonly severity: StyleIssueSeverity;
  readonly line: number; // 1-based
  readonly column: number; // 1-based
  readonly start: number;
  readonly end: number;
  readonly excerpt: string;
  readonly message: string;
  readonly fix?: StyleFixRange;
}

export interface StyleLintReport {
  readonly locale: Locale;
  readonly preset: StylePresetId;
  readonly score: number; // 0..100
  readonly errorCount: number;
  readonly warningCount: number;
  readonly suggestionCount: number;
  readonly autoFixableCount: number;
  readonly diagnostics: readonly StyleDiagnostic[];
}

interface PresetThresholds {
  readonly maxSentenceCharsZh: number;
  readonly maxSentenceWordsEn: number;
  readonly enforceCjkLatinSpacing: boolean;
  readonly checkPassiveVoice: boolean;
}

const PRESET_CONFIG: Record<StylePresetId, PresetThresholds> = {
  "nowave-literary": {
    maxSentenceCharsZh: 110,
    maxSentenceWordsEn: 48,
    enforceCjkLatinSpacing: true,
    checkPassiveVoice: false,
  },
  "academic-essay": {
    maxSentenceCharsZh: 90,
    maxSentenceWordsEn: 38,
    enforceCjkLatinSpacing: true,
    checkPassiveVoice: true,
  },
  "poetry-verse": {
    maxSentenceCharsZh: 240,
    maxSentenceWordsEn: 120,
    enforceCjkLatinSpacing: false,
    checkPassiveVoice: false,
  },
  "translation-strict": {
    maxSentenceCharsZh: 95,
    maxSentenceWordsEn: 42,
    enforceCjkLatinSpacing: true,
    checkPassiveVoice: true,
  },
};

function computeLineIndex(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineCol(
  lineStarts: readonly number[],
  offset: number,
): { readonly line: number; readonly column: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIdx = Math.max(0, hi);
  return {
    line: lineIdx + 1,
    column: offset - lineStarts[lineIdx]! + 1,
  };
}

function makeExcerpt(text: string, start: number, end: number): string {
  const lo = Math.max(0, start - 12);
  const hi = Math.min(text.length, end + 12);
  return text.slice(lo, hi).replace(/\r?\n/g, " ");
}

const HALFWIDTH_TO_FULLWIDTH: Record<string, string> = {
  ",": "，",
  "!": "！",
  "?": "？",
  ";": "；",
  ":": "：",
};

const INVISIBLE_CHAR_RE = /[\u200B-\u200D\uFEFF\u00AD]/g;
const MARKDOWN_LINK_RE = /\[([^\]]*)\]\(([^)\s]+)\)/g;
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const HEADING_RE = /^(#{1,6})\s+/gm;
const CJK_HALFWIDTH_PUNCT_RE =
  /([\u4e00-\u9fff”」"）》])([,!?;:])([\u4e00-\u9fff\s]|$)/g;
const CJK_ELLIPSIS_RE = /([\u4e00-\u9fff])(\.{3,})/g;
const CJK_STRAIGHT_QUOTE_RE = /"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g;
const CJK_LATIN_MISSING_SPACE_RE =
  /([\u4e00-\u9fff])([A-Za-z0-9])|([A-Za-z0-9])([\u4e00-\u9fff])/g;
const EN_DOUBLE_SPACE_RE = /([A-Za-z0-9,.;:!?]) {2,}([A-Za-z0-9])/g;
const EN_PASSIVE_RE =
  /\b(is|are|was|were|been|being|be)\s+([a-z]+ed|written|spoken|taken|given|made|seen|shown|built)\b/gi;
const TRAILING_WS_RE = /[ \t]+$/gm;

/** Audits a manuscript string and returns structured diagnostics with optional auto-fixes. */
export function lintLiteraryManuscript(
  text: string,
  options: { readonly locale: Locale; readonly preset?: StylePresetId },
): StyleLintReport {
  const preset: StylePresetId = options.preset ?? "nowave-literary";
  const cfg = PRESET_CONFIG[preset];
  const lineStarts = computeLineIndex(text);
  const diagnostics: StyleDiagnostic[] = [];

  const pushDiag = (
    ruleId: StyleRuleId,
    severity: StyleIssueSeverity,
    start: number,
    end: number,
    message: string,
    fix?: StyleFixRange,
  ) => {
    const pos = offsetToLineCol(lineStarts, start);
    diagnostics.push({
      ruleId,
      severity,
      line: pos.line,
      column: pos.column,
      start,
      end,
      excerpt: makeExcerpt(text, start, end),
      message,
      fix,
    });
  };

  // 1. Invisible characters (zero-width space, BOM mid-text, soft hyphen)
  for (const m of text.matchAll(INVISIBLE_CHAR_RE)) {
    const start = m.index ?? 0;
    pushDiag(
      "INVISIBLE_CHAR",
      "warning",
      start,
      start + m[0].length,
      "Unexpected invisible Unicode character detected.",
      { start, end: start + m[0].length, replacement: "" },
    );
  }

  // 2. Trailing whitespace
  for (const m of text.matchAll(TRAILING_WS_RE)) {
    const start = m.index ?? 0;
    pushDiag(
      "TRAILING_WHITESPACE",
      "suggestion",
      start,
      start + m[0].length,
      "Trailing spaces at end of line.",
      { start, end: start + m[0].length, replacement: "" },
    );
  }

  // 3. Heading hierarchy skips (e.g. H1 -> H3)
  let prevHeadingLevel = 0;
  for (const m of text.matchAll(HEADING_RE)) {
    const level = m[1]!.length;
    const start = m.index ?? 0;
    if (prevHeadingLevel > 0 && level > prevHeadingLevel + 1) {
      pushDiag(
        "HEADING_LEVEL_SKIP",
        "warning",
        start,
        start + m[0].length,
        `Heading level jumped from H${prevHeadingLevel} to H${level}.`,
      );
    }
    prevHeadingLevel = level;
  }

  // 4. Unsafe Markdown links (javascript:, data:, vbscript:)
  for (const m of text.matchAll(MARKDOWN_LINK_RE)) {
    const href = m[2]!.trim().toLowerCase();
    if (
      href.startsWith("javascript:") ||
      href.startsWith("data:") ||
      href.startsWith("vbscript:")
    ) {
      const start = m.index ?? 0;
      pushDiag(
        "UNSAFE_LINK_SCHEME",
        "error",
        start,
        start + m[0].length,
        `Unsafe URL scheme in link target "${m[2]}".`,
      );
    }
  }

  // 5. Missing alt text on Markdown images
  for (const m of text.matchAll(MARKDOWN_IMAGE_RE)) {
    if (m[1]!.trim().length === 0) {
      const start = m.index ?? 0;
      pushDiag(
        "MISSING_IMAGE_ALT",
        "warning",
        start,
        start + m[0].length,
        "Image is missing descriptive alt text for screen readers.",
      );
    }
  }

  // 6. Chinese typography rules
  if (options.locale === "zh-CN") {
    for (const m of text.matchAll(CJK_HALFWIDTH_PUNCT_RE)) {
      const punctOffset = (m.index ?? 0) + m[1]!.length;
      const replacement = HALFWIDTH_TO_FULLWIDTH[m[2]!];
      if (replacement) {
        pushDiag(
          "CJK_HALFWIDTH_PUNCT",
          "warning",
          punctOffset,
          punctOffset + 1,
          `Half-width "${m[2]}" after Chinese character; prefer full-width "${replacement}".`,
          { start: punctOffset, end: punctOffset + 1, replacement },
        );
      }
    }

    for (const m of text.matchAll(CJK_ELLIPSIS_RE)) {
      const dotsStart = (m.index ?? 0) + m[1]!.length;
      const dotsEnd = dotsStart + m[2]!.length;
      pushDiag(
        "CJK_ELLIPSIS",
        "suggestion",
        dotsStart,
        dotsEnd,
        'Use standard Chinese six-dot ellipsis "……" instead of ASCII dots.',
        { start: dotsStart, end: dotsEnd, replacement: "……" },
      );
    }

    for (const m of text.matchAll(CJK_STRAIGHT_QUOTE_RE)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      pushDiag(
        "CJK_STRAIGHT_QUOTES",
        "suggestion",
        start,
        end,
        'Prefer corner brackets 「…」 or typographic quotes “…” around Chinese prose.',
        { start, end, replacement: `「${m[1]}」` },
      );
    }

    if (cfg.enforceCjkLatinSpacing) {
      for (const m of text.matchAll(CJK_LATIN_MISSING_SPACE_RE)) {
        const start = m.index ?? 0;
        const left = m[1] ?? m[3] ?? "";
        const right = m[2] ?? m[4] ?? "";
        pushDiag(
          "CJK_LATIN_SPACING",
          "suggestion",
          start,
          start + 2,
          "Add a space between Chinese characters and Latin letters/digits for cleaner visual rhythm.",
          { start, end: start + 2, replacement: `${left} ${right}` },
        );
      }
    }

    // Breathless Chinese sentence check
    const sentenceRe = /[^。！？\n]+[。！？]?/g;
    for (const m of text.matchAll(sentenceRe)) {
      const trimmed = m[0].trim();
      if (trimmed.length > cfg.maxSentenceCharsZh) {
        const start = m.index ?? 0;
        pushDiag(
          "BREATHLESS_SENTENCE",
          "suggestion",
          start,
          start + m[0].length,
          `Long sentence (${trimmed.length} chars exceeds ${cfg.maxSentenceCharsZh}); consider adding a rhythmic pause.`,
        );
      }
    }
  } else {
    // English rules
    for (const m of text.matchAll(EN_DOUBLE_SPACE_RE)) {
      const spaceStart = (m.index ?? 0) + m[1]!.length;
      const spaceEnd = (m.index ?? 0) + m[0].length - m[2]!.length;
      pushDiag(
        "EN_DOUBLE_SPACE",
        "suggestion",
        spaceStart,
        spaceEnd,
        "Multiple consecutive spaces between words.",
        { start: spaceStart, end: spaceEnd, replacement: " " },
      );
    }

    if (cfg.checkPassiveVoice) {
      for (const m of text.matchAll(EN_PASSIVE_RE)) {
        const start = m.index ?? 0;
        pushDiag(
          "EN_PASSIVE_VOICE",
          "suggestion",
          start,
          start + m[0].length,
          `Possible passive construction ("${m[0]}"); consider active phrasing if appropriate.`,
        );
      }
    }

    const enSentenceRe = /[^.!?\n]+[.!?]?/g;
    for (const m of text.matchAll(enSentenceRe)) {
      const words = m[0]
        .trim()
        .split(/\s+/)
        .filter((w) => w.length > 0);
      if (words.length > cfg.maxSentenceWordsEn) {
        const start = m.index ?? 0;
        pushDiag(
          "BREATHLESS_SENTENCE",
          "suggestion",
          start,
          start + m[0].length,
          `Long sentence (${words.length} words exceeds ${cfg.maxSentenceWordsEn}); consider tightening cadence.`,
        );
      }
    }
  }

  diagnostics.sort((a, b) => a.start - b.start || a.end - b.end);

  let errorCount = 0;
  let warningCount = 0;
  let suggestionCount = 0;
  let autoFixableCount = 0;
  for (const diag of diagnostics) {
    if (diag.severity === "error") errorCount += 1;
    else if (diag.severity === "warning") warningCount += 1;
    else suggestionCount += 1;
    if (diag.fix) autoFixableCount += 1;
  }

  const penalty = errorCount * 20 + warningCount * 6 + suggestionCount * 2;
  const score = Math.max(0, Math.min(100, 100 - penalty));

  return {
    locale: options.locale,
    preset,
    score,
    errorCount,
    warningCount,
    suggestionCount,
    autoFixableCount,
    diagnostics,
  };
}

/**
 * Applies all non-overlapping auto-fixes from a StyleLintReport deterministically.
 */
export function applyStyleAutoFixes(
  text: string,
  diagnostics: readonly StyleDiagnostic[],
): { readonly text: string; readonly appliedCount: number } {
  const fixes = diagnostics
    .map((d) => d.fix)
    .filter((f): f is StyleFixRange => f !== undefined)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const nonOverlapping: StyleFixRange[] = [];
  let lastEnd = -1;
  for (const fix of fixes) {
    if (fix.start < 0 || fix.end > text.length || fix.start > fix.end) {
      continue;
    }
    if (fix.start < lastEnd) continue;
    nonOverlapping.push(fix);
    lastEnd = fix.end;
  }

  let result = text;
  for (let i = nonOverlapping.length - 1; i >= 0; i -= 1) {
    const fix = nonOverlapping[i]!;
    result =
      result.slice(0, fix.start) + fix.replacement + result.slice(fix.end);
  }

  return {
    text: result,
    appliedCount: nonOverlapping.length,
  };
}
