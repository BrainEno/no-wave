/**
 * Bilingual (zh-CN / en) fuzzy matcher with match-span highlighting for the
 * No Wave Global Command Palette.
 *
 * Scoring hierarchy (deterministic):
 * 1. Exact title match (highest)
 * 2. Prefix title match
 * 3. Word-boundary / camelCase / CJK-segment match
 * 4. Contiguous substring match in title
 * 5. Keyword / alias / shortcut / subtitle match
 * 6. Ordered subsequence match in title
 *
 * All functions are pure and allocation-bounded for <2ms interactive filtering.
 */

export interface HighlightSegment {
  readonly text: string;
  readonly matched: boolean;
}

export interface FuzzyMatchResult {
  readonly matched: boolean;
  readonly score: number;
  readonly matchedIn: "title" | "subtitle" | "keyword" | "none";
  readonly titleSegments: readonly HighlightSegment[];
}

export interface SearchableCommandFields {
  readonly title: string;
  readonly subtitle?: string;
  readonly keywords?: readonly string[];
  readonly shortcut?: string;
  readonly boost?: number;
}

const MAX_QUERY_LENGTH = 96;

/**
 * Normalizes query/text for matching: trims, collapses whitespace, lowercases
 * ASCII, and maps full-width ASCII variants (e.g. Ａ-Ｚ, ０-９) to half-width.
 */
export function normalizeSearchText(input: string): string {
  if (!input) return "";
  let out = "";
  let prevSpace = false;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    let ch: string;
    if (code >= 0xff01 && code <= 0xff5e) {
      ch = String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      ch = " ";
    } else {
      ch = input[i] ?? "";
    }
    if (/\s/.test(ch)) {
      if (out.length > 0 && !prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += ch.toLowerCase();
      prevSpace = false;
    }
  }
  return prevSpace ? out.slice(0, -1) : out;
}

/**
 * Splits a normalized query into non-empty tokens while preserving CJK runs.
 */
export function tokenizeSearchQuery(query: string): readonly string[] {
  const normalized = normalizeSearchText(query).slice(0, MAX_QUERY_LENGTH);
  if (!normalized) return [];
  return normalized.split(" ").filter((token) => token.length > 0);
}

function isWordBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = text[index - 1] ?? "";
  return /[\s\-_/:·•,，.。()（）]/.test(prev);
}

/**
 * Computes ordered subsequence indices of `needle` inside `haystack` (both
 * already lowercased/normalized). Returns null if not a subsequence.
 */
function findSubsequenceIndices(
  haystack: string,
  needle: string,
): readonly number[] | null {
  if (!needle) return [];
  const indices: number[] = [];
  let cursor = 0;
  for (let i = 0; i < needle.length; i++) {
    const ch = needle[i];
    if (ch === undefined) continue;
    const found = haystack.indexOf(ch, cursor);
    if (found === -1) return null;
    indices.push(found);
    cursor = found + 1;
  }
  return indices;
}

/**
 * Converts a sorted list of matched character indices on `original` into
 * contiguous HighlightSegment runs.
 */
export function buildHighlightSegments(
  original: string,
  matchedIndices: ReadonlySet<number>,
): readonly HighlightSegment[] {
  if (!original) return [];
  if (matchedIndices.size === 0) {
    return [{ text: original, matched: false }];
  }
  const segments: HighlightSegment[] = [];
  let currentMatched = matchedIndices.has(0);
  let buffer = original[0] ?? "";
  for (let i = 1; i < original.length; i++) {
    const isHit = matchedIndices.has(i);
    if (isHit === currentMatched) {
      buffer += original[i] ?? "";
    } else {
      segments.push({ text: buffer, matched: currentMatched });
      currentMatched = isHit;
      buffer = original[i] ?? "";
    }
  }
  if (buffer) {
    segments.push({ text: buffer, matched: currentMatched });
  }
  return segments;
}

function scoreSingleTokenInText(
  normalizedText: string,
  token: string,
): { score: number; indices: readonly number[] } | null {
  if (!normalizedText || !token) return null;

  if (normalizedText === token) {
    const indices: number[] = [];
    for (let i = 0; i < normalizedText.length; i++) indices.push(i);
    return { score: 140, indices };
  }

  const exactIdx = normalizedText.indexOf(token);
  if (exactIdx !== -1) {
    const indices: number[] = [];
    for (let i = 0; i < token.length; i++) indices.push(exactIdx + i);
    if (exactIdx === 0) {
      return {
        score: 115 - Math.min(20, normalizedText.length - token.length),
        indices,
      };
    }
    if (isWordBoundary(normalizedText, exactIdx)) {
      return { score: 96 - Math.min(18, exactIdx), indices };
    }
    return { score: 78 - Math.min(24, exactIdx), indices };
  }

  // Acronym match on space/punctuation separated Latin words (e.g. "cb" -> "Commonplace Book")
  if (/^[a-z0-9]{2,8}$/.test(token)) {
    const initials: number[] = [];
    for (let i = 0; i < normalizedText.length; i++) {
      if (
        isWordBoundary(normalizedText, i) &&
        /[a-z0-9]/.test(normalizedText[i] ?? "")
      ) {
        initials.push(i);
      }
    }
    const acronym = initials.map((idx) => normalizedText[idx] ?? "").join("");
    const acronymIdx = acronym.indexOf(token);
    if (acronymIdx !== -1) {
      const hitIndices = initials.slice(acronymIdx, acronymIdx + token.length);
      return { score: acronymIdx === 0 ? 84 : 70, indices: hitIndices };
    }
  }

  // Ordered subsequence fallback
  const sub = findSubsequenceIndices(normalizedText, token);
  if (sub && sub.length > 0) {
    const first = sub[0] ?? 0;
    const last = sub[sub.length - 1] ?? first;
    const span = last - first + 1;
    const compactness = token.length / Math.max(1, span);
    let boundaryBonus = 0;
    for (const idx of sub) {
      if (isWordBoundary(normalizedText, idx)) boundaryBonus += 4;
    }
    const score = Math.max(
      18,
      Math.round(
        42 * compactness +
          Math.min(16, boundaryBonus) -
          Math.min(12, first * 0.5),
      ),
    );
    return { score, indices: sub };
  }

  return null;
}

/**
 * Evaluates how well a command matches a user query.
 * Every token in a multi-token query must match at least one field (AND semantics).
 */
export function matchCommand(
  fields: SearchableCommandFields,
  rawQuery: string,
): FuzzyMatchResult {
  const tokens = tokenizeSearchQuery(rawQuery);
  if (tokens.length === 0) {
    return {
      matched: true,
      score: fields.boost ?? 0,
      matchedIn: "none",
      titleSegments: buildHighlightSegments(fields.title, new Set()),
    };
  }

  const normTitle = normalizeSearchText(fields.title);
  const normSubtitle = fields.subtitle
    ? normalizeSearchText(fields.subtitle)
    : "";
  const normKeywords = (fields.keywords ?? []).map((kw) =>
    normalizeSearchText(kw),
  );
  const normShortcut = fields.shortcut
    ? normalizeSearchText(fields.shortcut)
    : "";

  // Map normalized title characters back to original indices for accurate highlighting
  const normToOrig: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < fields.title.length; i++) {
    const ch = fields.title[i] ?? "";
    const isSpace = /\s/.test(ch) || ch.charCodeAt(0) === 0x3000;
    if (isSpace) {
      if (normToOrig.length > 0 && !prevSpace) {
        normToOrig.push(i);
        prevSpace = true;
      }
    } else {
      normToOrig.push(i);
      prevSpace = false;
    }
  }
  if (prevSpace && normToOrig.length > 0) {
    normToOrig.pop();
  }

  let totalScore = 0;
  let primarySource: "title" | "subtitle" | "keyword" | "none" = "none";
  const matchedOriginalIndices = new Set<number>();

  for (const token of tokens) {
    const titleHit = scoreSingleTokenInText(normTitle, token);
    let bestTokenScore = -1;
    let tokenSource: "title" | "subtitle" | "keyword" = "keyword";

    if (titleHit) {
      bestTokenScore = titleHit.score;
      tokenSource = "title";
      for (const normIdx of titleHit.indices) {
        const origIdx = normToOrig[normIdx];
        if (origIdx !== undefined) {
          matchedOriginalIndices.add(origIdx);
        }
      }
    }

    for (const kw of normKeywords) {
      const kwHit = scoreSingleTokenInText(kw, token);
      if (kwHit) {
        const adjusted = Math.round(kwHit.score * 0.82);
        if (adjusted > bestTokenScore) {
          bestTokenScore = adjusted;
          tokenSource = "keyword";
        }
      }
    }

    if (normSubtitle) {
      const subHit = scoreSingleTokenInText(normSubtitle, token);
      if (subHit) {
        const adjusted = Math.round(subHit.score * 0.68);
        if (adjusted > bestTokenScore) {
          bestTokenScore = adjusted;
          tokenSource = "subtitle";
        }
      }
    }

    if (normShortcut && normShortcut.includes(token)) {
      const shortcutScore = 62;
      if (shortcutScore > bestTokenScore) {
        bestTokenScore = shortcutScore;
        tokenSource = "keyword";
      }
    }

    if (bestTokenScore < 0) {
      return {
        matched: false,
        score: 0,
        matchedIn: "none",
        titleSegments: buildHighlightSegments(fields.title, new Set()),
      };
    }

    totalScore += bestTokenScore;
    if (primarySource === "none" || tokenSource === "title") {
      primarySource = tokenSource;
    }
  }

  // Whole-phrase bonus when multiple tokens appear contiguously in title
  if (tokens.length > 1) {
    const joined = tokens.join(" ");
    if (normTitle.includes(joined)) {
      totalScore += 35;
    }
  }

  const boost = Math.max(-50, Math.min(50, fields.boost ?? 0));
  return {
    matched: true,
    score: Math.round(totalScore / tokens.length) + boost,
    matchedIn: primarySource,
    titleSegments: buildHighlightSegments(fields.title, matchedOriginalIndices),
  };
}
