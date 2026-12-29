/**
 * Pure-TS CJK + Latin Full-Text Search & Faceted Filter Engine for the
 * Commonplace Book.
 *
 * Supports:
 * - Bilingual tokenization (Latin word tokens + CJK unigrams & overlapping bigrams)
 * - Field-weighted relevance scoring (passage quote, reader note, work title, author, tags)
 * - Faceted filtering (dossier, work slug, author, tag, has-note, favorites, review status)
 * - Deterministic sorting (relevance, newest, oldest, work title, review due)
 * - Facet counting for UI filter chips
 */

import type { CommonplaceEntry, ReviewStatus } from "./commonplace-store.ts";

export type CommonplaceSort = "newest" | "oldest" | "relevance" | "work" | "due";

export interface CommonplaceQuery {
  readonly text: string;
  readonly dossierId: string | null;
  readonly slug: string | null;
  readonly tag: string | null;
  readonly hasNoteOnly: boolean;
  readonly favoritesOnly: boolean;
  readonly reviewStatus: ReviewStatus | "all";
  readonly sort: CommonplaceSort;
}

export const DEFAULT_COMMONPLACE_QUERY: CommonplaceQuery = Object.freeze({
  text: "",
  dossierId: null,
  slug: null,
  tag: null,
  hasNoteOnly: false,
  favoritesOnly: false,
  reviewStatus: "all",
  sort: "newest",
});

export interface CommonplaceSearchHit {
  readonly entry: CommonplaceEntry;
  readonly score: number;
  readonly matchedFields: readonly ("text" | "note" | "title" | "author" | "tag")[];
}

export interface CommonplaceFacets {
  readonly total: number;
  readonly withNotes: number;
  readonly favorites: number;
  readonly works: readonly { slug: string; title: string; count: number }[];
  readonly tags: readonly { tag: string; count: number }[];
  readonly dossiers: readonly { dossierId: string; count: number }[];
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Extracts search tokens for mixed CJK + Latin queries:
 * - Latin/digit runs are lowercased word tokens.
 * - CJK runs emit overlapping bigrams (for precision) plus unigrams when length === 1.
 */
export function tokenizeBilingualQuery(raw: string): string[] {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return [];

  const tokens = new Set<string>();
  const latinMatches = normalized.match(/[a-z0-9_-]+/g);
  if (latinMatches) {
    for (const word of latinMatches) {
      if (word.length > 0) tokens.add(word);
    }
  }

  let cjkBuffer = "";
  const flushCjk = () => {
    if (!cjkBuffer) return;
    const chars = Array.from(cjkBuffer);
    if (chars.length === 1) {
      tokens.add(chars[0]!);
    } else {
      for (let i = 0; i < chars.length - 1; i += 1) {
        tokens.add(chars[i]! + chars[i + 1]!);
      }
    }
    cjkBuffer = "";
  };

  for (const ch of normalized) {
    if (CJK_RE.test(ch)) {
      cjkBuffer += ch;
    } else {
      flushCjk();
    }
  }
  flushCjk();

  return [...tokens];
}

function scoreField(haystack: string, phrase: string, tokens: readonly string[], weight: number): number {
  if (!haystack) return 0;
  const lower = haystack.toLowerCase();
  let score = 0;
  if (phrase && lower.includes(phrase)) {
    score += weight * 3;
  }
  let matchedTokens = 0;
  for (const token of tokens) {
    if (lower.includes(token)) {
      matchedTokens += 1;
      score += weight;
    }
  }
  if (tokens.length > 1 && matchedTokens === tokens.length) {
    score += weight * 1.5;
  }
  return score;
}

export function searchCommonplaceEntries(
  entries: readonly CommonplaceEntry[],
  query: CommonplaceQuery,
): CommonplaceSearchHit[] {
  const phrase = query.text.trim().toLowerCase();
  const tokens = tokenizeBilingualQuery(phrase);
  const tagFilter = query.tag ? query.tag.trim().toLowerCase() : null;

  const hits: CommonplaceSearchHit[] = [];

  for (const entry of entries) {
    if (query.dossierId && !entry.dossierIds.includes(query.dossierId)) continue;
    if (query.slug && entry.slug !== query.slug) continue;
    if (tagFilter && !entry.tags.some((t) => t.toLowerCase() === tagFilter)) continue;
    if (query.hasNoteOnly && entry.passage.note.trim().length === 0) continue;
    if (query.favoritesOnly && !entry.favorite) continue;
    if (query.reviewStatus !== "all" && entry.review.status !== query.reviewStatus) continue;

    if (!phrase) {
      hits.push({ entry, score: 1, matchedFields: [] });
      continue;
    }

    const matchedFields: ("text" | "note" | "title" | "author" | "tag")[] = [];
    let score = 0;

    const textScore = scoreField(entry.passage.text, phrase, tokens, 4);
    if (textScore > 0) {
      score += textScore;
      matchedFields.push("text");
    }

    const noteScore = scoreField(entry.passage.note, phrase, tokens, 3);
    if (noteScore > 0) {
      score += noteScore;
      matchedFields.push("note");
    }

    const titleScore = scoreField(entry.workTitle, phrase, tokens, 2);
    if (titleScore > 0) {
      score += titleScore;
      matchedFields.push("title");
    }

    const authorScore = scoreField(entry.authorName, phrase, tokens, 2);
    if (authorScore > 0) {
      score += authorScore;
      matchedFields.push("author");
    }

    const tagJoined = entry.tags.join(" ");
    const tagScore = scoreField(tagJoined, phrase, tokens, 2.5);
    if (tagScore > 0) {
      score += tagScore;
      matchedFields.push("tag");
    }

    if (score > 0) {
      hits.push({ entry, score, matchedFields });
    }
  }

  const effectiveSort: CommonplaceSort =
    phrase && query.sort === "newest" ? "relevance" : query.sort;

  hits.sort((a, b) => {
    switch (effectiveSort) {
      case "relevance":
        return (
          b.score - a.score ||
          b.entry.passage.updatedAt - a.entry.passage.updatedAt ||
          a.entry.key.localeCompare(b.entry.key)
        );
      case "oldest":
        return (
          a.entry.passage.createdAt - b.entry.passage.createdAt ||
          a.entry.key.localeCompare(b.entry.key)
        );
      case "work":
        return (
          a.entry.workTitle.localeCompare(b.entry.workTitle) ||
          a.entry.passage.start - b.entry.passage.start ||
          a.entry.key.localeCompare(b.entry.key)
        );
      case "due":
        return (
          a.entry.review.nextReviewAt - b.entry.review.nextReviewAt ||
          b.entry.passage.updatedAt - a.entry.passage.updatedAt ||
          a.entry.key.localeCompare(b.entry.key)
        );
      case "newest":
      default:
        return (
          b.entry.passage.updatedAt - a.entry.passage.updatedAt ||
          a.entry.key.localeCompare(b.entry.key)
        );
    }
  });

  return hits;
}

export function computeCommonplaceFacets(entries: readonly CommonplaceEntry[]): CommonplaceFacets {
  let withNotes = 0;
  let favorites = 0;
  const workCounts = new Map<string, { title: string; count: number }>();
  const tagCounts = new Map<string, { display: string; count: number }>();
  const dossierCounts = new Map<string, number>();

  for (const entry of entries) {
    if (entry.passage.note.trim().length > 0) withNotes += 1;
    if (entry.favorite) favorites += 1;

    const existingWork = workCounts.get(entry.slug);
    if (existingWork) {
      existingWork.count += 1;
    } else {
      workCounts.set(entry.slug, { title: entry.workTitle, count: 1 });
    }

    for (const tag of entry.tags) {
      const lower = tag.toLowerCase();
      const existingTag = tagCounts.get(lower);
      if (existingTag) {
        existingTag.count += 1;
      } else {
        tagCounts.set(lower, { display: tag, count: 1 });
      }
    }

    for (const dossierId of entry.dossierIds) {
      dossierCounts.set(dossierId, (dossierCounts.get(dossierId) ?? 0) + 1);
    }
  }

  const works = [...workCounts.entries()]
    .map(([slug, info]) => ({ slug, title: info.title, count: info.count }))
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));

  const tags = [...tagCounts.values()]
    .map((info) => ({ tag: info.display, count: info.count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  const dossiers = [...dossierCounts.entries()]
    .map(([dossierId, count]) => ({ dossierId, count }))
    .sort((a, b) => b.count - a.count);

  return {
    total: entries.length,
    withNotes,
    favorites,
    works,
    tags,
    dossiers,
  };
}
