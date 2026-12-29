import { useEffect, useState } from "react";
import type { Locale } from "@/lib/content.ts";
import { literaryFootnotesCopy } from "@/lib/reader/literary-footnotes-copy.ts";
import type { FootnoteTextSegment, ResolvedFootnote } from "@/lib/reader/literary-footnotes.ts";

function renderSegments(segments: readonly FootnoteTextSegment[], keyPrefix: string) {
  return segments.map((seg, idx) =>
    seg.kind === "link" ? (
      <a
        key={`${keyPrefix}-${idx}`}
        href={seg.href}
        target="_blank"
        rel="noopener noreferrer"
      >
        {seg.label}
      </a>
    ) : (
      <span key={`${keyPrefix}-${idx}`}>{seg.value}</span>
    ),
  );
}

export interface ArticleFootnotesProps {
  readonly footnotes: readonly ResolvedFootnote[];
  readonly locale: Locale;
}

/**
 * Renders a structured, accessible Footnotes & Sidenotes appendix for literary
 * essays, criticism, and translations. Returns `null` when the work has no footnotes.
 */
export function ArticleFootnotes({ footnotes, locale }: ArticleFootnotesProps) {
  const copy = literaryFootnotesCopy(locale);
  const [expanded, setExpanded] = useState(true);
  const [activeNoteNumber, setActiveNoteNumber] = useState<number | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncHash = () => {
      const match = /^#fn-(\d+)$/.exec(window.location.hash);
      if (!match?.[1]) return;
      const num = Number.parseInt(match[1], 10);
      if (Number.isFinite(num)) {
        setExpanded(true);
        setActiveNoteNumber(num);
      }
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  if (footnotes.length === 0) return null;

  function jumpToReference(refId: string, noteNumber: number): void {
    setActiveNoteNumber(noteNumber);
    const el = document.getElementById(refId);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    if (el instanceof HTMLElement) {
      el.focus({ preventScroll: true });
    }
  }

  return (
    <section className="nw-fn-section" aria-label={copy.heading}>
      <div className="nw-fn-head">
        <h2>{copy.heading}</h2>
        <span className="nw-m">{copy.countLabel(footnotes.length)}</span>
        <button
          type="button"
          className="nw-fn-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? copy.toggleCollapse : copy.toggleExpand}
        </button>
      </div>
      {expanded ? (
        <ol className="nw-fn-list">
          {footnotes.map((note) => (
            <li
              key={note.anchorId}
              id={note.anchorId}
              className={activeNoteNumber === note.number ? "nw-fn-item nw-fn-item-active" : "nw-fn-item"}
            >
              <span className="nw-fn-num" aria-label={copy.sidenoteLabel(note.number)}>
                {note.number}.
              </span>
              <div className="nw-fn-body">
                <p>{renderSegments(note.segments, note.anchorId)}</p>
                {note.refIds.length > 0 ? (
                  <span className="nw-fn-backlinks">
                    {note.refIds.map((refId) => (
                      <button
                        key={refId}
                        type="button"
                        className="nw-fn-back"
                        aria-label={copy.backToRef(note.number)}
                        onClick={() => jumpToReference(refId, note.number)}
                      >
                        ↩ {copy.backToText}
                      </button>
                    ))}
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
