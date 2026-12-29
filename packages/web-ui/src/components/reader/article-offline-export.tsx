import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "@/lib/framework/link.tsx";
import type { ArticleView } from "@/lib/content.ts";
import { hasUsableSession, SESSION_MARKER_COOKIE } from "@no-wave/web-http";
import { sessionMarkerFromCookie } from "@/lib/chrome.ts";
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

type EpubAccessState = "idle" | "checking" | "signed-out" | "denied" | "allowed";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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
 * Uses progressive disclosure (collapsed by default) so initial article load
 * stays below the strict WOFF2 font transfer budget.
 *
 * EPUB export is restricted to members/editors or the author exporting their own work,
 * and session/profile checks run lazily when the panel is opened.
 */
export function ArticleOfflineExport({ article }: ArticleOfflineExportProps) {
  const copy = articleOfflineEditionCopy(article.locale);
  const panelId = useId();
  const lockNoteId = useId();
  const [open, setOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [copied, setCopied] = useState(false);
  const [epubAccess, setEpubAccess] = useState<EpubAccessState>("idle");

  useEffect(() => {
    if (!open || epubAccess !== "idle") return;
    let active = true;
    if (!hasUsableSession(sessionMarkerFromCookie(document.cookie, SESSION_MARKER_COOKIE))) {
      setEpubAccess("signed-out");
      return () => {
        active = false;
      };
    }

    setEpubAccess("checking");
    Promise.all([
      fetch("/api/authoring/session", { credentials: "same-origin", cache: "no-store" }).then(
        async (res) => ({ status: res.status, json: res.ok ? await res.json().catch(() => null) : null }),
      ),
      fetch("/api/authoring/profile", { credentials: "same-origin", cache: "no-store" }).then(
        async (res) => (res.ok ? await res.json().catch(() => null) : null),
      ),
    ])
      .then(([sessionRes, profileJson]) => {
        if (!active) return;
        if (sessionRes.status === 401 || !isRecord(sessionRes.json) || !isRecord(sessionRes.json.data)) {
          setEpubAccess("signed-out");
          return;
        }
        const sessionData = sessionRes.json.data;
        const isEditor = sessionData.isEditor === true;
        const isMember =
          sessionData.isMember === true ||
          sessionData.membershipStatus === "active";
        const profileData =
          isRecord(profileJson) && isRecord(profileJson.data) ? profileJson.data : null;
        const isAuthor =
          typeof profileData?.username === "string" &&
          profileData.username.length > 0 &&
          profileData.username === article.author.username;

        setEpubAccess(isEditor || isMember || isAuthor ? "allowed" : "denied");
      })
      .catch(() => {
        if (active) setEpubAccess("denied");
      });

    return () => {
      active = false;
    };
  }, [open, epubAccess, article.author.username]);

  useEffect(() => {
    setEpubAccess("idle");
    setStatusMessage("");
  }, [article.slug, article.author.username]);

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
    if (epubAccess !== "allowed") {
      setStatusMessage(epubAccess === "signed-out" ? copy.epubSignInPrompt : copy.epubLockedHint);
      return;
    }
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

  const epubAllowed = epubAccess === "allowed";
  const showLockNote = epubAccess === "signed-out" || epubAccess === "denied";
  const signInHref = article.locale === "zh-CN" ? "/sign-in" : "/en/sign-in";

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
              className={
                epubAllowed
                  ? "nw-studio-btn nw-studio-btn-primary"
                  : "nw-studio-btn nw-studio-btn-locked"
              }
              disabled={!epubAllowed}
              aria-disabled={!epubAllowed}
              aria-describedby={showLockNote ? lockNoteId : undefined}
              onClick={handleDownloadEpub}
            >
              {copy.downloadEpub}
            </button>
            <button
              type="button"
              className="nw-studio-btn"
              onClick={handleDownloadHtml}
            >
              {copy.downloadHtml}
            </button>
            <button
              type="button"
              className="nw-studio-btn"
              onClick={handleDownloadMarkdown}
            >
              {copy.downloadMarkdown}
            </button>
            <button
              type="button"
              className="nw-studio-btn"
              onClick={() => {
                void handleCopyMarkdown();
              }}
            >
              {copied ? copy.copiedMarkdown : copy.copyMarkdown}
            </button>
          </div>
          {showLockNote ? (
            <p id={lockNoteId} className="nw-m nw-offline-lock">
              {epubAccess === "signed-out" ? (
                <>
                  {copy.epubSignInPrompt}{" "}
                  <Link href={signInHref} className="nw-offline-link">
                    {copy.signInLabel}
                  </Link>
                </>
              ) : (
                copy.epubLockedHint
              )}
            </p>
          ) : null}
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
