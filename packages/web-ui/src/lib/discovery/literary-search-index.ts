/**
 * Bilingual Full-Text Literary Search Engine (BM25+ Inverted Index).
 *
 * Designed for serious literature platforms handling mixed Chinese (CJK) and
 * English/Latin texts:
 * - CJK unigram + overlapping bigram indexing for high recall and phrase precision
 * - Latin diacritic folding, lightweight Porter-style suffix normalization, and stopwords
 * - Safe, non-regex structured query parser supporting exact phrases ("..."),
 *   negations (-term), and typed facets (author:, tag:, lang:, category:, year:,
 *   min-words:, max-words:)
 * - Field-boosted BM25+ scoring with optional recency decay
 * - Structured non-HTML snippet extraction centered on the densest match cluster
 * - Facet aggregation & Damerau-Levenshtein spelling suggestions over indexed vocabulary
 */

export type LiteraryLanguage = 'zh-CN' | 'zh-TW' | 'en' | 'bilingual';

export interface SearchableWork {
  id: string;
  slug: string;
  title: string;
  subtitle?: string;
  authorName: string;
  authorHandle: string;
  language: LiteraryLanguage;
  category: string;
  tags: string[];
  excerpt: string;
  body: string;
  wordCount: number;
  readingMinutes: number;
  publishedAt: string; // ISO-8601
  issueSlug?: string;
  workGroupId?: string;
}

export type IndexedField = 'title' | 'subtitle' | 'tags' | 'author' | 'excerpt' | 'body';

export interface Bm25Config {
  k1: number;
  b: number;
  delta: number;
  fieldWeights: Record<IndexedField, number>;
  recencyHalfLifeDays: number;
  recencyBoostWeight: number;
}

export const DEFAULT_BM25_CONFIG: Bm25Config = {
  k1: 1.4,
  b: 0.72,
  delta: 0.5,
  fieldWeights: {
    title: 3.4,
    tags: 2.5,
    author: 2.3,
    subtitle: 2.0,
    excerpt: 1.5,
    body: 1.0,
  },
  recencyHalfLifeDays: 180,
  recencyBoostWeight: 0.12,
};

export interface ParsedSearchQuery {
  raw: string;
  terms: string[];
  phrases: string[];
  excludedTerms: string[];
  facets: {
    author?: string;
    tag?: string;
    lang?: string;
    category?: string;
    year?: number;
    minWords?: number;
    maxWords?: number;
    issue?: string;
  };
  truncated: boolean;
}

export interface SnippetSegment {
  text: string;
  matched: boolean;
}

export interface SearchHit {
  work: SearchableWork;
  score: number;
  matchedTerms: string[];
  matchedFields: IndexedField[];
  snippet: SnippetSegment[];
}

export interface FacetBucket {
  value: string;
  count: number;
}

export interface SearchFacets {
  languages: FacetBucket[];
  categories: FacetBucket[];
  authors: FacetBucket[];
  tags: FacetBucket[];
  years: FacetBucket[];
}

export interface SearchResponse {
  query: ParsedSearchQuery;
  total: number;
  hits: SearchHit[];
  facets: SearchFacets;
  suggestions: string[];
  tookMs: number;
}

export interface SearchOptions {
  limit?: number;
  offset?: number;
  sortBy?: 'relevance' | 'newest' | 'oldest' | 'longest' | 'shortest';
  referenceNowMs?: number;
  snippetMaxChars?: number;
  enableSuggestions?: boolean;
}

const MAX_QUERY_LENGTH = 400;
const MAX_QUERY_CLAUSES = 24;

const EN_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from',
  'has', 'have', 'had', 'he', 'her', 'his', 'in', 'into', 'is', 'it', 'its',
  'of', 'on', 'or', 'she', 'that', 'the', 'their', 'them', 'there', 'these',
  'they', 'this', 'to', 'was', 'we', 'were', 'which', 'with', 'you', 'your',
]);

const ZH_STOPWORDS = new Set([
  '的', '了', '和', '是', '在', '也', '就', '都', '而', '及', '与', '或',
  '着', '之', '乎', '者', '于', '被', '把', '让', '给', '对', '从',
]);

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3040 && cp <= 0x30ff)
  );
}

/**
 * Strips combining diacritics and lowercases Latin text for accent-insensitive search.
 */
export function foldDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Lightweight, deterministic English suffix stemmer (safe subset of Porter rules).
 */
export function stemLatinToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.endsWith('sses') && token.length > 5) {
    return token.slice(0, -2);
  }
  if (token.endsWith('ing') && token.length > 5) {
    const base = token.slice(0, -3);
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
      return base.slice(0, -1);
    }
    return base;
  }
  if (token.endsWith('ed') && token.length > 4) {
    const base = token.slice(0, -2);
    if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
      return base.slice(0, -1);
    }
    return base;
  }
  if (token.endsWith('ness') && token.length > 6) {
    return token.slice(0, -4);
  }
  if (token.endsWith('ment') && token.length > 6) {
    return token.slice(0, -4);
  }
  if (token.endsWith('tion') && token.length > 6) {
    return `${token.slice(0, -3)}e`;
  }
  if (token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us') && !token.endsWith('is') && token.length > 3) {
    return token.slice(0, -1);
  }
  return token;
}

/**
 * Tokenizes mixed CJK + Latin literary text into searchable terms.
 */
export function tokenizeForSearch(text: string, options?: { keepStopwords?: boolean; emitBigrams?: boolean }): string[] {
  const keepStopwords = options?.keepStopwords ?? false;
  const emitBigrams = options?.emitBigrams ?? true;
  if (!text) return [];

  const tokens: string[] = [];
  const cjkRun: string[] = [];
  let latinBuffer = '';

  const flushLatin = (): void => {
    if (!latinBuffer) return;
    const folded = foldDiacritics(latinBuffer);
    latinBuffer = '';
    if (!folded) return;
    if (!keepStopwords && EN_STOPWORDS.has(folded)) return;
    const stemmed = stemLatinToken(folded);
    if (stemmed.length >= 2 || /^\d+$/.test(stemmed)) {
      tokens.push(stemmed);
    }
  };

  const flushCjk = (): void => {
    if (cjkRun.length === 0) return;
    for (let i = 0; i < cjkRun.length; i += 1) {
      const ch = cjkRun[i];
      if (keepStopwords || !ZH_STOPWORDS.has(ch)) {
        tokens.push(ch);
      }
      if (emitBigrams && i + 1 < cjkRun.length) {
        tokens.push(ch + cjkRun[i + 1]);
      }
    }
    cjkRun.length = 0;
  };

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isCjkCodePoint(cp)) {
      flushLatin();
      cjkRun.push(ch);
    } else if (/[A-Za-z0-9\u00C0-\u024F]/.test(ch)) {
      flushCjk();
      latinBuffer += ch;
    } else if ((ch === '-' || ch === '\'') && latinBuffer.length > 0) {
      flushLatin();
    } else {
      flushLatin();
      flushCjk();
    }
  }

  flushLatin();
  flushCjk();
  return tokens;
}

/**
 * Parses a user search string into structured terms, quoted phrases, negations,
 * and typed facets without using catastrophic backtracking regexes.
 */
export function parseSearchQuery(rawInput: string): ParsedSearchQuery {
  const trimmed = rawInput.trim();
  const truncated = trimmed.length > MAX_QUERY_LENGTH;
  const bounded = truncated ? trimmed.slice(0, MAX_QUERY_LENGTH) : trimmed;

  const terms: string[] = [];
  const phrases: string[] = [];
  const excludedTerms: string[] = [];
  const facets: ParsedSearchQuery['facets'] = {};

  let idx = 0;
  let clauses = 0;

  while (idx < bounded.length && clauses < MAX_QUERY_CLAUSES) {
    while (idx < bounded.length && /\s/.test(bounded[idx])) idx += 1;
    if (idx >= bounded.length) break;

    if (bounded[idx] === '"' || bounded[idx] === '“') {
      const closeChar = bounded[idx] === '“' ? '”' : '"';
      idx += 1;
      const start = idx;
      while (idx < bounded.length && bounded[idx] !== closeChar) idx += 1;
      const phrase = bounded.slice(start, idx).trim();
      if (idx < bounded.length && bounded[idx] === closeChar) idx += 1;
      if (phrase.length > 0) {
        phrases.push(phrase);
        clauses += 1;
      }
      continue;
    }

    const start = idx;
    while (idx < bounded.length && !/\s/.test(bounded[idx])) idx += 1;
    const token = bounded.slice(start, idx);
    if (!token) continue;
    clauses += 1;

    if (token.startsWith('-') && token.length > 1) {
      const negTokens = tokenizeForSearch(token.slice(1), { keepStopwords: true, emitBigrams: true });
      for (const nt of negTokens) excludedTerms.push(nt);
      continue;
    }

    const colonPos = token.indexOf(':');
    if (colonPos > 0 && colonPos < token.length - 1) {
      const key = token.slice(0, colonPos).toLowerCase();
      const val = token.slice(colonPos + 1).trim();
      if (key === 'author') {
        facets.author = foldDiacritics(val);
        continue;
      }
      if (key === 'tag') {
        facets.tag = foldDiacritics(val);
        continue;
      }
      if (key === 'lang' || key === 'language') {
        facets.lang = val.toLowerCase();
        continue;
      }
      if (key === 'category' || key === 'cat') {
        facets.category = foldDiacritics(val);
        continue;
      }
      if (key === 'issue') {
        facets.issue = val.toLowerCase();
        continue;
      }
      if (key === 'year') {
        const parsedYear = Number.parseInt(val, 10);
        if (Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100) {
          facets.year = parsedYear;
          continue;
        }
      }
      if (key === 'min-words' || key === 'minwords') {
        const parsedMin = Number.parseInt(val, 10);
        if (Number.isInteger(parsedMin) && parsedMin >= 0) {
          facets.minWords = parsedMin;
          continue;
        }
      }
      if (key === 'max-words' || key === 'maxwords') {
        const parsedMax = Number.parseInt(val, 10);
        if (Number.isInteger(parsedMax) && parsedMax > 0) {
          facets.maxWords = parsedMax;
          continue;
        }
      }
    }

    const extracted = tokenizeForSearch(token, { keepStopwords: false, emitBigrams: true });
    for (const et of extracted) terms.push(et);
  }

  return {
    raw: rawInput,
    terms: Array.from(new Set(terms)),
    phrases: Array.from(new Set(phrases)),
    excludedTerms: Array.from(new Set(excludedTerms)),
    facets,
    truncated: truncated || clauses >= MAX_QUERY_CLAUSES,
  };
}

/**
 * Optimal string alignment (Damerau-Levenshtein) distance with early exit bound.
 */
export function damerauLevenshtein(a: string, b: string, maxDist = 2): number {
  const alen = a.length;
  const blen = b.length;
  if (Math.abs(alen - blen) > maxDist) return maxDist + 1;
  if (alen === 0) return blen;
  if (blen === 0) return alen;

  const dp: number[][] = Array.from({ length: alen + 1 }, () => new Array<number>(blen + 1).fill(0));
  for (let i = 0; i <= alen; i += 1) dp[i][0] = i;
  for (let j = 0; j <= blen; j += 1) dp[0][j] = j;

  for (let i = 1; i <= alen; i += 1) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= blen; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[alen][blen];
}

/**
 * Extracts a safe, non-HTML highlighted snippet centered on the densest cluster
 * of query matches inside the work's body or excerpt.
 */
export function buildHighlightedSnippet(
  sourceText: string,
  highlightNeedleTerms: string[],
  maxChars = 200,
): SnippetSegment[] {
  const cleaned = sourceText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (highlightNeedleTerms.length === 0) {
    return [{ text: cleaned.length > maxChars ? `${cleaned.slice(0, maxChars).trimEnd()}…` : cleaned, matched: false }];
  }

  const lowerSource = foldDiacritics(cleaned);
  const needles = highlightNeedleTerms
    .map((t) => foldDiacritics(t).trim())
    .filter((t) => t.length >= 1)
    .sort((a, b) => b.length - a.length);

  const rawIntervals: Array<{ start: number; end: number }> = [];
  for (const needle of needles) {
    let pos = 0;
    while (pos < lowerSource.length) {
      const found = lowerSource.indexOf(needle, pos);
      if (found === -1) break;
      rawIntervals.push({ start: found, end: found + needle.length });
      pos = found + Math.max(1, needle.length);
      if (rawIntervals.length >= 80) break;
    }
  }

  if (rawIntervals.length === 0) {
    return [{ text: cleaned.length > maxChars ? `${cleaned.slice(0, maxChars).trimEnd()}…` : cleaned, matched: false }];
  }

  rawIntervals.sort((a, b) => a.start - b.start || b.end - a.end);

  const merged: Array<{ start: number; end: number }> = [];
  for (const iv of rawIntervals) {
    const prev = merged[merged.length - 1];
    if (prev && iv.start <= prev.end) {
      prev.end = Math.max(prev.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }

  let bestWindowStart = 0;
  let bestCount = -1;
  for (const iv of merged) {
    const candidateStart = Math.max(0, iv.start - Math.floor(maxChars * 0.28));
    const candidateEnd = candidateStart + maxChars;
    let count = 0;
    for (const m of merged) {
      if (m.start >= candidateStart && m.end <= candidateEnd) count += 1;
    }
    if (count > bestCount) {
      bestCount = count;
      bestWindowStart = candidateStart;
    }
  }

  let winStart = bestWindowStart;
  if (winStart > 0 && /[A-Za-z0-9]/.test(cleaned[winStart]) && /[A-Za-z0-9]/.test(cleaned[winStart - 1])) {
    const spaceAfter = cleaned.indexOf(' ', winStart);
    if (spaceAfter !== -1 && spaceAfter - winStart < 24) {
      winStart = spaceAfter + 1;
    }
  }
  let winEnd = Math.min(cleaned.length, winStart + maxChars);
  if (winEnd < cleaned.length && /[A-Za-z0-9]/.test(cleaned[winEnd - 1]) && /[A-Za-z0-9]/.test(cleaned[winEnd])) {
    const lastSpace = cleaned.lastIndexOf(' ', winEnd);
    if (lastSpace > winStart + Math.floor(maxChars * 0.5)) {
      winEnd = lastSpace;
    }
  }

  const segments: SnippetSegment[] = [];
  if (winStart > 0) {
    segments.push({ text: '…', matched: false });
  }

  let cursor = winStart;
  for (const iv of merged) {
    if (iv.end <= winStart) continue;
    if (iv.start >= winEnd) break;
    const clampedStart = Math.max(winStart, iv.start);
    const clampedEnd = Math.min(winEnd, iv.end);
    if (clampedStart > cursor) {
      segments.push({ text: cleaned.slice(cursor, clampedStart), matched: false });
    }
    segments.push({ text: cleaned.slice(clampedStart, clampedEnd), matched: true });
    cursor = clampedEnd;
  }

  if (cursor < winEnd) {
    segments.push({ text: cleaned.slice(cursor, winEnd), matched: false });
  }
  if (winEnd < cleaned.length) {
    segments.push({ text: '…', matched: false });
  }

  return segments;
}

interface IndexedDocumentRecord {
  work: SearchableWork;
  publishedMs: number;
  publishedYear: number;
  fieldLengths: Record<IndexedField, number>;
  fieldTermFreqs: Record<IndexedField, Map<string, number>>;
  allTerms: Set<string>;
  normalizedCorpus: string;
}

export class LiterarySearchIndex {
  private readonly config: Bm25Config;
  private readonly docs = new Map<string, IndexedDocumentRecord>();
  private readonly docFreq = new Map<string, number>();
  private readonly totalFieldLength: Record<IndexedField, number> = {
    title: 0,
    subtitle: 0,
    tags: 0,
    author: 0,
    excerpt: 0,
    body: 0,
  };

  constructor(config?: Partial<Bm25Config>) {
    this.config = {
      ...DEFAULT_BM25_CONFIG,
      ...config,
      fieldWeights: {
        ...DEFAULT_BM25_CONFIG.fieldWeights,
        ...(config?.fieldWeights ?? {}),
      },
    };
  }

  get size(): number {
    return this.docs.size;
  }

  addWorks(works: SearchableWork[]): void {
    for (const work of works) {
      this.upsertWork(work);
    }
  }

  upsertWork(work: SearchableWork): void {
    if (this.docs.has(work.id)) {
      this.removeWork(work.id);
    }

    const fieldText: Record<IndexedField, string> = {
      title: work.title,
      subtitle: work.subtitle ?? '',
      tags: work.tags.join(' '),
      author: `${work.authorName} ${work.authorHandle}`,
      excerpt: work.excerpt,
      body: work.body,
    };

    const fieldLengths: Record<IndexedField, number> = {
      title: 0,
      subtitle: 0,
      tags: 0,
      author: 0,
      excerpt: 0,
      body: 0,
    };
    const fieldTermFreqs: Record<IndexedField, Map<string, number>> = {
      title: new Map(),
      subtitle: new Map(),
      tags: new Map(),
      author: new Map(),
      excerpt: new Map(),
      body: new Map(),
    };
    const allTerms = new Set<string>();

    const fields: IndexedField[] = ['title', 'subtitle', 'tags', 'author', 'excerpt', 'body'];
    for (const field of fields) {
      const tokens = tokenizeForSearch(fieldText[field]);
      fieldLengths[field] = tokens.length;
      this.totalFieldLength[field] += tokens.length;
      const tfMap = fieldTermFreqs[field];
      for (const token of tokens) {
        tfMap.set(token, (tfMap.get(token) ?? 0) + 1);
        allTerms.add(token);
      }
    }

    for (const term of allTerms) {
      this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
    }

    const publishedMs = Date.parse(work.publishedAt);
    const publishedYear = Number.isFinite(publishedMs) ? new Date(publishedMs).getUTCFullYear() : 0;

    const normalizedCorpus = foldDiacritics(
      `${work.title}\n${work.subtitle ?? ''}\n${work.authorName}\n${work.tags.join(' ')}\n${work.excerpt}\n${work.body}`,
    );

    this.docs.set(work.id, {
      work,
      publishedMs: Number.isFinite(publishedMs) ? publishedMs : 0,
      publishedYear,
      fieldLengths,
      fieldTermFreqs,
      allTerms,
      normalizedCorpus,
    });
  }

  removeWork(id: string): boolean {
    const existing = this.docs.get(id);
    if (!existing) return false;
    const fields: IndexedField[] = ['title', 'subtitle', 'tags', 'author', 'excerpt', 'body'];
    for (const field of fields) {
      this.totalFieldLength[field] = Math.max(0, this.totalFieldLength[field] - existing.fieldLengths[field]);
    }
    for (const term of existing.allTerms) {
      const next = (this.docFreq.get(term) ?? 1) - 1;
      if (next <= 0) {
        this.docFreq.delete(term);
      } else {
        this.docFreq.set(term, next);
      }
    }
    this.docs.delete(id);
    return true;
  }

  getAllWorks(): SearchableWork[] {
    return Array.from(this.docs.values(), (d) => d.work);
  }

  search(rawQuery: string, options?: SearchOptions): SearchResponse {
    const startedAt = Date.now();
    const parsed = parseSearchQuery(rawQuery);
    const limit = Math.max(1, Math.min(options?.limit ?? 20, 100));
    const offset = Math.max(0, options?.offset ?? 0);
    const sortBy = options?.sortBy ?? 'relevance';
    const referenceNowMs = options?.referenceNowMs ?? Date.now();
    const snippetMaxChars = options?.snippetMaxChars ?? 200;

    const docCount = this.docs.size;
    const avgFieldLen: Record<IndexedField, number> = {
      title: docCount > 0 ? Math.max(1, this.totalFieldLength.title / docCount) : 1,
      subtitle: docCount > 0 ? Math.max(1, this.totalFieldLength.subtitle / docCount) : 1,
      tags: docCount > 0 ? Math.max(1, this.totalFieldLength.tags / docCount) : 1,
      author: docCount > 0 ? Math.max(1, this.totalFieldLength.author / docCount) : 1,
      excerpt: docCount > 0 ? Math.max(1, this.totalFieldLength.excerpt / docCount) : 1,
      body: docCount > 0 ? Math.max(1, this.totalFieldLength.body / docCount) : 1,
    };

    const phraseScoringTerms = new Set<string>();
    for (const phrase of parsed.phrases) {
      for (const pt of tokenizeForSearch(phrase, { keepStopwords: false, emitBigrams: true })) {
        phraseScoringTerms.add(pt);
      }
    }
    const allScoringTerms = Array.from(new Set([...parsed.terms, ...phraseScoringTerms]));
    const hasLexicalConstraint = parsed.terms.length > 0 || parsed.phrases.length > 0;

    const matchedRecords: Array<{
      record: IndexedDocumentRecord;
      score: number;
      matchedTerms: string[];
      matchedFields: IndexedField[];
    }> = [];

    const fields: IndexedField[] = ['title', 'subtitle', 'tags', 'author', 'excerpt', 'body'];

    for (const record of this.docs.values()) {
      if (!this.passesFacets(record, parsed.facets)) continue;

      let excluded = false;
      for (const ex of parsed.excludedTerms) {
        if (record.allTerms.has(ex)) {
          excluded = true;
          break;
        }
      }
      if (excluded) continue;

      let phrasesOk = true;
      for (const phrase of parsed.phrases) {
        if (!record.normalizedCorpus.includes(foldDiacritics(phrase))) {
          phrasesOk = false;
          break;
        }
      }
      if (!phrasesOk) continue;

      let score = 0;
      const matchedTermSet = new Set<string>();
      const matchedFieldSet = new Set<IndexedField>();

      if (hasLexicalConstraint) {
        for (const term of allScoringTerms) {
          const df = this.docFreq.get(term) ?? 0;
          if (df === 0) continue;
          const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
          let termMatched = false;

          for (const field of fields) {
            const tf = record.fieldTermFreqs[field].get(term) ?? 0;
            if (tf === 0) continue;
            termMatched = true;
            matchedFieldSet.add(field);
            const dl = record.fieldLengths[field];
            const avgdl = avgFieldLen[field];
            const denom = tf + this.config.k1 * (1 - this.config.b + this.config.b * (dl / avgdl));
            const bm25Plus = idf * (((tf * (this.config.k1 + 1)) / denom) + this.config.delta);
            score += bm25Plus * this.config.fieldWeights[field];
          }

          if (termMatched) {
            matchedTermSet.add(term);
          }
        }

        if (parsed.phrases.length > 0) {
          score += parsed.phrases.length * 2.5;
        }

        if (score <= 0) continue;

        if (allScoringTerms.length > 1) {
          const coverage = matchedTermSet.size / allScoringTerms.length;
          score *= 0.75 + 0.5 * coverage;
        }

        if (record.publishedMs > 0 && this.config.recencyBoostWeight > 0) {
          const ageDays = Math.max(0, (referenceNowMs - record.publishedMs) / 86_400_000);
          const recencyFactor = Math.pow(0.5, ageDays / this.config.recencyHalfLifeDays);
          score *= 1 + this.config.recencyBoostWeight * recencyFactor;
        }
      } else {
        const ageDays = record.publishedMs > 0 ? Math.max(0, (referenceNowMs - record.publishedMs) / 86_400_000) : 365;
        score = 1 + 0.2 * Math.pow(0.5, ageDays / this.config.recencyHalfLifeDays);
      }

      matchedRecords.push({
        record,
        score: Number(score.toFixed(4)),
        matchedTerms: Array.from(matchedTermSet),
        matchedFields: Array.from(matchedFieldSet),
      });
    }

    matchedRecords.sort((a, b) => {
      if (sortBy === 'newest') return b.record.publishedMs - a.record.publishedMs;
      if (sortBy === 'oldest') return a.record.publishedMs - b.record.publishedMs;
      if (sortBy === 'longest') return b.record.work.wordCount - a.record.work.wordCount;
      if (sortBy === 'shortest') return a.record.work.wordCount - b.record.work.wordCount;
      if (b.score !== a.score) return b.score - a.score;
      return b.record.publishedMs - a.record.publishedMs;
    });

    const facets = this.computeFacets(matchedRecords.map((m) => m.record));
    const highlightTerms = [...parsed.phrases, ...parsed.terms];

    const page = matchedRecords.slice(offset, offset + limit).map((item) => {
      const sourceText = item.record.work.body.length > 0 ? item.record.work.body : item.record.work.excerpt;
      return {
        work: item.record.work,
        score: item.score,
        matchedTerms: item.matchedTerms,
        matchedFields: item.matchedFields,
        snippet: buildHighlightedSnippet(sourceText, highlightTerms, snippetMaxChars),
      };
    });

    const suggestions =
      (options?.enableSuggestions ?? true) && matchedRecords.length === 0 && parsed.terms.length > 0
        ? this.suggestCorrections(parsed.terms)
        : [];

    return {
      query: parsed,
      total: matchedRecords.length,
      hits: page,
      facets,
      suggestions,
      tookMs: Math.max(0, Date.now() - startedAt),
    };
  }

  private passesFacets(record: IndexedDocumentRecord, facets: ParsedSearchQuery['facets']): boolean {
    const { work } = record;
    if (facets.author) {
      const nameFolded = foldDiacritics(work.authorName);
      const handleFolded = foldDiacritics(work.authorHandle);
      if (!nameFolded.includes(facets.author) && !handleFolded.includes(facets.author)) {
        return false;
      }
    }
    if (facets.tag) {
      const hasTag = work.tags.some((t) => foldDiacritics(t) === facets.tag || foldDiacritics(t).includes(facets.tag!));
      if (!hasTag) return false;
    }
    if (facets.lang) {
      const workLang = work.language.toLowerCase();
      if (workLang !== facets.lang && !workLang.startsWith(`${facets.lang}-`)) {
        return false;
      }
    }
    if (facets.category) {
      if (!foldDiacritics(work.category).includes(facets.category)) {
        return false;
      }
    }
    if (facets.issue) {
      if ((work.issueSlug ?? '').toLowerCase() !== facets.issue) {
        return false;
      }
    }
    if (facets.year !== undefined && record.publishedYear !== facets.year) {
      return false;
    }
    if (facets.minWords !== undefined && work.wordCount < facets.minWords) {
      return false;
    }
    if (facets.maxWords !== undefined && work.wordCount > facets.maxWords) {
      return false;
    }
    return true;
  }

  private computeFacets(records: IndexedDocumentRecord[]): SearchFacets {
    const langCounts = new Map<string, number>();
    const catCounts = new Map<string, number>();
    const authorCounts = new Map<string, number>();
    const tagCounts = new Map<string, number>();
    const yearCounts = new Map<string, number>();

    for (const rec of records) {
      langCounts.set(rec.work.language, (langCounts.get(rec.work.language) ?? 0) + 1);
      catCounts.set(rec.work.category, (catCounts.get(rec.work.category) ?? 0) + 1);
      authorCounts.set(rec.work.authorName, (authorCounts.get(rec.work.authorName) ?? 0) + 1);
      for (const tag of rec.work.tags) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
      if (rec.publishedYear > 0) {
        const y = String(rec.publishedYear);
        yearCounts.set(y, (yearCounts.get(y) ?? 0) + 1);
      }
    }

    const toSortedBuckets = (map: Map<string, number>, cap = 12): FacetBucket[] =>
      Array.from(map.entries())
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
        .slice(0, cap);

    return {
      languages: toSortedBuckets(langCounts),
      categories: toSortedBuckets(catCounts),
      authors: toSortedBuckets(authorCounts),
      tags: toSortedBuckets(tagCounts, 20),
      years: toSortedBuckets(yearCounts),
    };
  }

  private suggestCorrections(terms: string[]): string[] {
    const vocab = Array.from(this.docFreq.entries())
      .filter(([term]) => term.length >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 600);

    const suggestions: string[] = [];
    for (const term of terms) {
      if (this.docFreq.has(term) || term.length < 3) continue;
      let bestTerm = '';
      let bestDist = 3;
      let bestDf = 0;

      for (const [candidate, df] of vocab) {
        if (Math.abs(candidate.length - term.length) > 2) continue;
        const dist = damerauLevenshtein(term, candidate, 2);
        if (dist < bestDist || (dist === bestDist && df > bestDf)) {
          bestDist = dist;
          bestTerm = candidate;
          bestDf = df;
        }
      }
      if (bestTerm && !suggestions.includes(bestTerm)) {
        suggestions.push(bestTerm);
      }
    }
    return suggestions.slice(0, 5);
  }
}
