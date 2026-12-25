import { useMemo, useState } from "react";
import type { Locale } from "../../lib/content.ts";
import {
  diffManuscripts,
  exportRedlineMarkdown,
} from "../../lib/editorial/manuscript-diff.ts";
import {
  applyStyleAutoFixes,
  lintLiteraryManuscript,
  type StylePresetId,
} from "../../lib/editorial/literary-style-linter.ts";
import {
  createMarginNoteAnchor,
  exportProofreadingSheetMarkdown,
  reanchorAllMarginNotes,
  summarizeProofreadingSignOff,
  type EditorialMarginNote,
  type MarginNoteCategory,
  type MarginNoteStatus,
} from "../../lib/editorial/editorial-review-model.ts";
import { getEditorialWorkbenchCopy } from "../../lib/editorial/editorial-copy.ts";

const PRESET_IDS: readonly StylePresetId[] = [
  "nowave-literary",
  "academic-essay",
  "poetry-verse",
  "translation-strict",
];

const CATEGORIES: readonly MarginNoteCategory[] = [
  "typo",
  "style",
  "fact-check",
  "structure",
  "copyright",
];

const STATUSES: readonly MarginNoteStatus[] = [
  "open",
  "accepted",
  "deferred",
  "wontfix",
];

function downloadMarkdown(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface EditorialProofreadWorkbenchProps {
  readonly locale?: Locale;
}

export function EditorialProofreadWorkbench({
  locale = "zh-CN",
}: EditorialProofreadWorkbenchProps) {
  const copy = getEditorialWorkbenchCopy(locale);

  const [manuscriptLocale, setManuscriptLocale] = useState<Locale>(locale);
  const [preset, setPreset] = useState<StylePresetId>("nowave-literary");
  const [baseText, setBaseText] = useState(
    locale === "en"
      ? "The rain settled on the harbor pier.\n\nOld letters remained folded inside the iron drawer."
      : "细雨落在旧码头的石阶上。\n\n未寄出的信件仍然折在铁抽屉里。",
  );
  const [revisedText, setRevisedText] = useState(
    locale === "en"
      ? "The autumn rain settled quietly on the harbor pier.\n\nOld letters remained folded inside the cedar drawer."
      : "秋雨静静落在旧码头的石阶上。\n\n未寄出的信件仍然折在雪松抽屉里。",
  );

  const [notes, setNotes] = useState<EditorialMarginNote[]>([]);
  const [quoteInput, setQuoteInput] = useState("");
  const [commentInput, setCommentInput] = useState("");
  const [categoryInput, setCategoryInput] = useState<MarginNoteCategory>("style");

  const diffSummary = useMemo(
    () => diffManuscripts(baseText, revisedText),
    [baseText, revisedText],
  );
  const lintReport = useMemo(
    () =>
      lintLiteraryManuscript(revisedText, {
        locale: manuscriptLocale,
        preset,
      }),
    [manuscriptLocale, preset, revisedText],
  );
  const reanchoredNotes = useMemo(
    () => reanchorAllMarginNotes(notes, revisedText),
    [notes, revisedText],
  );
  const signOff = useMemo(() => summarizeProofreadingSignOff(notes), [notes]);

  const handleApplyAutoFixes = () => {
    const fixed = applyStyleAutoFixes(revisedText, lintReport.diagnostics);
    if (fixed.appliedCount > 0) {
      setRevisedText(fixed.text);
    }
  };

  const handleAddNote = () => {
    const quote = quoteInput.trim();
    const comment = commentInput.trim();
    if (!quote || !comment) return;
    const idx = revisedText.indexOf(quote);
    const anchor =
      idx >= 0
        ? createMarginNoteAnchor(revisedText, idx, idx + quote.length)
        : {
            exactQuote: quote,
            prefix: "",
            suffix: "",
            startOffset: 0,
            endOffset: quote.length,
          };
    const nextNote: EditorialMarginNote = {
      id: `note-${Date.now()}-${notes.length + 1}`,
      category: categoryInput,
      status: "open",
      authorName: copy.defaultReviewerName,
      createdAt: new Date().toISOString(),
      comment,
      anchor,
    };
    setNotes((prev) => [...prev, nextNote]);
    setQuoteInput("");
    setCommentInput("");
  };

  const handleStatusChange = (id: string, status: MarginNoteStatus) => {
    setNotes((prev) =>
      prev.map((n) => (n.id === id ? { ...n, status } : n)),
    );
  };

  return (
    <div className="nw-ed-studio" data-testid="editorial-proofread-workbench">
      <header className="nw-ed-header">
        <p className="nw-kicker">{copy.kicker}</p>
        <h1 className="nw-ed-title">{copy.heading}</h1>
        <p className="nw-ed-lead">{copy.lead}</p>
      </header>

      <section className="nw-ed-controls">
        <label className="nw-ed-field">
          <span>{copy.presetLabel}</span>
          <select
            value={preset}
            onChange={(e) => setPreset(e.target.value as StylePresetId)}
          >
            {PRESET_IDS.map((id) => (
              <option key={id} value={id}>
                {copy.presets[id]}
              </option>
            ))}
          </select>
        </label>
        <label className="nw-ed-field">
          <span>{copy.localeLabel}</span>
          <select
            value={manuscriptLocale}
            onChange={(e) => setManuscriptLocale(e.target.value as Locale)}
          >
            <option value="zh-CN">zh-CN</option>
            <option value="en">en</option>
          </select>
        </label>
        <div className="nw-ed-actions">
          <button
            type="button"
            className="nw-ed-btn-primary"
            disabled={lintReport.autoFixableCount === 0}
            onClick={handleApplyAutoFixes}
          >
            {copy.runAutoFix} ({lintReport.autoFixableCount})
          </button>
          <button
            type="button"
            className="nw-ed-btn"
            onClick={() =>
              downloadMarkdown(
                "manuscript-redline.md",
                exportRedlineMarkdown(diffSummary, copy.heading),
              )
            }
          >
            {copy.exportRedline}
          </button>
          <button
            type="button"
            className="nw-ed-btn"
            onClick={() =>
              downloadMarkdown(
                "proofreading-sheet.md",
                exportProofreadingSheetMarkdown(copy.heading, notes),
              )
            }
          >
            {copy.exportNotes}
          </button>
        </div>
      </section>

      <section className="nw-ed-editors">
        <label className="nw-ed-field">
          <span>{copy.baseLabel}</span>
          <textarea
            rows={8}
            value={baseText}
            onChange={(e) => setBaseText(e.target.value)}
          />
        </label>
        <label className="nw-ed-field">
          <span>{copy.revisedLabel}</span>
          <textarea
            rows={8}
            value={revisedText}
            onChange={(e) => setRevisedText(e.target.value)}
          />
        </label>
      </section>

      <dl className="nw-ed-kpis">
        <div>
          <dt>{copy.similarityLabel}</dt>
          <dd>{Math.round(diffSummary.similarityRatio * 100)}%</dd>
        </div>
        <div>
          <dt>{copy.charDeltaLabel}</dt>
          <dd>
            {diffSummary.netCharDelta >= 0 ? "+" : ""}
            {diffSummary.netCharDelta}
          </dd>
        </div>
        <div>
          <dt>{copy.styleScoreLabel}</dt>
          <dd>{lintReport.score}/100</dd>
        </div>
      </dl>

      <section className="nw-ed-card" aria-labelledby="ed-diff-heading">
        <h2 id="ed-diff-heading" className="nw-ed-section-title">
          {copy.diffSection}
        </h2>
        {diffSummary.hunks.every((h) => h.kind === "unchanged") ? (
          <p className="nw-m">{copy.noDiffChanges}</p>
        ) : (
          <div className="nw-ed-hunks">
            {diffSummary.hunks.map((hunk, idx) => (
              <div
                key={`hunk-${idx}`}
                className={`nw-ed-hunk nw-ed-hunk-${hunk.kind}`}
              >
                <span className="nw-ed-hunk-tag">{hunk.kind.toUpperCase()}</span>
                <p className="nw-ed-hunk-body">
                  {hunk.inlineSpans.map((span, sIdx) => {
                    if (span.kind === "delete") {
                      return (
                        <del key={sIdx} className="nw-ed-del">
                          {span.text}
                        </del>
                      );
                    }
                    if (span.kind === "insert") {
                      return (
                        <ins key={sIdx} className="nw-ed-ins">
                          {span.text}
                        </ins>
                      );
                    }
                    return <span key={sIdx}>{span.text}</span>;
                  })}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="nw-ed-card" aria-labelledby="ed-lint-heading">
        <h2 id="ed-lint-heading" className="nw-ed-section-title">
          {copy.linterSection}
        </h2>
        {lintReport.diagnostics.length === 0 ? (
          <p className="nw-m">{copy.noLintIssues}</p>
        ) : (
          <ul className="nw-ed-diag-list">
            {lintReport.diagnostics.map((diag, idx) => (
              <li
                key={`${diag.ruleId}-${idx}`}
                className={`nw-ed-diag nw-ed-diag-${diag.severity}`}
              >
                <strong>
                  L{diag.line}:{diag.column} [{diag.ruleId}]
                </strong>{" "}
                {diag.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="nw-ed-card" aria-labelledby="ed-notes-heading">
        <div className="nw-ed-notes-head">
          <h2 id="ed-notes-heading" className="nw-ed-section-title">
            {copy.notesSection}
          </h2>
          <span
            className={
              signOff.canSignOff ? "nw-ed-badge-ok" : "nw-ed-badge-warn"
            }
          >
            {signOff.canSignOff ? copy.signOffReady : copy.signOffBlocked}
          </span>
        </div>

        <div className="nw-ed-note-form">
          <label className="nw-ed-field">
            <span>{copy.quoteLabel}</span>
            <input
              type="text"
              value={quoteInput}
              onChange={(e) => setQuoteInput(e.target.value)}
            />
          </label>
          <label className="nw-ed-field">
            <span>{copy.categoryLabel}</span>
            <select
              value={categoryInput}
              onChange={(e) =>
                setCategoryInput(e.target.value as MarginNoteCategory)
              }
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {copy.categories[cat]}
                </option>
              ))}
            </select>
          </label>
          <label className="nw-ed-field">
            <span>{copy.commentLabel}</span>
            <input
              type="text"
              value={commentInput}
              onChange={(e) => setCommentInput(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="nw-ed-btn-primary"
            onClick={handleAddNote}
          >
            {copy.addNoteButton}
          </button>
        </div>

        <ul className="nw-ed-notes-list">
          {reanchoredNotes.map(({ note, matchKind }) => (
            <li key={note.id} className="nw-ed-note-row">
              <div>
                <strong>{copy.categories[note.category]}</strong> ·{" "}
                <code>{note.anchor.exactQuote}</code> ({matchKind})
                <p>{note.comment}</p>
              </div>
              <select
                aria-label={note.id}
                value={note.status}
                onChange={(e) =>
                  handleStatusChange(note.id, e.target.value as MarginNoteStatus)
                }
              >
                {STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {copy.statuses[st]}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
