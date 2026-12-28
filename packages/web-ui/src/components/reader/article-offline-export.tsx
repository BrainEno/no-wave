import { useId, useMemo, useState } from "react";
import type { ArticleView } from "@/lib/content.ts";
import {
  buildArticleEpubEdition,
  buildCleanLiteraryMarkdown,
  buildPrintableHtmlEdition,
} from "@/lib/reader/article-offline-edition.ts";
import { articleOfflineEditionCopy } from "@/lib/reader/article-offline-edition-copy.ts";
import { extractLiteraryFootnotes } from "@/lib/reader/literary-footnotes.ts";
import { readingMinutes, textLength } from "@/lib/reading.ts";

export interface ArticleOfflineExportProps {
  readonly article: ArticleView;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Single-work offline edition exporter for readers.
 * Uses progressive disclosure (collapsed by default like ArticleCitationPanel)
 * so initial article load stays below the strict WOFF2 font transfer budget.
 */
export function ArticleOfflineExport({ article }: ArticleOfflineExportProps) {
  const copy = articleOfflineEditionCopy(article.locale);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [copied, setCopied] = useState(false);

  const stats = useMemo(() => {
    const words = textLength(article.contentBlocks, article.locale);
    const minutes = readingMinutes(words, article.locale);
    const footnoteCount = extractLiteraryFootnotes(article.contentBlocks).footnotes.length;
    return { words, minutes, footnoteCount };
  }, [article.contentBlocks, article.locale]);

  function getOrigin(): string {
    return typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://nowave.press";
  }

  function handleDownloadEpub(): void {
    try {
      const edition = buildArticleEpubEdition(article, { siteOrigin: getOrigin() });
      const copyBytes = new Uint8Array(edition.archiveBytes.byteLength);
      copyBytes.set(edition.archiveBytes);
      const blob = new Blob([copyBytes.buffer], { type: "application/epub+zip" });
      triggerBlobDownload(blob, edition.filename);
      setStatusMessage(copy.statusEpubReady(edition.filename));
    } catch {
      setStatusMessage(copy.statusError);
    }
  }

  function handleDownloadHtml(): void {
    try {
      const bundle = buildPrintableHtmlEdition(article, { siteOrigin: getOrigin() });
      const blob = new Blob([bundle.content], { type: bundle.mimeType });
      triggerBlobDownload(blob, bundle.filename);
      setStatusMessage(copy.statusHtmlReady(bundle.filename));
    } catch {
      setStatusMessage(copy.statusError);
    }
  }

  function handleDownloadMarkdown(): void {
    try {
      const bundle = buildCleanLiteraryMarkdown(article, { siteOrigin: getOrigin() });
      const blob = new Blob([bundle.content], { type: bundle.mimeType });
      triggerBlobDownload(blob, bundle.filename);
      setStatusMessage(copy.statusMarkdownReady(bundle.filename));
    } catch {
      setStatusMessage(copy.statusError);
    }
  }

  async function handleCopyMarkdown(): Promise<void> {
    try {
      const bundle = buildCleanLiteraryMarkdown(article, { siteOrigin: getOrigin() });
      await navigator.clipboard.writeText(bundle.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setStatusMessage(copy.statusError);
    }
  }

  return (
    <section
      className="nw-offline-wrap"
      aria-label={copy.regionLabel}
      data-reader-studio="offline-edition"
    >
      <div className="nw-offline-bar">
        <button
          type="button"
          className="nw-cite-toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          {copy.toggleLabel}
        </button>
      </div>

      {open ? (
        <div id={panelId} className="nw-offline-panel">
          <div className="nw-offline-head">
            <div>
              <span className="nw-kicker">{copy.kicker}</span>
              <h2>{copy.heading}</h2>
              <p className="nw-m">{copy.subtitle}</p>
            </div>
            <span className="nw-m nw-offline-meta">
              {copy.metaSummary(stats.words, stats.minutes, stats.footnoteCount)}
            </span>
          </div>
          <div className="nw-offline-actions">
            <button
              type="button"
              className="nw-btn nw-offline-btn-primary"
              onClick={handleDownloadEpub}
            >
              {copy.downloadEpub}
            </button>
            <button
              type="button"
              className="nw-btn"
              onClick={handleDownloadHtml}
            >
              {copy.downloadHtml}
            </button>
            <button
              type="button"
              className="nw-btn"
              onClick={handleDownloadMarkdown}
            >
              {copy.downloadMarkdown}
            </button>
            <button
              type="button"
              className="nw-btn"
              onClick={() => {
                void handleCopyMarkdown();
              }}
            >
              {copied ? copy.copiedMarkdown : copy.copyMarkdown}
            </button>
          </div>
          {statusMessage ? (
            <p className="nw-m nw-offline-status" role="status" aria-live="polite">
              {statusMessage}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
