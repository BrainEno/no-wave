import { useEffect, useId, useMemo, useState } from "react";
import { articlePath, type ArticleView } from "@/lib/content.ts";
import {
  CITATION_STYLES,
  buildBibtexFilename,
  formatCitation,
  formatExcerptCard,
  type CitationStyle,
} from "@/lib/reader/citation-formatter.ts";
import { readerStudioCopy } from "@/lib/reader/reader-studio-copy.ts";

export interface ArticleCitationPanelProps {
  readonly article: ArticleView;
}

function defaultExcerptFor(article: ArticleView): string {
  for (const block of article.contentBlocks) {
    if (block.type === "paragraph" || block.type === "quote") {
      const trimmed = block.text.trim();
      if (trimmed) {
        return trimmed.length > 220 ? `${trimmed.slice(0, 220).trimEnd()}……` : trimmed;
      }
    }
  }
  return article.description?.trim() ?? "";
}

function triggerFileDownload(filename: string, content: string, mimeType: string) {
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

export function ArticleCitationPanel({ article }: ArticleCitationPanelProps) {
  const locale = article.locale;
  const copy = readerStudioCopy(locale).citation;
  const panelId = useId();
  const excerptId = useId();

  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CitationStyle>(locale === "en" ? "mla" : "gbt7714");
  const [canonicalUrl, setCanonicalUrl] = useState("");
  const initialExcerpt = useMemo(() => defaultExcerptFor(article), [article]);
  const [excerpt, setExcerpt] = useState(initialExcerpt);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const path = articlePath(article.slug, locale);
    setCanonicalUrl(`${window.location.origin}${path}`);
  }, [article.slug, locale]);

  useEffect(() => {
    setExcerpt(initialExcerpt);
    setFeedback("");
  }, [initialExcerpt]);

  const citationInput = useMemo(
    () => ({
      slug: article.slug,
      title: article.title,
      author: article.author.displayName,
      publishedAt: article.publishedAt,
      locale,
      workType: article.workType,
      url: canonicalUrl,
    }),
    [article.author.displayName, article.publishedAt, article.slug, article.title, article.workType, canonicalUrl, locale],
  );

  const formatted = useMemo(
    () => formatCitation(citationInput, style),
    [citationInput, style],
  );

  const bibtexSource = useMemo(
    () => formatCitation(citationInput, "bibtex"),
    [citationInput],
  );

  async function copyText(text: string, successMessage: string) {
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(successMessage);
    } catch {
      setFeedback(copy.copyFailed);
    }
  }

  function downloadBibtex() {
    triggerFileDownload(
      buildBibtexFilename(article.slug),
      `${bibtexSource}\n`,
      "application/x-bibtex;charset=utf-8",
    );
    setFeedback(copy.downloadedBib);
  }

  return (
    <section className="nw-cite-wrap" aria-label={copy.panelTitle} data-reader-studio="citation">
      <div className="nw-cite-bar">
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
        <div id={panelId} className="nw-cite-panel">
          <div className="nw-cite-head">
            <h2 className="nw-cite-title">{copy.panelTitle}</h2>
            <p className="nw-m nw-cite-lead">{copy.panelLead}</p>
          </div>

          <div className="nw-cite-styles" role="group" aria-label={copy.styleGroupLabel}>
            {CITATION_STYLES.map((item) => (
              <button
                key={item}
                type="button"
                className="nw-typo-chip"
                aria-pressed={style === item}
                onClick={() => {
                  setStyle(item);
                  setFeedback("");
                }}
              >
                {copy.styles[item]}
              </button>
            ))}
          </div>

          <div className="nw-cite-preview" aria-label={copy.previewLabel}>
            {style === "bibtex" ? (
              <pre className="nw-cite-code"><code>{formatted}</code></pre>
            ) : (
              <p className="nw-cite-text">{formatted}</p>
            )}
          </div>

          <div className="nw-cite-actions">
            <button
              type="button"
              className="nw-btn"
              onClick={() => void copyText(formatted, copy.copiedCitation)}
            >
              {copy.copyCitation}
            </button>
            <button
              type="button"
              className="nw-cite-secondary"
              onClick={downloadBibtex}
            >
              {copy.downloadBib}
            </button>
          </div>

          <div className="nw-cite-excerpt">
            <label htmlFor={excerptId} className="nw-cite-excerpt-label">
              {copy.excerptHeading}
            </label>
            <p className="nw-m nw-cite-excerpt-hint">{copy.excerptHint}</p>
            <textarea
              id={excerptId}
              className="nw-cite-textarea"
              rows={3}
              maxLength={1200}
              value={excerpt}
              placeholder={copy.excerptPlaceholder}
              onChange={(event) => setExcerpt(event.target.value)}
            />
            <div className="nw-cite-actions">
              <button
                type="button"
                className="nw-cite-secondary"
                disabled={!excerpt.trim()}
                onClick={() =>
                  void copyText(
                    formatExcerptCard(excerpt, citationInput, "markdown"),
                    copy.copiedExcerpt,
                  )
                }
              >
                {copy.copyMarkdownExcerpt}
              </button>
              <button
                type="button"
                className="nw-cite-secondary"
                disabled={!excerpt.trim()}
                onClick={() =>
                  void copyText(
                    formatExcerptCard(excerpt, citationInput, "plain"),
                    copy.copiedExcerpt,
                  )
                }
              >
                {copy.copyPlainExcerpt}
              </button>
            </div>
          </div>

          {feedback ? (
            <p className="nw-m nw-cite-feedback" role="status">
              {feedback}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
