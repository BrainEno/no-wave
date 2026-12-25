import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Locale } from "../../lib/content.ts";
import {
  auditLiteraryIssue,
  exportIssueBibTeX,
  exportIssueColophonMarkdown,
  reorderIssueEntries,
  type IssueEntryInput,
  type LiteraryIssueDraft,
  type LiterarySectionKind,
} from "../../lib/publishing/issue-curation.ts";
import { buildEpubPackage } from "../../lib/publishing/epub-builder.ts";
import { buildPrintMonographHtml } from "../../lib/publishing/print-monograph.ts";
import { getPublishingStudioCopy } from "../../lib/publishing/publishing-copy.ts";

interface CatalogueArticleRow {
  readonly id: string;
  readonly workId?: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitle?: string | null;
  readonly standfirst?: string | null;
  readonly locale: Locale;
  readonly status?: string;
  readonly wordCount?: number;
  readonly bodyText?: string;
  readonly author?: {
    readonly username?: string;
    readonly displayName?: string;
  };
}

const SECTION_KINDS: readonly LiterarySectionKind[] = [
  "preface",
  "essay",
  "fiction",
  "poetry",
  "criticism",
  "translation",
  "interview",
  "dossier",
];

function triggerDownload(
  filename: string,
  content: Uint8Array | string,
  mimeType: string,
): void {
  const blobPart: BlobPart =
    typeof content === "string"
      ? content
      : new Uint8Array(content.buffer, content.byteOffset, content.byteLength)
          .slice();
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function toIssueEntry(
  row: CatalogueArticleRow,
  fallbackAuthor: { readonly username: string; readonly displayName: string },
): IssueEntryInput {
  const paragraphs = (row.bodyText ?? row.standfirst ?? row.title)
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const words =
    typeof row.wordCount === "number" && row.wordCount > 0
      ? row.wordCount
      : paragraphs.join("").length;

  return {
    id: row.id,
    workId: row.workId,
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle ?? undefined,
    standfirst: row.standfirst ?? undefined,
    locale: row.locale === "en" ? "en" : "zh-CN",
    section: "essay",
    contributors: [
      {
        username: row.author?.username || fallbackAuthor.username,
        displayName: row.author?.displayName || fallbackAuthor.displayName,
        role: "author",
      },
    ],
    wordCount: Math.max(1, words),
    paragraphs: paragraphs.length > 0 ? paragraphs : [row.title],
  };
}

export interface IssueCuratorWorkbenchProps {
  readonly locale?: Locale;
}

export function IssueCuratorWorkbench({
  locale = "zh-CN",
}: IssueCuratorWorkbenchProps) {
  const copy = getPublishingStudioCopy(locale);

  const [catalogue, setCatalogue] = useState<CatalogueArticleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [authorInfo, setAuthorInfo] = useState({
    username: "editor",
    displayName: copy.defaultEditorName,
  });

  const [title, setTitle] = useState(
    copy.defaultIssueTitle,
  );
  const [subtitle, setSubtitle] = useState("");
  const [volumeNumber, setVolumeNumber] = useState(1);
  const [issueNumber, setIssueNumber] = useState(1);
  const [publicationDate, setPublicationDate] = useState("2026-12-25");
  const [issn, setIssn] = useState("");
  const [isbn, setIsbn] = useState("");
  const [editorialNote, setEditorialNote] = useState("");
  const [colophonNote, setColophonNote] = useState("");
  const [selectedEntries, setSelectedEntries] = useState<IssueEntryInput[]>([]);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const loadCatalogue = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setLoadError(false);
    try {
      const [sessionRes, articlesRes] = await Promise.all([
        fetch("/api/authoring/session", { credentials: "same-origin" }),
        fetch("/api/authoring/articles?limit=100", {
          credentials: "same-origin",
        }),
      ]);
      if (seq !== requestSeqRef.current) return;

      if (sessionRes.ok) {
        const sessionJson = (await sessionRes.json()) as {
          user?: { username?: string; displayName?: string };
        };
        if (sessionJson.user?.username) {
          setAuthorInfo({
            username: sessionJson.user.username,
            displayName:
              sessionJson.user.displayName || sessionJson.user.username,
          });
        }
      }

      if (!articlesRes.ok) {
        setCatalogue([]);
        setLoadError(true);
        return;
      }
      const data = (await articlesRes.json()) as {
        data?: CatalogueArticleRow[];
        items?: CatalogueArticleRow[];
      };
      const rows = Array.isArray(data.data)
        ? data.data
        : Array.isArray(data.items)
          ? data.items
          : [];
      setCatalogue(rows);
    } catch {
      if (seq !== requestSeqRef.current) return;
      setCatalogue([]);
      setLoadError(true);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadCatalogue();
  }, [loadCatalogue]);

  const selectedIds = useMemo(
    () => new Set(selectedEntries.map((entry) => entry.id)),
    [selectedEntries],
  );

  const issueDraft: LiteraryIssueDraft = useMemo(
    () => ({
      id: `issue-v${volumeNumber}-n${issueNumber}`,
      slug: `v${volumeNumber}-n${issueNumber}`,
      title: title.trim() || copy.heading,
      subtitle: subtitle.trim() || undefined,
      volumeNumber,
      issueNumber,
      publicationDate,
      locale,
      publisherName: copy.defaultPublisherName,
      siteOrigin:
        typeof window !== "undefined"
          ? window.location.origin
          : "https://nowave.example",
      issn: issn.trim() || undefined,
      isbn: isbn.trim() || undefined,
      editorialNote: editorialNote.trim() || undefined,
      colophonNote: colophonNote.trim() || undefined,
      editors: [
        {
          username: authorInfo.username,
          displayName: authorInfo.displayName,
          role: "editor",
        },
      ],
      entries: selectedEntries,
    }),
    [
      authorInfo,
      colophonNote,
      copy.defaultPublisherName,
      copy.heading,
      editorialNote,
      isbn,
      issn,
      issueNumber,
      locale,
      publicationDate,
      selectedEntries,
      subtitle,
      title,
      volumeNumber,
    ],
  );

  const audit = useMemo(() => auditLiteraryIssue(issueDraft), [issueDraft]);

  const handleAdd = (row: CatalogueArticleRow) => {
    if (selectedIds.has(row.id)) return;
    setSelectedEntries((prev) => [...prev, toIssueEntry(row, authorInfo)]);
  };

  const handleRemove = (id: string) => {
    setSelectedEntries((prev) => prev.filter((item) => item.id !== id));
  };

  const handleMove = (index: number, delta: number) => {
    setSelectedEntries((prev) => reorderIssueEntries(prev, index, index + delta));
  };

  const handleSectionChange = (id: string, section: LiterarySectionKind) => {
    setSelectedEntries((prev) =>
      prev.map((item) => (item.id === id ? { ...item, section } : item)),
    );
  };

  const handleExportEpub = () => {
    if (selectedEntries.length === 0) return;
    const pkg = buildEpubPackage(issueDraft);
    triggerDownload(pkg.filename, pkg.archiveBytes, "application/epub+zip");
    setExportNotice(copy.exportSuccessEpub);
  };

  const handleExportPrint = () => {
    if (selectedEntries.length === 0) return;
    const monograph = buildPrintMonographHtml(issueDraft);
    triggerDownload(monograph.filename, monograph.html, "text/html;charset=utf-8");
    setExportNotice(copy.exportSuccessPrint);
  };

  const handleExportBibtex = () => {
    if (selectedEntries.length === 0) return;
    const bib = exportIssueBibTeX(issueDraft);
    triggerDownload(
      `nowave-v${volumeNumber}-n${issueNumber}.bib`,
      bib,
      "application/x-bibtex;charset=utf-8",
    );
    setExportNotice(copy.exportSuccessBibtex);
  };

  const handleExportColophon = () => {
    const md = exportIssueColophonMarkdown(issueDraft);
    triggerDownload(
      `nowave-v${volumeNumber}-n${issueNumber}-colophon.md`,
      md,
      "text/markdown;charset=utf-8",
    );
    setExportNotice(copy.exportSuccessColophon);
  };

  return (
    <div className="nw-pub-studio" data-testid="issue-curator-workbench">
      <header className="nw-pub-header">
        <p className="nw-kicker">{copy.kicker}</p>
        <h1 className="nw-pub-title">{copy.heading}</h1>
        <p className="nw-pub-lead">{copy.lead}</p>
      </header>

      <section className="nw-pub-card" aria-labelledby="pub-meta-heading">
        <h2 id="pub-meta-heading" className="nw-pub-section-title">
          {copy.metadataSection}
        </h2>
        <div className="nw-pub-grid">
          <label className="nw-pub-field">
            <span>{copy.titleLabel}</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="nw-pub-field">
            <span>{copy.subtitleLabel}</span>
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
            />
          </label>
          <label className="nw-pub-field">
            <span>{copy.volumeLabel}</span>
            <input
              type="number"
              min={1}
              value={volumeNumber}
              onChange={(e) =>
                setVolumeNumber(Math.max(1, Number(e.target.value) || 1))
              }
            />
          </label>
          <label className="nw-pub-field">
            <span>{copy.issueLabel}</span>
            <input
              type="number"
              min={1}
              value={issueNumber}
              onChange={(e) =>
                setIssueNumber(Math.max(1, Number(e.target.value) || 1))
              }
            />
          </label>
          <label className="nw-pub-field">
            <span>{copy.dateLabel}</span>
            <input
              type="date"
              value={publicationDate}
              onChange={(e) => setPublicationDate(e.target.value)}
            />
          </label>
          <label className="nw-pub-field">
            <span>{copy.issnLabel}</span>
            <input
              type="text"
              value={issn}
              onChange={(e) => setIssn(e.target.value)}
            />
          </label>
          <label className="nw-pub-field">
            <span>{copy.isbnLabel}</span>
            <input
              type="text"
              value={isbn}
              onChange={(e) => setIsbn(e.target.value)}
            />
          </label>
        </div>
        <div className="nw-pub-textareas">
          <label className="nw-pub-field">
            <span>{copy.editorialNoteLabel}</span>
            <textarea
              rows={3}
              value={editorialNote}
              onChange={(e) => setEditorialNote(e.target.value)}
            />
          </label>
          <label className="nw-pub-field">
            <span>{copy.colophonNoteLabel}</span>
            <textarea
              rows={2}
              value={colophonNote}
              onChange={(e) => setColophonNote(e.target.value)}
            />
          </label>
        </div>
      </section>

      <section className="nw-pub-card" aria-labelledby="pub-curation-heading">
        <h2 id="pub-curation-heading" className="nw-pub-section-title">
          {copy.curationSection}
        </h2>
        <div className="nw-pub-columns">
          <div className="nw-pub-pane">
            <h3 className="nw-pub-pane-title">{copy.availableWorksHeading}</h3>
            {loading ? (
              <p className="nw-m">{copy.loadingCatalogue}</p>
            ) : loadError ? (
              <div className="nw-pub-error">
                <p>{copy.loadError}</p>
                <button
                  type="button"
                  className="nw-pub-btn"
                  onClick={() => void loadCatalogue()}
                >
                  {copy.retry}
                </button>
              </div>
            ) : (
              <ul className="nw-pub-list">
                {catalogue.map((row) => {
                  const added = selectedIds.has(row.id);
                  return (
                    <li key={row.id} className="nw-pub-row">
                      <div className="nw-pub-row-info">
                        <strong>{row.title}</strong>
                        <span className="nw-m">{row.locale}</span>
                      </div>
                      <button
                        type="button"
                        className="nw-pub-btn"
                        disabled={added}
                        onClick={() => handleAdd(row)}
                      >
                        {copy.addEntry}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="nw-pub-pane">
            <h3 className="nw-pub-pane-title">{copy.selectedWorksHeading}</h3>
            {selectedEntries.length === 0 ? (
              <p className="nw-m">{copy.emptySelection}</p>
            ) : (
              <ol className="nw-pub-list">
                {selectedEntries.map((entry, idx) => (
                  <li key={entry.id} className="nw-pub-row">
                    <div className="nw-pub-row-info">
                      <strong>{entry.title}</strong>
                      <label className="nw-pub-inline-select">
                        <span className="nw-sr">{copy.sectionLabel}</span>
                        <select
                          value={entry.section}
                          onChange={(e) =>
                            handleSectionChange(
                              entry.id,
                              e.target.value as LiterarySectionKind,
                            )
                          }
                        >
                          {SECTION_KINDS.map((kind) => (
                            <option key={kind} value={kind}>
                              {copy.sectionNames[kind]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="nw-pub-row-actions">
                      <button
                        type="button"
                        className="nw-pub-btn-ghost"
                        disabled={idx === 0}
                        onClick={() => handleMove(idx, -1)}
                      >
                        {copy.moveUp}
                      </button>
                      <button
                        type="button"
                        className="nw-pub-btn-ghost"
                        disabled={idx === selectedEntries.length - 1}
                        onClick={() => handleMove(idx, 1)}
                      >
                        {copy.moveDown}
                      </button>
                      <button
                        type="button"
                        className="nw-pub-btn-danger"
                        onClick={() => handleRemove(entry.id)}
                      >
                        {copy.removeEntry}
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </section>

      <section className="nw-pub-card" aria-labelledby="pub-audit-heading">
        <div className="nw-pub-audit-head">
          <h2 id="pub-audit-heading" className="nw-pub-section-title">
            {copy.auditSection}
          </h2>
          <span
            className={
              audit.readyToPublish ? "nw-pub-badge-ok" : "nw-pub-badge-warn"
            }
          >
            {audit.readyToPublish ? copy.readyBadge : copy.blockedBadge} ·{" "}
            {audit.readinessScore}/100
          </span>
        </div>

        <dl className="nw-pub-kpis">
          <div>
            <dt>{copy.totalEntriesLabel}</dt>
            <dd>{audit.entryCount}</dd>
          </div>
          <div>
            <dt>{copy.totalWordsLabel}</dt>
            <dd>{audit.totalWords}</dd>
          </div>
          <div>
            <dt>{copy.totalMinutesLabel}</dt>
            <dd>{audit.totalReadingMinutes}</dd>
          </div>
          <div>
            <dt>{copy.contributorsLabel}</dt>
            <dd>{audit.contributorCount}</dd>
          </div>
        </dl>

        {audit.findings.length > 0 ? (
          <ul className="nw-pub-findings">
            {audit.findings.map((finding, idx) => (
              <li
                key={`${finding.code}-${idx}`}
                className={`nw-pub-finding nw-pub-finding-${finding.severity}`}
              >
                <strong>{finding.code}</strong>: {finding.detail}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="nw-pub-card" aria-labelledby="pub-export-heading">
        <h2 id="pub-export-heading" className="nw-pub-section-title">
          {copy.exportSection}
        </h2>
        <div className="nw-pub-export-bar">
          <button
            type="button"
            className="nw-pub-btn-primary"
            disabled={selectedEntries.length === 0}
            onClick={handleExportEpub}
          >
            {copy.downloadEpub}
          </button>
          <button
            type="button"
            className="nw-pub-btn"
            disabled={selectedEntries.length === 0}
            onClick={handleExportPrint}
          >
            {copy.downloadPrintHtml}
          </button>
          <button
            type="button"
            className="nw-pub-btn"
            disabled={selectedEntries.length === 0}
            onClick={handleExportBibtex}
          >
            {copy.downloadBibtex}
          </button>
          <button
            type="button"
            className="nw-pub-btn"
            onClick={handleExportColophon}
          >
            {copy.downloadColophonMd}
          </button>
        </div>
        {exportNotice ? (
          <p role="status" className="nw-pub-status">
            {exportNotice}
          </p>
        ) : null}
      </section>
    </div>
  );
}
