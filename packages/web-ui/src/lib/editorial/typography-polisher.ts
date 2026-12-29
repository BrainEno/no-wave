/**
 * Token-aware CJK / English literary typography polisher.
 *
 * Strictly protects URLs, email addresses, inline code spans, Markdown links,
 * version numbers, ISO dates, and numeric decimals from accidental rewriting.
 * Returns both the polished text and a granular, reviewable list of changes so
 * writers can inspect diffs and apply all or selected fixes with full undo safety.
 */

export type TypographyRuleId =
  | "panguSpacing"
  | "cjkPunctuation"
  | "cjkEllipsis"
  | "cjkEmDash"
  | "smartQuotes"
  | "collapseSpaces"
  | "trimParagraphEdges"
  | "fullwidthAlnum";

export type QuoteStyle = "curly" | "corner";

export interface TypographyPolisherOptions {
  readonly rules?: Readonly<Partial<Record<TypographyRuleId, boolean>>>;
  readonly quoteStyle?: QuoteStyle;
  readonly preserveLeadingIndent?: boolean;
}

export interface TypographyChange {
  readonly id: string;
  readonly ruleId: TypographyRuleId;
  readonly paragraphIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly before: string;
  readonly after: string;
  readonly context: string;
}

export interface TypographyPolishReport {
  readonly originalText: string;
  readonly polishedText: string;
  readonly changes: readonly TypographyChange[];
  readonly totalChanges: number;
  readonly ruleCounts: Readonly<Record<TypographyRuleId, number>>;
  readonly protectedSpansCount: number;
}

export const ALL_TYPOGRAPHY_RULES: readonly TypographyRuleId[] = [
  "panguSpacing",
  "cjkPunctuation",
  "cjkEllipsis",
  "cjkEmDash",
  "smartQuotes",
  "collapseSpaces",
  "trimParagraphEdges",
  "fullwidthAlnum",
];

export const DEFAULT_TYPOGRAPHY_RULES: Readonly<
  Record<TypographyRuleId, boolean>
> = {
  panguSpacing: true,
  cjkPunctuation: true,
  cjkEllipsis: true,
  cjkEmDash: true,
  smartQuotes: true,
  collapseSpaces: true,
  trimParagraphEdges: true,
  fullwidthAlnum: true,
};

interface TextSegment {
  readonly text: string;
  readonly protected: boolean;
  readonly start: number;
}

const CJK_CHAR = "\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff";
const CJK_RE = new RegExp(`[${CJK_CHAR}]`);

// Protected tokens: inline code, Markdown links, URLs, emails, ISO dates, semver/decimals
const PROTECTED_TOKEN_RE =
  /(`[^`\n]+`|\[[^\]]+\]\([^)\s]+\)|https?:\/\/[^\s<>()]+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|\b\d{4}-\d{2}-\d{2}\b|\bv?\d+(?:\.\d+)+\b)/g;

/**
 * Splits a paragraph into unprotected prose spans and protected literal spans.
 */
export function segmentProtectedSpans(paragraph: string): {
  readonly segments: readonly TextSegment[];
  readonly protectedCount: number;
} {
  if (!paragraph) return { segments: [], protectedCount: 0 };
  const segments: TextSegment[] = [];
  let lastIndex = 0;
  let protectedCount = 0;

  PROTECTED_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROTECTED_TOKEN_RE.exec(paragraph)) !== null) {
    const start = match.index;
    const token = match[0];
    if (start > lastIndex) {
      segments.push({
        text: paragraph.slice(lastIndex, start),
        protected: false,
        start: lastIndex,
      });
    }
    segments.push({
      text: token,
      protected: true,
      start,
    });
    protectedCount += 1;
    lastIndex = start + token.length;
  }

  if (lastIndex < paragraph.length) {
    segments.push({
      text: paragraph.slice(lastIndex),
      protected: false,
      start: lastIndex,
    });
  }

  return { segments, protectedCount };
}

function buildContextSnippet(text: string, start: number, end: number): string {
  const before = text.slice(Math.max(0, start - 12), start);
  const target = text.slice(start, end);
  const after = text.slice(end, Math.min(text.length, end + 12));
  const prefix = start > 12 ? "…" : "";
  const suffix = end + 12 < text.length ? "…" : "";
  return `${prefix}${before}[${target}]${after}${suffix}`;
}

function replaceWithAudit(
  text: string,
  regex: RegExp,
  replacer: (...args: string[]) => string,
  ruleId: TypographyRuleId,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  return text.replace(regex, (...args) => {
    const fullMatch = args[0] ?? "";
    const offset =
      typeof args[args.length - 2] === "number"
        ? (args[args.length - 2] as unknown as number)
        : 0;
    const replacement = replacer(...args.slice(0, -2));
    if (replacement !== fullMatch) {
      changeSeq.value += 1;
      changes.push({
        id: `typo-${paragraphIndex}-${changeSeq.value}`,
        ruleId,
        paragraphIndex,
        startOffset: baseOffset + offset,
        endOffset: baseOffset + offset + fullMatch.length,
        before: fullMatch,
        after: replacement,
        context: buildContextSnippet(text, offset, offset + fullMatch.length),
      });
    }
    return replacement;
  });
}

function normalizeFullwidthAlnum(
  text: string,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  return replaceWithAudit(
    text,
    /[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]+/g,
    (match) => {
      let out = "";
      for (let i = 0; i < match.length; i++) {
        out += String.fromCharCode(match.charCodeAt(i) - 0xfee0);
      }
      return out;
    },
    "fullwidthAlnum",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
}

function normalizeCjkEllipsis(
  text: string,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  const re = new RegExp(
    `([${CJK_CHAR}，。！？、；：])(?:\\.{3,6}|。{3,6})`,
    "g",
  );
  return replaceWithAudit(
    text,
    re,
    (_full, lead) => `${lead}……`,
    "cjkEllipsis",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
}

function normalizeCjkEmDash(
  text: string,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  const re = new RegExp(
    `([${CJK_CHAR}])[ \\t]*-{2,3}[ \\t]*([${CJK_CHAR}])`,
    "g",
  );
  return replaceWithAudit(
    text,
    re,
    (_full, left, right) => `${left}——${right}`,
    "cjkEmDash",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
}

const HALF_TO_FULL_PUNCT: Readonly<Record<string, string>> = {
  ",": "，",
  ";": "；",
  ":": "：",
  "!": "！",
  "?": "？",
};

function normalizeCjkPunctuation(
  text: string,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  let out = replaceWithAudit(
    text,
    new RegExp(`([${CJK_CHAR}])([,;:!?])`, "g"),
    (_full, lead, punct) => `${lead}${HALF_TO_FULL_PUNCT[punct] ?? punct}`,
    "cjkPunctuation",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );

  // Convert half-width parentheses wrapping CJK content into full-width
  out = replaceWithAudit(
    out,
    new RegExp(`\\(([^()\\n]*[${CJK_CHAR}][^()\\n]*)\\)`, "g"),
    (_full, inner) => `（${inner}）`,
    "cjkPunctuation",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );

  return out;
}

function normalizeSmartQuotes(
  text: string,
  quoteStyle: QuoteStyle,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  const open = quoteStyle === "corner" ? "「" : "“";
  const close = quoteStyle === "corner" ? "」" : "”";
  const re = new RegExp(`"([^"\\n]*[${CJK_CHAR}][^"\\n]*)"`, "g");
  return replaceWithAudit(
    text,
    re,
    (_full, inner) => `${open}${inner}${close}`,
    "smartQuotes",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
}

function applyPanguSpacing(
  text: string,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  let out = replaceWithAudit(
    text,
    new RegExp(`([${CJK_CHAR}])([A-Za-z0-9])`, "g"),
    (_full, left, right) => `${left} ${right}`,
    "panguSpacing",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
  out = replaceWithAudit(
    out,
    new RegExp(`([A-Za-z0-9])([${CJK_CHAR}])`, "g"),
    (_full, left, right) => `${left} ${right}`,
    "panguSpacing",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
  return out;
}

function normalizeSpaces(
  text: string,
  paragraphIndex: number,
  baseOffset: number,
  changes: TypographyChange[],
  changeSeq: { value: number },
): string {
  // Remove spaces immediately before or after full-width CJK punctuation
  let out = replaceWithAudit(
    text,
    /[ \t]+([，。！？；：、）】」』”])/g,
    (_full, punct) => punct,
    "collapseSpaces",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
  out = replaceWithAudit(
    out,
    /([（【「『“])[ \t]+/g,
    (_full, punct) => punct,
    "collapseSpaces",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
  // Collapse multiple horizontal spaces inside prose
  out = replaceWithAudit(
    out,
    /([^\s])[ \t]{2,}([^\s])/g,
    (_full, left, right) => `${left} ${right}`,
    "collapseSpaces",
    paragraphIndex,
    baseOffset,
    changes,
    changeSeq,
  );
  return out;
}

/**
 * Analyzes and polishes a single paragraph (or multi-paragraph plain text)
 * according to the enabled rules.
 */
export function polishLiteraryTypography(
  input: string,
  options: TypographyPolisherOptions = {},
): TypographyPolishReport {
  const rules: Record<TypographyRuleId, boolean> = {
    ...DEFAULT_TYPOGRAPHY_RULES,
    ...(options.rules ?? {}),
  };
  const quoteStyle: QuoteStyle = options.quoteStyle ?? "curly";
  const preserveLeadingIndent = options.preserveLeadingIndent ?? false;

  const ruleCounts: Record<TypographyRuleId, number> = {
    panguSpacing: 0,
    cjkPunctuation: 0,
    cjkEllipsis: 0,
    cjkEmDash: 0,
    smartQuotes: 0,
    collapseSpaces: 0,
    trimParagraphEdges: 0,
    fullwidthAlnum: 0,
  };

  if (!input) {
    return {
      originalText: "",
      polishedText: "",
      changes: [],
      totalChanges: 0,
      ruleCounts,
      protectedSpansCount: 0,
    };
  }

  const paragraphs = input.split("\n");
  const polishedParagraphs: string[] = [];
  const changes: TypographyChange[] = [];
  const changeSeq = { value: 0 };
  let protectedSpansCount = 0;

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const rawParagraph = paragraphs[pIdx] ?? "";
    const { segments, protectedCount } = segmentProtectedSpans(rawParagraph);
    protectedSpansCount += protectedCount;

    let built = "";
    for (const seg of segments) {
      if (seg.protected) {
        built += seg.text;
        continue;
      }
      let next = seg.text;
      if (rules.fullwidthAlnum) {
        next = normalizeFullwidthAlnum(
          next,
          pIdx,
          seg.start,
          changes,
          changeSeq,
        );
      }
      if (rules.cjkEllipsis) {
        next = normalizeCjkEllipsis(next, pIdx, seg.start, changes, changeSeq);
      }
      if (rules.cjkEmDash) {
        next = normalizeCjkEmDash(next, pIdx, seg.start, changes, changeSeq);
      }
      if (rules.cjkPunctuation) {
        next = normalizeCjkPunctuation(
          next,
          pIdx,
          seg.start,
          changes,
          changeSeq,
        );
      }
      if (rules.smartQuotes) {
        next = normalizeSmartQuotes(
          next,
          quoteStyle,
          pIdx,
          seg.start,
          changes,
          changeSeq,
        );
      }
      if (rules.panguSpacing) {
        next = applyPanguSpacing(next, pIdx, seg.start, changes, changeSeq);
      }
      if (rules.collapseSpaces) {
        next = normalizeSpaces(next, pIdx, seg.start, changes, changeSeq);
      }
      built += next;
    }

    if (rules.trimParagraphEdges && built.length > 0) {
      const trimmedRight = built.replace(/[ \t]+$/, "");
      if (trimmedRight !== built) {
        changeSeq.value += 1;
        changes.push({
          id: `typo-${pIdx}-${changeSeq.value}`,
          ruleId: "trimParagraphEdges",
          paragraphIndex: pIdx,
          startOffset: trimmedRight.length,
          endOffset: built.length,
          before: built.slice(trimmedRight.length),
          after: "",
          context: buildContextSnippet(
            built,
            trimmedRight.length,
            built.length,
          ),
        });
        built = trimmedRight;
      }

      if (!preserveLeadingIndent && !CJK_RE.test("") && /^[ \t]+/.test(built)) {
        const leadingMatch = built.match(/^[ \t]+/);
        if (leadingMatch) {
          const lead = leadingMatch[0];
          changeSeq.value += 1;
          changes.push({
            id: `typo-${pIdx}-${changeSeq.value}`,
            ruleId: "trimParagraphEdges",
            paragraphIndex: pIdx,
            startOffset: 0,
            endOffset: lead.length,
            before: lead,
            after: "",
            context: buildContextSnippet(built, 0, lead.length),
          });
          built = built.slice(lead.length);
        }
      }
    }

    polishedParagraphs.push(built);
  }

  for (const ch of changes) {
    ruleCounts[ch.ruleId] += 1;
  }

  return {
    originalText: input,
    polishedText: polishedParagraphs.join("\n"),
    changes,
    totalChanges: changes.length,
    ruleCounts,
    protectedSpansCount,
  };
}

/**
 * Re-runs the polisher with only the rules corresponding to `enabledRules` so
 * selective rule application is always deterministic and conflict-free.
 */
export function polishWithSelectedRules(
  input: string,
  enabledRules: ReadonlySet<TypographyRuleId>,
  quoteStyle: QuoteStyle = "curly",
  preserveLeadingIndent = false,
): TypographyPolishReport {
  const rules: Record<TypographyRuleId, boolean> = {
    panguSpacing: enabledRules.has("panguSpacing"),
    cjkPunctuation: enabledRules.has("cjkPunctuation"),
    cjkEllipsis: enabledRules.has("cjkEllipsis"),
    cjkEmDash: enabledRules.has("cjkEmDash"),
    smartQuotes: enabledRules.has("smartQuotes"),
    collapseSpaces: enabledRules.has("collapseSpaces"),
    trimParagraphEdges: enabledRules.has("trimParagraphEdges"),
    fullwidthAlnum: enabledRules.has("fullwidthAlnum"),
  };
  return polishLiteraryTypography(input, {
    rules,
    quoteStyle,
    preserveLeadingIndent,
  });
}
