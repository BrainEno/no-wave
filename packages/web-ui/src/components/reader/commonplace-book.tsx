import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { articlePath, type Locale } from "@/lib/content.ts";
import { Link } from "@/lib/framework/link.tsx";
import type { ShelfRecord } from "@/lib/reading-shelf.ts";
import { commonplaceCopy, type CommonplaceCopy } from "@/lib/commonplace/commonplace-copy.ts";
import {
  applyMetaToEntries,
  buildCommonplaceBackup,
  collectCommonplaceEntries,
  createEmptyMetaStore,
  inspectCommonplaceBackup,
  loadCommonplaceMetaStore,
  MAX_BACKUP_BYTES,
  removeDossier,
  restoreCommonplaceBackup,
  saveCommonplaceMetaStore,
  updateEntryOverlay,
  upsertDossier,
  type CommonplaceBackupErrorReason,
  type CommonplaceBackupPreview,
  type CommonplaceEntry,
  type CommonplaceMetaStore,
  type ReviewStatus,
} from "@/lib/commonplace/commonplace-store.ts";
import {
  computeCommonplaceFacets,
  DEFAULT_COMMONPLACE_QUERY,
  searchCommonplaceEntries,
  type CommonplaceQuery,
  type CommonplaceSort,
} from "@/lib/commonplace/commonplace-search.ts";
import {
  applyResurfacingAction,
  buildDailyResurfacingDigest,
  type ResurfacingAction,
} from "@/lib/commonplace/commonplace-resurfacing.ts";
import {
  exportCommonplaceBibtex,
  exportCommonplaceCslJson,
  exportCommonplaceEpub,
  exportCommonplaceMarkdown,
  exportCommonplaceObsidianMarkdown,
} from "@/lib/commonplace/commonplace-export.ts";

function triggerDownload(filename: string, data: string | Uint8Array, mimeType: string): boolean {
  let url: string | null = null;
  try {
    const parts: BlobPart[] =
      typeof data === "string"
        ? [data]
        : [new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as unknown as BlobPart];
    const blob = new Blob(parts, { type: mimeType });
    url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    const revokeTarget = url;
    window.setTimeout(() => {
      URL.revokeObjectURL(revokeTarget);
    }, 1000);
    return true;
  } catch {
    if (url) {
      URL.revokeObjectURL(url);
    }
    return false;
  }
}

function restoreErrorMessage(copy: CommonplaceCopy, reason: CommonplaceBackupErrorReason): string {
  switch (reason) {
    case "too_large":
      return copy.restoreErrTooLarge;
    case "invalid_json":
      return copy.restoreErrInvalidJson;
    case "unsupported_version":
      return copy.restoreErrUnsupportedVersion;
    case "quota_exceeded":
      return copy.restoreErrQuotaExceeded;
    case "storage_error":
    default:
      return copy.restoreErrStorage;
  }
}

interface PendingBackupRestore {
  readonly filename: string;
  readonly rawJson: string;
  readonly preview: Extract<CommonplaceBackupPreview, { ok: true }>;
}

export interface CommonplaceBookProps {
  readonly locale: Locale;
  readonly shelfEntries: readonly ShelfRecord[];
}

export function CommonplaceBook({ locale, shelfEntries }: CommonplaceBookProps) {
  const copy = commonplaceCopy(locale);
  const [meta, setMeta] = useState<CommonplaceMetaStore>(() => createEmptyMetaStore());
  const [entries, setEntries] = useState<CommonplaceEntry[]>([]);
  const [query, setQuery] = useState<CommonplaceQuery>({ ...DEFAULT_COMMONPLACE_QUERY });
  const [newDossierTitle, setNewDossierTitle] = useState("");
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [pendingRestore, setPendingRestore] = useState<PendingBackupRestore | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      const storage = window.localStorage;
      const loadedMeta = loadCommonplaceMetaStore(storage);
      setMeta(loadedMeta);
      setEntries(collectCommonplaceEntries(storage, shelfEntries, loadedMeta, locale));
      setStorageAvailable(true);
    } catch {
      setStorageAvailable(false);
    }
  }, [locale, shelfEntries]);

  function commitMeta(next: CommonplaceMetaStore): boolean {
    let saved = false;
    try {
      saved = saveCommonplaceMetaStore(window.localStorage, next);
    } catch {
      saved = false;
    }
    if (!saved) {
      setErrorMessage(copy.storageSaveError);
      return false;
    }
    setErrorMessage("");
    setMeta(next);
    setEntries((prev) => applyMetaToEntries(prev, next));
    return true;
  }

  function handleRestoreFileChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setErrorMessage("");
    setStatusMessage("");

    if (file.size > MAX_BACKUP_BYTES) {
      setPendingRestore(null);
      setErrorMessage(copy.restoreErrTooLarge);
      return;
    }

    void file
      .text()
      .then((rawJson) => {
        let storage: Storage | null = null;
        try {
          storage = window.localStorage;
        } catch {
          storage = null;
        }
        const preview = inspectCommonplaceBackup(rawJson, storage, meta);
        if (!preview.ok) {
          setPendingRestore(null);
          setErrorMessage(restoreErrorMessage(copy, preview.reason));
          return;
        }
        setPendingRestore({ filename: file.name, rawJson, preview });
      })
      .catch(() => {
        setPendingRestore(null);
        setErrorMessage(copy.restoreErrReadFile);
      });
  }

  function handleConfirmRestore(): void {
    if (!pendingRestore) return;
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    const result = restoreCommonplaceBackup(pendingRestore.rawJson, storage, meta);
    if (!result.ok) {
      setErrorMessage(restoreErrorMessage(copy, result.reason));
      return;
    }
    setPendingRestore(null);
    setErrorMessage("");
    setMeta(result.meta);
    if (storage) {
      setEntries(collectCommonplaceEntries(storage, shelfEntries, result.meta, locale));
    }
    setStatusMessage(copy.restoreSuccess(result.importedPassages, result.importedDossiers));
  }

  const hits = useMemo(() => searchCommonplaceEntries(entries, query), [entries, query]);
  const facets = useMemo(() => computeCommonplaceFacets(entries), [entries]);
  const digest = useMemo(() => buildDailyResurfacingDigest(entries, { limit: 3 }), [entries]);
  const visibleEntries = useMemo(() => hits.map((h) => h.entry), [hits]);

  function handleReviewAction(entry: CommonplaceEntry, action: ResurfacingAction): void {
    const next = updateEntryOverlay(meta, entry.key, entry.passage.createdAt, (cur) => ({
      ...cur,
      review: applyResurfacingAction(cur.review, action),
    }));
    commitMeta(next);
  }

  function handleToggleFavorite(entry: CommonplaceEntry): void {
    const next = updateEntryOverlay(meta, entry.key, entry.passage.createdAt, (cur) => ({
      ...cur,
      favorite: !cur.favorite,
    }));
    commitMeta(next);
  }

  function handleToggleDossier(entry: CommonplaceEntry, dossierId: string): void {
    const next = updateEntryOverlay(meta, entry.key, entry.passage.createdAt, (cur) => {
      const exists = cur.dossierIds.includes(dossierId);
      return {
        ...cur,
        dossierIds: exists
          ? cur.dossierIds.filter((id) => id !== dossierId)
          : [...cur.dossierIds, dossierId],
      };
    });
    commitMeta(next);
  }

  function handleAddTag(entry: CommonplaceEntry): void {
    const raw = (tagDrafts[entry.key] ?? "").trim();
    if (!raw) return;
    const next = updateEntryOverlay(meta, entry.key, entry.passage.createdAt, (cur) => ({
      ...cur,
      tags: [...cur.tags, raw],
    }));
    if (commitMeta(next)) {
      setTagDrafts((prev) => ({ ...prev, [entry.key]: "" }));
    }
  }

  function handleRemoveTag(entry: CommonplaceEntry, tag: string): void {
    const next = updateEntryOverlay(meta, entry.key, entry.passage.createdAt, (cur) => ({
      ...cur,
      tags: cur.tags.filter((t) => t !== tag),
    }));
    commitMeta(next);
  }

  function handleCreateDossier(): void {
    const res = upsertDossier(meta, { title: newDossierTitle });
    if ("store" in res && commitMeta(res.store)) {
      setNewDossierTitle("");
    }
  }

  function handleDeleteDossier(dossierId: string): void {
    const next = removeDossier(meta, dossierId);
    if (commitMeta(next) && query.dossierId === dossierId) {
      setQuery((prev) => ({ ...prev, dossierId: null }));
    }
  }

  function handleExport(kind: "obsidian" | "markdown" | "bibtex" | "csl" | "epub" | "backup"): void {
    const target = visibleEntries.length > 0 ? visibleEntries : entries;
    if (target.length === 0) return;
    setErrorMessage("");
    let ok = false;
    try {
      switch (kind) {
        case "obsidian":
          ok = triggerDownload(
            "nowave-commonplace-obsidian.md",
            exportCommonplaceObsidianMarkdown(target, { dossiers: meta.dossiers }),
            "text/markdown;charset=utf-8",
          );
          if (ok) setStatusMessage(copy.exportedStatus(copy.exportObsidian, target.length));
          break;
        case "markdown":
          ok = triggerDownload(
            "nowave-commonplace.md",
            exportCommonplaceMarkdown(target, { locale }),
            "text/markdown;charset=utf-8",
          );
          if (ok) setStatusMessage(copy.exportedStatus(copy.exportMarkdown, target.length));
          break;
        case "bibtex":
          ok = triggerDownload(
            "nowave-commonplace.bib",
            exportCommonplaceBibtex(target),
            "application/x-bibtex;charset=utf-8",
          );
          if (ok) setStatusMessage(copy.exportedStatus(copy.exportBibtex, target.length));
          break;
        case "csl":
          ok = triggerDownload(
            "nowave-commonplace.csl.json",
            exportCommonplaceCslJson(target),
            "application/json;charset=utf-8",
          );
          if (ok) setStatusMessage(copy.exportedStatus(copy.exportCsl, target.length));
          break;
        case "epub": {
          const pkg = exportCommonplaceEpub(target, { locale });
          ok = triggerDownload(pkg.filename, pkg.archiveBytes, "application/epub+zip");
          if (ok) setStatusMessage(copy.exportedStatus(copy.exportEpub, target.length));
          break;
        }
        case "backup":
          ok = triggerDownload(
            "nowave-commonplace-backup.json",
            JSON.stringify(buildCommonplaceBackup(entries, meta), null, 2),
            "application/json;charset=utf-8",
          );
          if (ok) setStatusMessage(copy.exportedStatus(copy.exportBackup, entries.length));
          break;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      setErrorMessage(copy.exportFailed);
    }
  }

  const restoreBlock = (
    <div className="nw-cp-restore">
      <h4>{copy.restoreHeading}</h4>
      <div className="nw-cp-actions">
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="nw-cp-file-input"
          aria-label={copy.restorePickFile}
          onChange={handleRestoreFileChange}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={!storageAvailable}
        >
          {copy.restorePickFile}
        </button>
      </div>
      {pendingRestore ? (
        <div className="nw-cp-preview" role="region" aria-label={copy.restoreHeading}>
          <p className="nw-m">
            {pendingRestore.filename} ·{" "}
            {copy.restorePreviewSummary(
              pendingRestore.preview.newPassages,
              pendingRestore.preview.updatedPassages,
              pendingRestore.preview.skippedPassages,
              pendingRestore.preview.newDossiers,
            )}
          </p>
          <div className="nw-cp-actions">
            <button type="button" className="nw-btn" onClick={handleConfirmRestore}>
              {copy.restoreConfirm}
            </button>
            <button type="button" onClick={() => setPendingRestore(null)}>
              {copy.restoreCancel}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <section className="nw-cp-section" aria-label={copy.heading}>
      <header className="nw-cp-header">
        <h2>{copy.heading}</h2>
        <p className="nw-m">{copy.lead}</p>
        {entries.length > 0 ? (
          <p className="nw-cp-stats">{copy.statsLine(facets.total, facets.works.length, facets.withNotes)}</p>
        ) : null}
      </header>

      {!storageAvailable ? (
        <p className="nw-cp-alert" role="alert">
          {copy.storageUnavailableNotice}
        </p>
      ) : null}

      {errorMessage ? (
        <p className="nw-cp-alert" role="alert">
          {errorMessage}
        </p>
      ) : null}

      {entries.length === 0 ? (
        <div className="nw-cp-empty">
          <h3>{copy.emptyTitle}</h3>
          <p className="nw-m">{copy.emptyBody}</p>
          {restoreBlock}
          {statusMessage ? (
            <p className="nw-m" role="status" aria-live="polite">
              {statusMessage}
            </p>
          ) : null}
        </div>
      ) : (
        <>
          <div className="nw-cp-daily">
            <div className="nw-cp-daily-head">
              <h3>{copy.dailyHeading}</h3>
              <span className="nw-m">{copy.dailySummary(digest.dueCount, digest.reviewedTotal)}</span>
            </div>
            {digest.selected.length === 0 ? (
              <p className="nw-m">{copy.dailyEmpty}</p>
            ) : (
              <ul className="nw-cp-daily-list">
                {digest.selected.map((entry) => (
                  <li key={`daily-${entry.key}`} className="nw-cp-card">
                    <blockquote className="nw-cp-quote">{entry.passage.text}</blockquote>
                    {entry.passage.note ? (
                      <p className="nw-cp-note">
                        <span>{copy.notePrefix}: </span>
                        {entry.passage.note}
                      </p>
                    ) : null}
                    <div className="nw-cp-meta">
                      <span>{entry.workTitle}</span>
                      {entry.authorName ? <span>{entry.authorName}</span> : null}
                      <span>{copy.intervalDays(entry.review.intervalDays)}</span>
                    </div>
                    <div className="nw-cp-actions">
                      <button type="button" className="nw-btn" onClick={() => handleReviewAction(entry, "keep")}>
                        {copy.actionKeep}
                      </button>
                      <button type="button" onClick={() => handleReviewAction(entry, "resurface_soon")}>
                        {copy.actionSoon}
                      </button>
                      <button type="button" onClick={() => handleReviewAction(entry, "archive")}>
                        {copy.actionArchive}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="nw-cp-dossiers">
            <h3>{copy.dossiersHeading}</h3>
            <div className="nw-cp-dossier-create">
              <input
                type="text"
                value={newDossierTitle}
                onChange={(e) => setNewDossierTitle(e.target.value)}
                placeholder={copy.dossierPlaceholder}
                aria-label={copy.dossierPlaceholder}
              />
              <button type="button" className="nw-btn" onClick={handleCreateDossier} disabled={!newDossierTitle.trim()}>
                {copy.dossierCreate}
              </button>
            </div>
            {meta.dossiers.length === 0 ? (
              <p className="nw-m">{copy.dossierEmpty}</p>
            ) : (
              <div className="nw-cp-dossier-chips" role="group" aria-label={copy.dossiersHeading}>
                {meta.dossiers.map((dossier) => (
                  <span key={dossier.id} className="nw-cp-chip-wrap">
                    <button
                      type="button"
                      className="nw-cp-chip"
                      aria-pressed={query.dossierId === dossier.id}
                      onClick={() =>
                        setQuery((prev) => ({
                          ...prev,
                          dossierId: prev.dossierId === dossier.id ? null : dossier.id,
                        }))
                      }
                    >
                      {dossier.title}
                    </button>
                    <button
                      type="button"
                      className="nw-cp-chip-del"
                      aria-label={`${copy.dossierDelete}: ${dossier.title}`}
                      onClick={() => handleDeleteDossier(dossier.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="nw-cp-controls">
            <label>
              <span>{copy.searchLabel}</span>
              <input
                type="search"
                value={query.text}
                onChange={(e) => setQuery((prev) => ({ ...prev, text: e.target.value }))}
                placeholder={copy.searchPlaceholder}
              />
            </label>
            <label>
              <span>{copy.sortLabel}</span>
              <select
                value={query.sort}
                onChange={(e) => setQuery((prev) => ({ ...prev, sort: e.target.value as CommonplaceSort }))}
              >
                <option value="newest">{copy.sortNewest}</option>
                <option value="oldest">{copy.sortOldest}</option>
                <option value="relevance">{copy.sortRelevance}</option>
                <option value="work">{copy.sortWork}</option>
                <option value="due">{copy.sortDue}</option>
              </select>
            </label>
            <select
              aria-label={copy.filterAllWorks}
              value={query.slug ?? ""}
              onChange={(e) => setQuery((prev) => ({ ...prev, slug: e.target.value || null }))}
            >
              <option value="">{copy.filterAllWorks}</option>
              {facets.works.map((w) => (
                <option key={w.slug} value={w.slug}>
                  {w.title} ({w.count})
                </option>
              ))}
            </select>
            <select
              aria-label={copy.filterAllStatus}
              value={query.reviewStatus}
              onChange={(e) =>
                setQuery((prev) => ({ ...prev, reviewStatus: e.target.value as ReviewStatus | "all" }))
              }
            >
              <option value="all">{copy.filterAllStatus}</option>
              <option value="active">{copy.filterActiveOnly}</option>
              <option value="archived">{copy.filterArchivedOnly}</option>
            </select>
            <button
              type="button"
              aria-pressed={query.hasNoteOnly}
              onClick={() => setQuery((prev) => ({ ...prev, hasNoteOnly: !prev.hasNoteOnly }))}
            >
              {copy.filterNotesOnly}
            </button>
            <button
              type="button"
              aria-pressed={query.favoritesOnly}
              onClick={() => setQuery((prev) => ({ ...prev, favoritesOnly: !prev.favoritesOnly }))}
            >
              {copy.filterFavoritesOnly}
            </button>
            <button type="button" onClick={() => setQuery({ ...DEFAULT_COMMONPLACE_QUERY })}>
              {copy.resetFilters}
            </button>
          </div>

          {hits.length === 0 ? (
            <p className="nw-m">{copy.noMatches}</p>
          ) : (
            <ul className="nw-cp-list">
              {hits.map(({ entry }) => (
                <li key={entry.key} className="nw-cp-card">
                  <blockquote className="nw-cp-quote">{entry.passage.text}</blockquote>
                  {entry.passage.note ? (
                    <p className="nw-cp-note">
                      <span>{copy.notePrefix}: </span>
                      {entry.passage.note}
                    </p>
                  ) : null}
                  <div className="nw-cp-meta">
                    <Link href={articlePath(entry.slug, entry.locale)}>{entry.workTitle}</Link>
                    {entry.authorName ? <span>{entry.authorName}</span> : null}
                    {entry.favorite ? <span className="nw-cp-fav">{copy.favoriteBadge}</span> : null}
                  </div>
                  <div className="nw-cp-tags">
                    {entry.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="nw-cp-tag"
                        aria-label={copy.tagRemove(tag)}
                        onClick={() => handleRemoveTag(entry, tag)}
                      >
                        #{tag} ×
                      </button>
                    ))}
                    <input
                      type="text"
                      value={tagDrafts[entry.key] ?? ""}
                      onChange={(e) => setTagDrafts((prev) => ({ ...prev, [entry.key]: e.target.value }))}
                      placeholder={copy.tagPlaceholder}
                      aria-label={copy.tagPlaceholder}
                    />
                    <button type="button" onClick={() => handleAddTag(entry)}>
                      {copy.tagAdd}
                    </button>
                  </div>
                  {meta.dossiers.length > 0 ? (
                    <div className="nw-cp-assign" role="group" aria-label={copy.dossierAssignLabel}>
                      {meta.dossiers.map((dossier) => (
                        <button
                          key={dossier.id}
                          type="button"
                          className="nw-cp-chip"
                          aria-pressed={entry.dossierIds.includes(dossier.id)}
                          onClick={() => handleToggleDossier(entry, dossier.id)}
                        >
                          {dossier.title}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <div className="nw-cp-actions">
                    <button type="button" onClick={() => handleToggleFavorite(entry)}>
                      {entry.favorite ? copy.actionUnfavorite : copy.actionFavorite}
                    </button>
                    {entry.review.status === "archived" ? (
                      <button type="button" onClick={() => handleReviewAction(entry, "restore")}>
                        {copy.actionRestore}
                      </button>
                    ) : (
                      <button type="button" onClick={() => handleReviewAction(entry, "archive")}>
                        {copy.actionArchive}
                      </button>
                    )}
                    <Link href={articlePath(entry.slug, entry.locale)}>{copy.openWork}</Link>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="nw-cp-export">
            <h3>{copy.exportHeading}</h3>
            <div className="nw-cp-actions">
              <button type="button" onClick={() => handleExport("obsidian")}>
                {copy.exportObsidian}
              </button>
              <button type="button" onClick={() => handleExport("markdown")}>
                {copy.exportMarkdown}
              </button>
              <button type="button" onClick={() => handleExport("bibtex")}>
                {copy.exportBibtex}
              </button>
              <button type="button" onClick={() => handleExport("csl")}>
                {copy.exportCsl}
              </button>
              <button type="button" className="nw-btn" onClick={() => handleExport("epub")}>
                {copy.exportEpub}
              </button>
              <button type="button" onClick={() => handleExport("backup")}>
                {copy.exportBackup}
              </button>
            </div>
            {restoreBlock}
            {statusMessage ? (
              <p className="nw-m" role="status" aria-live="polite">
                {statusMessage}
              </p>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
