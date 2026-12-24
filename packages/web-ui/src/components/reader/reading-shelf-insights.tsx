import { useMemo, useState } from "react";
import type { Locale } from "@/lib/content.ts";
import { Link } from "@/lib/framework/link.tsx";
import { shelfRecordHref, type ShelfRecord } from "@/lib/reading-shelf.ts";
import { readerStudioCopy } from "@/lib/reader/reader-studio-copy.ts";
import {
  buildShelfBibtexCollection,
  buildShelfMarkdownDossier,
  buildShelfPlainBibliography,
  computeShelfInsights,
} from "@/lib/reader/reading-insights.ts";

export interface ReadingShelfInsightsProps {
  readonly locale: Locale;
  readonly entries: readonly ShelfRecord[];
  readonly filteredEntries: readonly ShelfRecord[];
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function ReadingShelfInsights({
  locale,
  entries,
  filteredEntries,
}: ReadingShelfInsightsProps) {
  const copy = readerStudioCopy(locale).insights;
  const [feedback, setFeedback] = useState("");
  const insights = useMemo(() => computeShelfInsights(entries), [entries]);
  const exportScope = filteredEntries.length > 0 ? filteredEntries : entries;
  const isFiltered = filteredEntries.length > 0 && filteredEntries.length < entries.length;

  function currentOrigin(): string {
    return typeof window !== "undefined" ? window.location.origin : "";
  }

  function handleExportMarkdown() {
    const markdown = buildShelfMarkdownDossier(exportScope, locale, currentOrigin());
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`no-wave-shelf-${dateStamp}.md`, markdown, "text/markdown;charset=utf-8");
    setFeedback(copy.downloadedDossier);
  }

  function handleExportBibtex() {
    const bibtex = buildShelfBibtexCollection(exportScope, currentOrigin());
    if (!bibtex) return;
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`no-wave-shelf-${dateStamp}.bib`, `${bibtex}\n`, "application/x-bibtex;charset=utf-8");
    setFeedback(copy.downloadedDossier);
  }

  async function handleCopyBibliography() {
    const bibliography = buildShelfPlainBibliography(exportScope, locale, currentOrigin());
    if (!bibliography) return;
    try {
      await navigator.clipboard.writeText(bibliography);
      setFeedback(copy.copiedBibliography);
    } catch {
      setFeedback(copy.copyFailed);
    }
  }

  return (
    <section
      className="nw-shelf-insights"
      aria-label={copy.heading}
      data-reader-studio="shelf-insights"
    >
      <div className="nw-shelf-insights-head">
        <h2>{copy.heading}</h2>
        <p className="nw-m">{copy.lead}</p>
      </div>

      {insights.total === 0 ? (
        <p className="nw-m nw-shelf-insights-empty">{copy.empty}</p>
      ) : (
        <>
          <div className="nw-shelf-metrics">
            <article className="nw-shelf-metric">
              <span className="nw-m">{copy.completionRate}</span>
              <strong className="nw-shelf-metric-val">{insights.completionRate}%</strong>
              <span className="nw-m">
                {insights.finished} / {insights.total}
              </span>
            </article>

            <article className="nw-shelf-metric">
              <span className="nw-m">{copy.activeProgress}</span>
              <strong className="nw-shelf-metric-val">
                {insights.activeAverageProgress !== null ? `${insights.activeAverageProgress}%` : "0%"}
              </strong>
              <span className="nw-m">
                {copy.trackedCount(insights.trackedCount, insights.total)}
              </span>
            </article>

            <article className="nw-shelf-metric">
              <span className="nw-m">{copy.editionSplit}</span>
              <strong className="nw-shelf-metric-val">
                {insights.editions.zhCN} / {insights.editions.en}
              </strong>
              <span className="nw-m">
                {copy.chineseLabel} · {copy.englishLabel}
              </span>
            </article>

            {insights.topAuthor ? (
              <article className="nw-shelf-metric">
                <span className="nw-m">{copy.topAuthorLabel}</span>
                <strong className="nw-shelf-metric-author">{insights.topAuthor.author}</strong>
                <span className="nw-m">{insights.topAuthor.count}</span>
              </article>
            ) : null}
          </div>

          <div className="nw-shelf-insights-body">
            <div className="nw-shelf-types">
              <h3>{copy.workTypeHeading}</h3>
              <ul className="nw-shelf-type-list">
                {insights.byWorkType.map((metric) => (
                  <li key={metric.workType} className="nw-shelf-type-row">
                    <span className="nw-shelf-type-name">{copy.workTypes[metric.workType]}</span>
                    <progress
                      className="nw-shelf-type-bar"
                      value={metric.count}
                      max={Math.max(1, insights.total)}
                      aria-label={`${copy.workTypes[metric.workType]} ${metric.sharePercent}%`}
                    />
                    <span className="nw-m nw-shelf-type-count">
                      {metric.count} ({metric.sharePercent}%)
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            {insights.nextToResume ? (
              <div className="nw-shelf-resume">
                <h3>{copy.resumeHeading}</h3>
                <p className="nw-zh nw-shelf-resume-title">{insights.nextToResume.title}</p>
                <p className="nw-m">
                  {insights.nextToResume.author}
                  {insights.nextToResume.position
                    ? ` · ${copy.progressValue(insights.nextToResume.position.percent)}`
                    : ""}
                </p>
                <Link className="nw-btn" href={shelfRecordHref(insights.nextToResume)}>
                  {insights.nextToResume.state === "reading" ? copy.resumeAction : copy.startAction} →
                </Link>
              </div>
            ) : null}
          </div>

          <div className="nw-shelf-export">
            <div className="nw-shelf-export-head">
              <h3>{copy.exportHeading}</h3>
              {isFiltered ? (
                <span className="nw-m">
                  {copy.filteredScopeNote(filteredEntries.length, entries.length)}
                </span>
              ) : null}
            </div>
            <div className="nw-shelf-export-actions">
              <button
                type="button"
                className="nw-btn"
                onClick={handleExportMarkdown}
              >
                {copy.exportMarkdown}
              </button>
              <button
                type="button"
                className="nw-cite-secondary"
                onClick={handleExportBibtex}
              >
                {copy.exportBibtex}
              </button>
              <button
                type="button"
                className="nw-cite-secondary"
                onClick={() => void handleCopyBibliography()}
              >
                {copy.copyBibliography}
              </button>
            </div>
            {feedback ? (
              <p className="nw-m nw-shelf-export-feedback" role="status">
                {feedback}
              </p>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
