import { useEffect, useId, useMemo, useState } from "react";
import { articlePath, type ArticleView } from "@/lib/content.ts";
import { formatExcerptCard } from "@/lib/reader/citation-formatter.ts";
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

/**
 * Slack-style minimalist quote/excerpt card.
 * Replaces the heavy academic citation selector (GB/T 7714 / MLA / APA / BibTeX)
 * with a clean blockquote preview, editable passage, and one-click copy actions.
 */
export function ArticleCitationPanel({ article }: ArticleCitationPanelProps) {
  const locale = article.locale;
  const copy = readerStudioCopy(locale).citation;
  const panelId = useId();
  const excerptId = useId();

  const [open, setOpen] = useState(false);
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

  async function copyText(text: string, successMessage: string) {
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(successMessage);
    } catch {
      setFeedback(copy.copyFailed);
    }
  }

  function handleToggle() {
    if (!open && typeof window !== "undefined") {
      const selected = window.getSelection?.()?.toString().trim() ?? "";
      if (selected) {
        setExcerpt(selected.slice(0, 1200));
        setFeedback("");
      }
    }
    setOpen((value) => !value);
  }

  return (
    <section className="nw-cite-wrap" aria-label={copy.panelTitle} data-reader-studio="citation">
      <div className="nw-cite-bar">
        <button
          type="button"
          className="nw-cite-toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={handleToggle}
        >
          {copy.toggleLabel}
        </button>
      </div>

      {open ? (
        <div id={panelId} className="nw-cite-panel">
          <div className="nw-slack-quote">
            <label htmlFor={excerptId} className="nw-sr">
              {copy.excerptHeading}
            </label>
            <textarea
              id={excerptId}
              className="nw-slack-quote-input"
              rows={3}
              maxLength={1200}
              value={excerpt}
              placeholder={copy.excerptPlaceholder}
              onChange={(event) => {
                setExcerpt(event.target.value);
                if (feedback) setFeedback("");
              }}
            />
            <div className="nw-slack-quote-meta">
              <span className="nw-slack-quote-source">
                {locale === "zh-CN" ? `《${article.title}》` : article.title}
              </span>
              <span aria-hidden="true">·</span>
              <span>{article.author.displayName}</span>
            </div>
          </div>

          <div className="nw-cite-actions">
            <button
              type="button"
              className="nw-studio-btn nw-studio-btn-primary"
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
              className="nw-studio-btn"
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
            {feedback ? (
              <span className="nw-m nw-cite-feedback" role="status" aria-live="polite">
                {feedback}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
