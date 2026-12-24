import { useState } from "react";
import type { AuthorView, Locale } from "@/lib/content.ts";
import {
  authorFeedLinks,
  buildAbsoluteFeedUrl,
} from "@/lib/syndication/author-feed.ts";
import {
  buildAuthorOpmlEntry,
  buildAuthorOpmlFilename,
  buildOpmlDocument,
} from "@/lib/syndication/opml-builder.ts";
import { getSyndicationCopy } from "@/lib/syndication/syndication-copy.ts";

type AuthorSyndicationBarProps = {
  author: Pick<AuthorView, "username" | "displayName" | "bio">;
  locale: Locale;
};

function currentOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "https://nowave.example";
}

function triggerDownload(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Author syndication bar rendered on `/authors/:username`.
 *
 * Exposes native Atom 1.0 and RSS 2.0 subscription endpoints, one-click feed
 * URL copy, and standard OPML 2.0 export for feed readers.
 */
export function AuthorSyndicationBar({
  author,
  locale,
}: AuthorSyndicationBarProps) {
  const copy = getSyndicationCopy(locale);
  const links = authorFeedLinks(author, locale);
  const atomLink = links.find((item) => item.format === "atom") ?? links[0]!;
  const rssLink = links.find((item) => item.format === "rss") ?? links[1]!;
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleCopyFeedUrl() {
    const absoluteUrl = buildAbsoluteFeedUrl(atomLink.href, currentOrigin());
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(absoluteUrl);
        setFeedback(copy.copiedFeedUrl);
      } else {
        setFeedback(copy.copyFailed);
      }
    } catch {
      setFeedback(copy.copyFailed);
    }
  }

  function handleDownloadOpml() {
    const origin = currentOrigin();
    const entry = buildAuthorOpmlEntry(author, locale, origin, "atom");
    const xml = buildOpmlDocument({
      title: `${author.displayName || author.username} — No Wave`,
      entries: [entry],
      groupByCategory: false,
    });
    triggerDownload(
      buildAuthorOpmlFilename(author.username),
      xml,
      "text/x-opml; charset=utf-8",
    );
    setFeedback(copy.opmlDownloaded);
  }

  return (
    <section
      className="nw-syndication-bar"
      aria-label={copy.ariaRegion}
      data-testid="author-syndication-bar"
    >
      <div className="nw-syndication-head">
        <span className="nw-syndication-title">{copy.heading}</span>
        <span className="nw-syndication-sub">{copy.subheading}</span>
      </div>
      <div className="nw-syndication-actions">
        <a
          className="nw-syndication-link"
          href={atomLink.href}
          type={atomLink.type}
          data-testid="author-feed-atom"
        >
          {copy.atomLabel}
        </a>
        <a
          className="nw-syndication-link"
          href={rssLink.href}
          type={rssLink.type}
          data-testid="author-feed-rss"
        >
          {copy.rssLabel}
        </a>
        <button
          type="button"
          className="nw-syndication-btn"
          onClick={() => void handleCopyFeedUrl()}
          data-testid="author-feed-copy"
        >
          {copy.copyFeedUrl}
        </button>
        <button
          type="button"
          className="nw-syndication-btn"
          onClick={handleDownloadOpml}
          data-testid="author-feed-opml"
        >
          {copy.downloadOpml}
        </button>
      </div>
      <p className="nw-syndication-hint">{copy.readerHint}</p>
      {feedback ? (
        <p
          className="nw-syndication-feedback"
          role="status"
          aria-live="polite"
          data-testid="author-syndication-feedback"
        >
          {feedback}
        </p>
      ) : null}
    </section>
  );
}
