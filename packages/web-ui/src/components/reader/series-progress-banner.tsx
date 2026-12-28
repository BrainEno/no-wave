import { useEffect, useMemo, useState } from "react";
import { articlePath } from "@/lib/content.ts";
import { Link } from "@/lib/framework/link.tsx";
import { seriesCopy } from "@/lib/publishing/series-copy.ts";
import {
  compileSeriesToEpub,
  computeSeriesMetrics,
  loadSeriesProgress,
  sortSeriesChapters,
  toggleChapterCompleted,
  type LiterarySeriesManifest,
  type SeriesReaderProgress,
} from "@/lib/publishing/series-engine.ts";

export interface SeriesProgressBannerProps {
  readonly manifest: LiterarySeriesManifest;
  readonly currentSlug: string;
}

function downloadBinaryBlob(bytes: Uint8Array, filename: string, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Serialized work progression banner & collapsible chapter directory.
 * Displays series completion progress, remaining reading time, prev/next
 * chapter navigation, local chapter read-state toggle, and full-series EPUB compilation.
 */
export function SeriesProgressBanner({
  manifest,
  currentSlug,
}: SeriesProgressBannerProps) {
  const copy = seriesCopy(manifest.locale);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [epubStatus, setEpubStatus] = useState("");
  const [progress, setProgress] = useState<SeriesReaderProgress>(() => ({
    version: 1,
    seriesSlug: manifest.slug,
    completedSlugs: [],
    updatedAt: "",
  }));

  useEffect(() => {
    setProgress(loadSeriesProgress(manifest.slug));
  }, [manifest.slug]);

  const orderedChapters = useMemo(
    () => sortSeriesChapters(manifest.chapters),
    [manifest.chapters],
  );

  const metrics = useMemo(
    () =>
      computeSeriesMetrics(
        manifest,
        currentSlug,
        progress.completedSlugs,
        progress.lastVisitedSlug,
      ),
    [manifest, currentSlug, progress.completedSlugs, progress.lastVisitedSlug],
  );

  if (orderedChapters.length === 0) return null;

  const isCurrentRead = progress.completedSlugs.includes(currentSlug);
  const currentPos = metrics.currentIndex >= 0 ? metrics.currentIndex + 1 : 1;

  function handleToggleRead(): void {
    setProgress(toggleChapterCompleted(manifest.slug, currentSlug));
  }

  function handleCompileEpub(): void {
    try {
      const compiled = compileSeriesToEpub(manifest);
      downloadBinaryBlob(compiled.archiveBytes, compiled.filename, "application/epub+zip");
      setEpubStatus(copy.epubReadyStatus(compiled.filename));
    } catch {
      setEpubStatus(copy.epubErrorStatus);
    }
  }

  return (
    <section className="nw-series-banner" aria-label={copy.regionLabel}>
      <div className="nw-series-head">
        <div>
          <span className="nw-kicker">{copy.kicker}</span>
          <div className="nw-series-title-row">
            <h2 className="nw-series-title">{manifest.title}</h2>
            <span className="nw-series-status" data-status={manifest.status}>
              {copy.statusLabel[manifest.status]}
            </span>
          </div>
          <p className="nw-m nw-series-meta">
            {copy.positionLabel(currentPos, metrics.totalChapters)} ·{" "}
            {copy.progressSummary(
              metrics.completedCount,
              metrics.totalChapters,
              metrics.remainingReadingMinutes,
            )}
          </p>
        </div>

        <div className="nw-series-actions">
          <button
            type="button"
            className={isCurrentRead ? "nw-btn nw-series-read-active" : "nw-btn"}
            aria-pressed={isCurrentRead}
            onClick={handleToggleRead}
          >
            {isCurrentRead ? copy.markedRead : copy.markRead}
          </button>
          <button
            type="button"
            className="nw-btn"
            aria-expanded={directoryOpen}
            onClick={() => setDirectoryOpen((prev) => !prev)}
          >
            {directoryOpen ? copy.toggleDirectoryClose : copy.toggleDirectoryOpen}
          </button>
          <button type="button" className="nw-btn" onClick={handleCompileEpub}>
            {copy.compileEpub}
          </button>
        </div>
      </div>

      <progress
        className="nw-series-meter"
        value={metrics.completionPercent}
        max={100}
        aria-label={copy.progressSummary(
          metrics.completedCount,
          metrics.totalChapters,
          metrics.remainingReadingMinutes,
        )}
      />

      {epubStatus ? (
        <p className="nw-m nw-series-status-msg" role="status" aria-live="polite">
          {epubStatus}
        </p>
      ) : null}

      {directoryOpen ? (
        <ol className="nw-series-toc">
          {orderedChapters.map((ch) => {
            const read = progress.completedSlugs.includes(ch.slug);
            const active = ch.slug === currentSlug;
            return (
              <li
                key={ch.slug}
                className={
                  active
                    ? "nw-series-toc-item nw-series-toc-active"
                    : "nw-series-toc-item"
                }
              >
                <Link href={articlePath(ch.slug, ch.locale)} className="nw-series-toc-link">
                  <span className="nw-m nw-series-toc-num">
                    {copy.chapterNumberLabel(ch.chapterNumber)}
                  </span>
                  <span className="nw-series-toc-name">{ch.title}</span>
                  <span className="nw-m nw-series-toc-state">
                    {active ? copy.chapterCurrentTag : read ? copy.chapterReadTag : ""}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      ) : null}

      {metrics.previousChapter || metrics.nextChapter ? (
        <nav className="nw-series-nav" aria-label={copy.regionLabel}>
          {metrics.previousChapter ? (
            <Link
              href={articlePath(metrics.previousChapter.slug, metrics.previousChapter.locale)}
              className="nw-series-nav-link"
            >
              <span className="nw-m">← {copy.prevChapter}</span>
              <span>{metrics.previousChapter.title}</span>
            </Link>
          ) : (
            <span />
          )}
          {metrics.nextChapter ? (
            <Link
              href={articlePath(metrics.nextChapter.slug, metrics.nextChapter.locale)}
              className="nw-series-nav-link nw-series-nav-next"
            >
              <span className="nw-m">{copy.nextChapter} →</span>
              <span>{metrics.nextChapter.title}</span>
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </section>
  );
}
