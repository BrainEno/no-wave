/**
 * Explainable Literary Recommendation & Related-Works Engine.
 *
 * Combines:
 * 1. L2-normalized TF-IDF lexical cosine similarity (bilingual CJK/Latin)
 * 2. Tag & category Jaccard overlap
 * 3. Author-graph affinity (same author or shared anthology issue)
 * 4. Bilingual edition pairing (shared workGroupId across languages)
 * 5. Maximal Marginal Relevance (MMR) diversity re-ranking so recommendations
 *    surface varied voices rather than crowding results with a single author.
 */

import { foldDiacritics, tokenizeForSearch, type SearchableWork } from './literary-search-index.ts';

export type RecommendationReasonKind =
  | 'bilingual_edition'
  | 'shared_issue'
  | 'same_author'
  | 'shared_tags'
  | 'lexical_affinity'
  | 'same_category'
  | 'reading_pace_match';

export interface RecommendationReason {
  kind: RecommendationReasonKind;
  weight: number;
  details: string[];
}

export interface RelatedWorkCandidate {
  work: SearchableWork;
  score: number;
  lexicalSimilarity: number;
  tagOverlap: number;
  reasons: RecommendationReason[];
}

export interface RecommendationOptions {
  limit?: number;
  diversityLambda?: number;
  excludeIds?: string[];
  sameLanguageOnly?: boolean;
  includeSameAuthor?: boolean;
}

interface TfIdfVector {
  weights: Map<string, number>;
  norm: number;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): { score: number; shared: string[] } {
  if (a.size === 0 || b.size === 0) return { score: 0, shared: [] };
  const shared: string[] = [];
  for (const item of a) {
    if (b.has(item)) shared.push(item);
  }
  const unionSize = a.size + b.size - shared.length;
  return {
    score: unionSize > 0 ? shared.length / unionSize : 0,
    shared,
  };
}

function cosineSimilarity(a: TfIdfVector, b: TfIdfVector): { score: number; topSharedTerms: string[] } {
  if (a.norm === 0 || b.norm === 0) return { score: 0, topSharedTerms: [] };
  const [smaller, larger] = a.weights.size <= b.weights.size ? [a.weights, b.weights] : [b.weights, a.weights];
  let dot = 0;
  const contributions: Array<{ term: string; contrib: number }> = [];

  for (const [term, wA] of smaller.entries()) {
    const wB = larger.get(term);
    if (wB === undefined) continue;
    const prod = wA * wB;
    dot += prod;
    if (term.length >= 2) {
      contributions.push({ term, contrib: prod });
    }
  }

  contributions.sort((x, y) => y.contrib - x.contrib);
  return {
    score: dot / (a.norm * b.norm),
    topSharedTerms: contributions.slice(0, 4).map((c) => c.term),
  };
}

export class LiteraryRecommendationEngine {
  private readonly works = new Map<string, SearchableWork>();
  private readonly vectors = new Map<string, TfIdfVector>();
  private readonly tagSets = new Map<string, Set<string>>();

  constructor(initialWorks: SearchableWork[] = []) {
    if (initialWorks.length > 0) {
      this.rebuild(initialWorks);
    }
  }

  rebuild(works: SearchableWork[]): void {
    this.works.clear();
    this.vectors.clear();
    this.tagSets.clear();

    const rawTfs = new Map<string, Map<string, number>>();
    const docFreq = new Map<string, number>();

    for (const work of works) {
      this.works.set(work.id, work);
      this.tagSets.set(work.id, new Set(work.tags.map((t) => foldDiacritics(t))));

      const tf = new Map<string, number>();
      const addWeighted = (text: string, multiplier: number): void => {
        const tokens = tokenizeForSearch(text);
        for (const tok of tokens) {
          tf.set(tok, (tf.get(tok) ?? 0) + multiplier);
        }
      };

      addWeighted(work.title, 2.5);
      addWeighted(work.subtitle ?? '', 1.6);
      addWeighted(work.tags.join(' '), 2.0);
      addWeighted(work.excerpt, 1.3);
      addWeighted(work.body, 1.0);

      rawTfs.set(work.id, tf);
      for (const term of tf.keys()) {
        docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
    }

    const totalDocs = Math.max(1, works.length);
    for (const [id, tf] of rawTfs.entries()) {
      const weights = new Map<string, number>();
      let sumSq = 0;
      for (const [term, count] of tf.entries()) {
        const df = docFreq.get(term) ?? 1;
        const idf = Math.log(1 + totalDocs / (df + 0.5));
        const w = (1 + Math.log(count)) * idf;
        weights.set(term, w);
        sumSq += w * w;
      }
      this.vectors.set(id, { weights, norm: Math.sqrt(sumSq) });
    }
  }

  recommendForWork(anchorId: string, options?: RecommendationOptions): RelatedWorkCandidate[] {
    const anchor = this.works.get(anchorId);
    const anchorVec = this.vectors.get(anchorId);
    const anchorTags = this.tagSets.get(anchorId);
    if (!anchor || !anchorVec || !anchorTags) return [];

    const limit = Math.max(1, Math.min(options?.limit ?? 6, 30));
    const lambda = Math.max(0.1, Math.min(options?.diversityLambda ?? 0.72, 1));
    const excluded = new Set(options?.excludeIds ?? []);
    excluded.add(anchorId);

    const scored: RelatedWorkCandidate[] = [];

    for (const [candidateId, candidate] of this.works.entries()) {
      if (excluded.has(candidateId)) continue;
      if (options?.sameLanguageOnly && candidate.language !== anchor.language) continue;
      if (options?.includeSameAuthor === false && candidate.authorHandle === anchor.authorHandle) continue;

      const candVec = this.vectors.get(candidateId)!;
      const candTags = this.tagSets.get(candidateId)!;

      const { score: lexSim, topSharedTerms } = cosineSimilarity(anchorVec, candVec);
      const { score: tagSim, shared: sharedTags } = jaccardSimilarity(anchorTags, candTags);

      const reasons: RecommendationReason[] = [];
      let totalScore = 0;

      if (anchor.workGroupId && candidate.workGroupId && anchor.workGroupId === candidate.workGroupId) {
        totalScore += 0.55;
        reasons.push({
          kind: 'bilingual_edition',
          weight: 0.55,
          details: [candidate.language],
        });
      }

      if (lexSim > 0.02) {
        const w = lexSim * 0.45;
        totalScore += w;
        reasons.push({
          kind: 'lexical_affinity',
          weight: Number(w.toFixed(4)),
          details: topSharedTerms,
        });
      }

      if (tagSim > 0) {
        const w = tagSim * 0.28;
        totalScore += w;
        reasons.push({
          kind: 'shared_tags',
          weight: Number(w.toFixed(4)),
          details: sharedTags.slice(0, 4),
        });
      }

      if (anchor.issueSlug && candidate.issueSlug && anchor.issueSlug === candidate.issueSlug) {
        totalScore += 0.14;
        reasons.push({
          kind: 'shared_issue',
          weight: 0.14,
          details: [candidate.issueSlug],
        });
      }

      if (foldDiacritics(anchor.category) === foldDiacritics(candidate.category)) {
        totalScore += 0.08;
        reasons.push({
          kind: 'same_category',
          weight: 0.08,
          details: [candidate.category],
        });
      }

      if (anchor.authorHandle === candidate.authorHandle) {
        totalScore += 0.10;
        reasons.push({
          kind: 'same_author',
          weight: 0.10,
          details: [candidate.authorName],
        });
      }

      const minDiff = Math.abs(anchor.readingMinutes - candidate.readingMinutes);
      if (minDiff <= 4) {
        totalScore += 0.04;
        reasons.push({
          kind: 'reading_pace_match',
          weight: 0.04,
          details: [`${candidate.readingMinutes}m`],
        });
      }

      if (totalScore <= 0.01) continue;

      reasons.sort((a, b) => b.weight - a.weight);
      scored.push({
        work: candidate,
        score: Number(totalScore.toFixed(4)),
        lexicalSimilarity: Number(lexSim.toFixed(4)),
        tagOverlap: Number(tagSim.toFixed(4)),
        reasons,
      });
    }

    scored.sort((a, b) => b.score - a.score || b.work.publishedAt.localeCompare(a.work.publishedAt));

    const selected: RelatedWorkCandidate[] = [];
    const pool = [...scored];

    while (selected.length < limit && pool.length > 0) {
      let bestIdx = 0;
      let bestMmr = -Infinity;

      for (let i = 0; i < pool.length; i += 1) {
        const cand = pool[i];
        const candVec = this.vectors.get(cand.work.id)!;
        let maxSimToSelected = 0;
        for (const chosen of selected) {
          const chosenVec = this.vectors.get(chosen.work.id)!;
          let sim = cosineSimilarity(candVec, chosenVec).score;
          if (chosen.work.authorHandle === cand.work.authorHandle) {
            sim = Math.min(1, sim + 0.35);
          }
          if (sim > maxSimToSelected) maxSimToSelected = sim;
        }
        const mmr = lambda * cand.score - (1 - lambda) * maxSimToSelected;
        if (mmr > bestMmr) {
          bestMmr = mmr;
          bestIdx = i;
        }
      }

      selected.push(pool.splice(bestIdx, 1)[0]);
    }

    return selected;
  }

  recommendForReaderHistory(
    readWorkIds: string[],
    preferredTags: string[] = [],
    limit = 8,
  ): RelatedWorkCandidate[] {
    const readSet = new Set(readWorkIds);
    const aggregated = new Map<string, { candidate: RelatedWorkCandidate; votes: number }>();

    for (const anchorId of readWorkIds) {
      const related = this.recommendForWork(anchorId, {
        limit: Math.max(limit, 8),
        excludeIds: readWorkIds,
      });
      for (const item of related) {
        const existing = aggregated.get(item.work.id);
        if (!existing) {
          aggregated.set(item.work.id, { candidate: { ...item }, votes: 1 });
        } else {
          existing.candidate.score = Number((existing.candidate.score + item.score * 0.65).toFixed(4));
          existing.votes += 1;
        }
      }
    }

    const prefTagSet = new Set(preferredTags.map((t) => foldDiacritics(t)));
    if (prefTagSet.size > 0) {
      for (const [id, work] of this.works.entries()) {
        if (readSet.has(id)) continue;
        const workTags = this.tagSets.get(id)!;
        const { score: tagSim, shared } = jaccardSimilarity(prefTagSet, workTags);
        if (tagSim <= 0) continue;
        const existing = aggregated.get(id);
        const boost = Number((tagSim * 0.35).toFixed(4));
        if (existing) {
          existing.candidate.score = Number((existing.candidate.score + boost).toFixed(4));
        } else {
          aggregated.set(id, {
            candidate: {
              work,
              score: boost,
              lexicalSimilarity: 0,
              tagOverlap: Number(tagSim.toFixed(4)),
              reasons: [{ kind: 'shared_tags', weight: boost, details: shared }],
            },
            votes: 1,
          });
        }
      }
    }

    return Array.from(aggregated.values())
      .map((entry) => entry.candidate)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
