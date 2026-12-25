/**
 * Backend Literary Search Query Planner & SQLite FTS5 / PostgreSQL tsvector Compiler.
 *
 * Enforces strict query complexity budgets (preventing ReDoS, wildcard bombs,
 * and expensive fan-out queries) and emits parameterized, injection-safe
 * search plans for both SQLite FTS5 and PostgreSQL `websearch_to_tsquery`.
 */

export interface PlannedSearchFilters {
  author?: string;
  tag?: string;
  lang?: string;
  category?: string;
  issue?: string;
  year?: number;
  minWords?: number;
  maxWords?: number;
}

export interface SearchQueryPlan {
  accepted: boolean;
  rejectionReason?: string;
  sanitizedTerms: string[];
  sanitizedPhrases: string[];
  excludedTerms: string[];
  filters: PlannedSearchFilters;
  sqliteFts5MatchExpr: string;
  postgresTsQueryText: string;
  complexityScore: number;
  limit: number;
  offset: number;
}

export interface QueryPlannerLimits {
  maxRawLength: number;
  maxTerms: number;
  maxPhrases: number;
  maxExclusions: number;
  maxComplexityScore: number;
  maxLimit: number;
  maxOffset: number;
}

export const DEFAULT_QUERY_PLANNER_LIMITS: QueryPlannerLimits = {
  maxRawLength: 320,
  maxTerms: 12,
  maxPhrases: 4,
  maxExclusions: 6,
  maxComplexityScore: 40,
  maxLimit: 50,
  maxOffset: 1000,
};

function sanitizeFtsToken(raw: string): string {
  // Strip FTS5 and PostgreSQL tsquery operator characters to prevent syntax injection
  return raw.replace(/["'*:^(){}[\]|&!<>\\;]/g, '').trim();
}

function escapeFts5Phrase(phrase: string): string {
  const cleaned = phrase.replace(/["'\\;]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? `"${cleaned}"` : '';
}

export function planBackendSearchQuery(
  rawQuery: string,
  options?: { limit?: number; offset?: number; limits?: Partial<QueryPlannerLimits> },
): SearchQueryPlan {
  const limits: QueryPlannerLimits = {
    ...DEFAULT_QUERY_PLANNER_LIMITS,
    ...(options?.limits ?? {}),
  };

  const limit = Math.max(1, Math.min(Math.trunc(options?.limit ?? 20), limits.maxLimit));
  const offset = Math.max(0, Math.min(Math.trunc(options?.offset ?? 0), limits.maxOffset));

  const trimmed = rawQuery.trim();
  if (trimmed.length > limits.maxRawLength) {
    return {
      accepted: false,
      rejectionReason: `query_too_long:${trimmed.length}>${limits.maxRawLength}`,
      sanitizedTerms: [],
      sanitizedPhrases: [],
      excludedTerms: [],
      filters: {},
      sqliteFts5MatchExpr: '',
      postgresTsQueryText: '',
      complexityScore: limits.maxComplexityScore + 1,
      limit,
      offset,
    };
  }

  const sanitizedTerms: string[] = [];
  const sanitizedPhrases: string[] = [];
  const excludedTerms: string[] = [];
  const filters: PlannedSearchFilters = {};

  let idx = 0;
  while (idx < trimmed.length) {
    while (idx < trimmed.length && /\s/.test(trimmed[idx])) idx += 1;
    if (idx >= trimmed.length) break;

    if (trimmed[idx] === '"' || trimmed[idx] === '“') {
      const close = trimmed[idx] === '“' ? '”' : '"';
      idx += 1;
      const start = idx;
      while (idx < trimmed.length && trimmed[idx] !== close) idx += 1;
      const phrase = trimmed.slice(start, idx).replace(/\s+/g, ' ').trim();
      if (idx < trimmed.length && trimmed[idx] === close) idx += 1;
      if (phrase.length > 0 && sanitizedPhrases.length < limits.maxPhrases) {
        const safePhrase = phrase.replace(/["'\\;]/g, ' ').replace(/\s+/g, ' ').trim();
        if (safePhrase) sanitizedPhrases.push(safePhrase);
      }
      continue;
    }

    const start = idx;
    while (idx < trimmed.length && !/\s/.test(trimmed[idx])) idx += 1;
    const token = trimmed.slice(start, idx);
    if (!token) continue;

    if (token.startsWith('-') && token.length > 1) {
      const cleaned = sanitizeFtsToken(token.slice(1));
      if (cleaned && excludedTerms.length < limits.maxExclusions) {
        excludedTerms.push(cleaned);
      }
      continue;
    }

    const colonIdx = token.indexOf(':');
    if (colonIdx > 0 && colonIdx < token.length - 1) {
      const key = token.slice(0, colonIdx).toLowerCase();
      const val = sanitizeFtsToken(token.slice(colonIdx + 1));
      if (!val) continue;
      if (key === 'author') {
        filters.author = val.toLowerCase();
        continue;
      }
      if (key === 'tag') {
        filters.tag = val.toLowerCase();
        continue;
      }
      if (key === 'lang' || key === 'language') {
        filters.lang = val.toLowerCase();
        continue;
      }
      if (key === 'category' || key === 'cat') {
        filters.category = val.toLowerCase();
        continue;
      }
      if (key === 'issue') {
        filters.issue = val.toLowerCase();
        continue;
      }
      if (key === 'year') {
        const y = Number.parseInt(val, 10);
        if (Number.isInteger(y) && y >= 1900 && y <= 2100) {
          filters.year = y;
          continue;
        }
      }
      if (key === 'min-words' || key === 'minwords') {
        const mw = Number.parseInt(val, 10);
        if (Number.isInteger(mw) && mw >= 0 && mw <= 500_000) {
          filters.minWords = mw;
          continue;
        }
      }
      if (key === 'max-words' || key === 'maxwords') {
        const mx = Number.parseInt(val, 10);
        if (Number.isInteger(mx) && mx > 0 && mx <= 500_000) {
          filters.maxWords = mx;
          continue;
        }
      }
    }

    const safeTerm = sanitizeFtsToken(token);
    if (safeTerm && sanitizedTerms.length < limits.maxTerms) {
      sanitizedTerms.push(safeTerm);
    }
  }

  const filterCount = Object.keys(filters).length;
  const complexityScore =
    sanitizedTerms.length * 2 +
    sanitizedPhrases.length * 4 +
    excludedTerms.length * 2 +
    filterCount;

  if (complexityScore > limits.maxComplexityScore) {
    return {
      accepted: false,
      rejectionReason: `query_too_complex:${complexityScore}>${limits.maxComplexityScore}`,
      sanitizedTerms,
      sanitizedPhrases,
      excludedTerms,
      filters,
      sqliteFts5MatchExpr: '',
      postgresTsQueryText: '',
      complexityScore,
      limit,
      offset,
    };
  }

  // Build SQLite FTS5 match expression
  const ftsParts: string[] = [];
  for (const term of sanitizedTerms) {
    ftsParts.push(`"${term}"`);
  }
  for (const phrase of sanitizedPhrases) {
    const escaped = escapeFts5Phrase(phrase);
    if (escaped) ftsParts.push(escaped);
  }
  let sqliteFts5MatchExpr = ftsParts.join(' AND ');
  if (sqliteFts5MatchExpr && excludedTerms.length > 0) {
    for (const ex of excludedTerms) {
      sqliteFts5MatchExpr += ` NOT "${ex}"`;
    }
  }

  // Build PostgreSQL websearch_to_tsquery compatible expression
  const pgParts: string[] = [
    ...sanitizedTerms,
    ...sanitizedPhrases.map((p) => `"${p}"`),
    ...excludedTerms.map((ex) => `-${ex}`),
  ];

  return {
    accepted: true,
    sanitizedTerms,
    sanitizedPhrases,
    excludedTerms,
    filters,
    sqliteFts5MatchExpr,
    postgresTsQueryText: pgParts.join(' '),
    complexityScore,
    limit,
    offset,
  };
}
