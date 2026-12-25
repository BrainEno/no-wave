'use client';

import { useMemo, useState } from 'react';
import { getDiscoveryCopy, type DiscoveryLocale } from '../../lib/discovery/discovery-copy.ts';
import {
  LiterarySearchIndex,
  type SearchOptions,
  type SearchableWork,
} from '../../lib/discovery/literary-search-index.ts';
import { LiteraryRecommendationEngine } from '../../lib/discovery/reading-recommendations.ts';
import {
  evaluateTrailProgress,
  exportTrailToMarkdown,
  exportTrailToOpml,
  type ReadingTrail,
} from '../../lib/discovery/reading-trail-model.ts';

export interface LiteraryDiscoveryWorkbenchProps {
  locale: DiscoveryLocale;
  works: SearchableWork[];
  trails: ReadingTrail[];
  initialQuery?: string;
  baseUrl?: string;
}

function downloadTextBlob(filename: string, content: string, mimeType: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function LiteraryDiscoveryWorkbench({
  locale,
  works,
  trails,
  initialQuery = '',
  baseUrl = 'https://nowave.press',
}: LiteraryDiscoveryWorkbenchProps) {
  const copy = getDiscoveryCopy(locale);
  const [queryInput, setQueryInput] = useState(initialQuery);
  const [sortBy, setSortBy] = useState<NonNullable<SearchOptions['sortBy']>>('relevance');
  const [selectedWorkId, setSelectedWorkId] = useState<string>(works[0]?.id ?? '');
  const [activeTrailId, setActiveTrailId] = useState<string>(trails[0]?.id ?? '');
  const [completedStopIds, setCompletedStopIds] = useState<string[]>([]);

  const searchIndex = useMemo(() => {
    const idx = new LiterarySearchIndex();
    idx.addWorks(works);
    return idx;
  }, [works]);

  const recommender = useMemo(() => new LiteraryRecommendationEngine(works), [works]);

  const workLookup = useMemo(() => {
    const map = new Map<string, SearchableWork>();
    for (const w of works) map.set(w.id, w);
    return map;
  }, [works]);

  const searchResponse = useMemo(
    () => searchIndex.search(queryInput, { sortBy, limit: 24 }),
    [searchIndex, queryInput, sortBy],
  );

  const effectiveAnchorId = selectedWorkId || searchResponse.hits[0]?.work.id || '';
  const relatedWorks = useMemo(
    () => (effectiveAnchorId ? recommender.recommendForWork(effectiveAnchorId, { limit: 5 }) : []),
    [recommender, effectiveAnchorId],
  );

  const activeTrail = useMemo(
    () => trails.find((t) => t.id === activeTrailId) ?? trails[0] ?? null,
    [trails, activeTrailId],
  );

  const trailProgress = useMemo(
    () => (activeTrail ? evaluateTrailProgress(activeTrail, workLookup, completedStopIds) : null),
    [activeTrail, workLookup, completedStopIds],
  );

  const appendFacetFilter = (facetKey: string, value: string): void => {
    const token = `${facetKey}:${value}`;
    setQueryInput((prev) => {
      if (prev.toLowerCase().includes(token.toLowerCase())) return prev;
      return prev.trim() ? `${prev.trim()} ${token}` : token;
    });
  };

  const toggleStopDone = (stopId: string): void => {
    setCompletedStopIds((prev) =>
      prev.includes(stopId) ? prev.filter((id) => id !== stopId) : [...prev, stopId],
    );
  };

  return (
    <section className="nw-discover-shell" aria-label={copy.heading}>
      <header className="nw-discover-header">
        <p className="nw-discover-kicker">{copy.kicker}</p>
        <h1 className="nw-discover-title">{copy.heading}</h1>
        <p className="nw-discover-subtitle">{copy.subtitle}</p>
      </header>

      <div className="nw-discover-searchbar">
        <input
          type="search"
          className="nw-discover-input"
          value={queryInput}
          onChange={(e) => setQueryInput(e.target.value)}
          placeholder={copy.searchPlaceholder}
          aria-label={copy.searchButton}
        />
        <label className="nw-discover-sort">
          <span>{copy.sortLabel}</span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as NonNullable<SearchOptions['sortBy']>)}
          >
            <option value="relevance">{copy.sortRelevance}</option>
            <option value="newest">{copy.sortNewest}</option>
            <option value="oldest">{copy.sortOldest}</option>
            <option value="longest">{copy.sortLongest}</option>
            <option value="shortest">{copy.sortShortest}</option>
          </select>
        </label>
        {queryInput.trim().length > 0 && (
          <button
            type="button"
            className="nw-discover-btn-ghost"
            onClick={() => setQueryInput('')}
          >
            {copy.clearButton}
          </button>
        )}
      </div>

      <p className="nw-discover-syntax-hint">{copy.syntaxHint}</p>

      <div className="nw-discover-status" role="status" aria-live="polite">
        <span>
          <strong>{searchResponse.total}</strong> {copy.resultsCountLabel}
        </span>
        <span className="nw-discover-meta-sep">·</span>
        <span>
          {searchResponse.tookMs} {copy.tookMsLabel}
        </span>
      </div>

      {searchResponse.suggestions.length > 0 && (
        <div className="nw-discover-suggestions">
          <span>{copy.didYouMeanLabel}</span>
          {searchResponse.suggestions.map((term) => (
            <button
              key={term}
              type="button"
              className="nw-discover-chip"
              onClick={() => setQueryInput(term)}
            >
              {term}
            </button>
          ))}
        </div>
      )}

      <div className="nw-discover-grid">
        <aside className="nw-discover-facets" aria-label={copy.facetsHeading}>
          <h2 className="nw-discover-section-title">{copy.facetsHeading}</h2>

          <div className="nw-discover-facet-group">
            <h3>{copy.facetLanguage}</h3>
            <div className="nw-discover-chip-list">
              {searchResponse.facets.languages.map((b) => (
                <button
                  key={b.value}
                  type="button"
                  className="nw-discover-chip"
                  onClick={() => appendFacetFilter('lang', b.value)}
                >
                  {b.value} ({b.count})
                </button>
              ))}
            </div>
          </div>

          <div className="nw-discover-facet-group">
            <h3>{copy.facetCategory}</h3>
            <div className="nw-discover-chip-list">
              {searchResponse.facets.categories.map((b) => (
                <button
                  key={b.value}
                  type="button"
                  className="nw-discover-chip"
                  onClick={() => appendFacetFilter('category', b.value)}
                >
                  {b.value} ({b.count})
                </button>
              ))}
            </div>
          </div>

          <div className="nw-discover-facet-group">
            <h3>{copy.facetTags}</h3>
            <div className="nw-discover-chip-list">
              {searchResponse.facets.tags.slice(0, 12).map((b) => (
                <button
                  key={b.value}
                  type="button"
                  className="nw-discover-chip"
                  onClick={() => appendFacetFilter('tag', b.value)}
                >
                  #{b.value} ({b.count})
                </button>
              ))}
            </div>
          </div>

          <div className="nw-discover-facet-group">
            <h3>{copy.facetYears}</h3>
            <div className="nw-discover-chip-list">
              {searchResponse.facets.years.map((b) => (
                <button
                  key={b.value}
                  type="button"
                  className="nw-discover-chip"
                  onClick={() => appendFacetFilter('year', b.value)}
                >
                  {b.value} ({b.count})
                </button>
              ))}
            </div>
          </div>
        </aside>

        <div className="nw-discover-results">
          {searchResponse.hits.length === 0 ? (
            <div className="nw-discover-empty">
              <h2>{copy.noResultsTitle}</h2>
              <p>{copy.noResultsHint}</p>
            </div>
          ) : (
            <ul className="nw-discover-hit-list">
              {searchResponse.hits.map((hit) => {
                const isSelected = hit.work.id === effectiveAnchorId;
                return (
                  <li
                    key={hit.work.id}
                    className={isSelected ? 'nw-discover-hit nw-discover-hit-active' : 'nw-discover-hit'}
                  >
                    <div className="nw-discover-hit-top">
                      <button
                        type="button"
                        className="nw-discover-hit-title"
                        onClick={() => setSelectedWorkId(hit.work.id)}
                      >
                        {hit.work.title}
                      </button>
                      <span className="nw-discover-hit-lang">{hit.work.language}</span>
                    </div>
                    <p className="nw-discover-hit-meta">
                      <span>{hit.work.authorName}</span>
                      <span>·</span>
                      <span>{hit.work.category}</span>
                      <span>·</span>
                      <span>
                        {hit.work.wordCount} {copy.wordsUnit}
                      </span>
                      <span>·</span>
                      <span>
                        {hit.work.readingMinutes} {copy.minutesUnit}
                      </span>
                    </p>
                    <p className="nw-discover-snippet">
                      {hit.snippet.map((seg, idx) =>
                        seg.matched ? (
                          <mark key={idx} className="nw-discover-mark">
                            {seg.text}
                          </mark>
                        ) : (
                          <span key={idx}>{seg.text}</span>
                        ),
                      )}
                    </p>
                    <div className="nw-discover-hit-tags">
                      {hit.work.tags.map((tag) => (
                        <span key={tag} className="nw-discover-tag">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <aside className="nw-discover-related" aria-label={copy.relatedHeading}>
          <h2 className="nw-discover-section-title">{copy.relatedHeading}</h2>
          {relatedWorks.length === 0 ? (
            <p className="nw-discover-empty-note">{copy.relatedEmpty}</p>
          ) : (
            <ul className="nw-discover-related-list">
              {relatedWorks.map((cand) => (
                <li key={cand.work.id} className="nw-discover-related-item">
                  <button
                    type="button"
                    className="nw-discover-related-title"
                    onClick={() => setSelectedWorkId(cand.work.id)}
                  >
                    {cand.work.title}
                  </button>
                  <p className="nw-discover-related-author">{cand.work.authorName}</p>
                  <div className="nw-discover-reason-list">
                    {cand.reasons.slice(0, 3).map((reason) => (
                      <span key={reason.kind} className="nw-discover-reason-pill">
                        {copy.reasonLabels[reason.kind]}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>

      {activeTrail && trailProgress && (
        <section className="nw-discover-trails" aria-label={copy.trailsHeading}>
          <div className="nw-discover-trails-head">
            <div>
              <h2 className="nw-discover-section-title">{copy.trailsHeading}</h2>
              <div className="nw-discover-trail-tabs">
                {trails.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={
                      t.id === activeTrail.id
                        ? 'nw-discover-tab nw-discover-tab-active'
                        : 'nw-discover-tab'
                    }
                    onClick={() => setActiveTrailId(t.id)}
                  >
                    {t.title}
                  </button>
                ))}
              </div>
            </div>
            <div className="nw-discover-trail-actions">
              <button
                type="button"
                className="nw-discover-btn-ghost"
                onClick={() =>
                  downloadTextBlob(
                    `${activeTrail.slug}.md`,
                    exportTrailToMarkdown(activeTrail, workLookup, baseUrl),
                    'text/markdown;charset=utf-8',
                  )
                }
              >
                {copy.trailExportMarkdown}
              </button>
              <button
                type="button"
                className="nw-discover-btn-ghost"
                onClick={() =>
                  downloadTextBlob(
                    `${activeTrail.slug}.opml`,
                    exportTrailToOpml(activeTrail, workLookup, baseUrl),
                    'text/x-opml;charset=utf-8',
                  )
                }
              >
                {copy.trailExportOpml}
              </button>
            </div>
          </div>

          <p className="nw-discover-trail-subtitle">{activeTrail.subtitle}</p>
          <div className="nw-discover-trail-stats">
            <span>
              {copy.trailProgressLabel}: <strong>{trailProgress.completionPercent}%</strong> (
              {trailProgress.completedStops}/{trailProgress.totalStops})
            </span>
            <span>
              {copy.trailRemainingMinutes}: <strong>{trailProgress.remainingReadingMinutes}</strong>{' '}
              {copy.minutesUnit}
            </span>
          </div>

          <ol className="nw-discover-trail-stops">
            {[...activeTrail.stops]
              .sort((a, b) => a.order - b.order)
              .map((stop) => {
                const work = workLookup.get(stop.workId);
                const isDone = completedStopIds.includes(stop.stopId);
                const isUnlocked = trailProgress.unlockedStopIds.includes(stop.stopId);
                return (
                  <li key={stop.stopId} className="nw-discover-stop">
                    <div className="nw-discover-stop-main">
                      <strong>{work?.title ?? stop.workId}</strong>
                      <p>{stop.curatorNote}</p>
                    </div>
                    <div className="nw-discover-stop-ctl">
                      {isDone ? (
                        <button
                          type="button"
                          className="nw-discover-badge-done"
                          onClick={() => toggleStopDone(stop.stopId)}
                        >
                          {copy.trailCompletedBadge}
                        </button>
                      ) : isUnlocked ? (
                        <button
                          type="button"
                          className="nw-discover-btn-ghost"
                          onClick={() => toggleStopDone(stop.stopId)}
                        >
                          {copy.trailMarkDone}
                        </button>
                      ) : (
                        <span className="nw-discover-badge-locked">{copy.trailLockedBadge}</span>
                      )}
                    </div>
                  </li>
                );
              })}
          </ol>
        </section>
      )}
    </section>
  );
}
