import { useCallback, useEffect, useMemo, useState } from 'react';
import { REVISIONS_COPY } from '@/lib/creator-desk-copy.ts';
import {
  diffParagraphs,
  SNAPSHOT_REASON_LABELS,
  type ArticleRevisionFull,
  type ArticleRevisionSummary,
} from '@/lib/creator-rights.ts';
import type { LexicalEditorStateJson } from '@/lib/lexical-article-state.ts';

export interface ArticleRevisionsPanelProps {
  readonly articleId: string | null;
  readonly locale: 'zh-CN' | 'zh-TW' | 'en';
  readonly currentTitle: string;
  readonly currentSummary: string;
  readonly currentWorkType: 'novel' | 'poetry' | 'other';
  readonly currentPlainText: string;
  readonly readEditorStateJson: () => string;
  readonly onRestoreRevision: (revision: {
    readonly title: string;
    readonly summary: string;
    readonly workType: 'novel' | 'poetry' | 'other';
    readonly editorState: LexicalEditorStateJson;
  }) => void;
  readonly revisionVersion: number;
}

export function ArticleRevisionsPanel({
  articleId,
  locale,
  currentTitle,
  currentSummary,
  currentWorkType,
  currentPlainText,
  readEditorStateJson,
  onRestoreRevision,
  revisionVersion,
}: ArticleRevisionsPanelProps) {
  const [revisions, setRevisions] = useState<readonly ArticleRevisionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [selected, setSelected] = useState<ArticleRevisionFull | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadRevisions = useCallback(async () => {
    if (!articleId) {
      setRevisions([]);
      setSelected(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await fetch(
        `/api/authoring/trust?kind=revisions&articleId=${encodeURIComponent(articleId)}&locale=${encodeURIComponent(locale)}&limit=30`,
        { credentials: 'same-origin', cache: 'no-store' },
      );
      if (!response.ok) {
        throw new Error(REVISIONS_COPY.loadError);
      }
      const payload = (await response.json()) as {
        data?: { revisions?: ArticleRevisionSummary[] };
      };
      setRevisions(payload.data?.revisions ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : REVISIONS_COPY.loadFallbackError);
    } finally {
      setLoading(false);
    }
  }, [articleId, locale]);

  useEffect(() => {
    void loadRevisions();
  }, [loadRevisions, revisionVersion]);

  async function inspectRevision(revisionId: string) {
    if (!articleId) return;
    setLoadingDetail(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(
        `/api/authoring/trust?kind=revision&articleId=${encodeURIComponent(articleId)}&revisionId=${encodeURIComponent(revisionId)}`,
        { credentials: 'same-origin', cache: 'no-store' },
      );
      if (!response.ok) {
        throw new Error(REVISIONS_COPY.detailError);
      }
      const payload = (await response.json()) as {
        data?: { revision?: ArticleRevisionFull };
      };
      setSelected(payload.data?.revision ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : REVISIONS_COPY.detailFallbackError);
    } finally {
      setLoadingDetail(false);
    }
  }

  async function saveCheckpoint() {
    if (!articleId || savingCheckpoint) return;
    setSavingCheckpoint(true);
    setError('');
    setNotice('');
    try {
      const contentJson = readEditorStateJson();
      const response = await fetch('/api/authoring/trust', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          origin: window.location.origin,
        },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({
          intent: 'create_revision',
          articleId,
          locale,
          title: currentTitle,
          summary: currentSummary,
          workType: currentWorkType,
          contentJson,
          plainText: currentPlainText,
          snapshotReason: 'checkpoint',
          label: checkpointLabel.trim() || REVISIONS_COPY.defaultCheckpointLabel,
        }),
      });
      if (!response.ok) {
        throw new Error(REVISIONS_COPY.checkpointError);
      }
      setCheckpointLabel('');
      setNotice(REVISIONS_COPY.checkpointSavedNotice);
      await loadRevisions();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : REVISIONS_COPY.checkpointFallbackError);
    } finally {
      setSavingCheckpoint(false);
    }
  }

  function applyRestore() {
    if (!selected) return;
    try {
      const parsed = JSON.parse(selected.contentJson) as LexicalEditorStateJson;
      onRestoreRevision({
        title: selected.title,
        summary: selected.summary,
        workType: selected.workType,
        editorState: parsed,
      });
      setNotice(REVISIONS_COPY.restoredNotice(selected.revisionNumber));
    } catch {
      setError(REVISIONS_COPY.restoreParseError);
    }
  }

  const diffEntries = useMemo(() => {
    if (!selected) return [];
    return diffParagraphs(selected.plainText, currentPlainText);
  }, [selected, currentPlainText]);

  if (!articleId) {
    return (
      <section className="nw-trust-panel" aria-label={REVISIONS_COPY.ariaSection}>
        <p className="nw-m">{REVISIONS_COPY.unsavedHint}</p>
      </section>
    );
  }

  return (
    <section className="nw-trust-panel" aria-label={REVISIONS_COPY.ariaSection}>
      <div className="nw-trust-panel-head">
        <div>
          <h3>{REVISIONS_COPY.title}</h3>
          <p className="nw-m">{REVISIONS_COPY.subtitle}</p>
        </div>
        <div className="nw-trust-checkpoint-bar">
          <input
            type="text"
            maxLength={120}
            value={checkpointLabel}
            onChange={(event) => setCheckpointLabel(event.target.value)}
            placeholder={REVISIONS_COPY.checkpointPlaceholder}
            aria-label={REVISIONS_COPY.ariaCheckpointInput}
          />
          <button
            className="nw-btn"
            type="button"
            disabled={savingCheckpoint}
            onClick={() => void saveCheckpoint()}
          >
            {savingCheckpoint ? REVISIONS_COPY.savingCheckpoint : REVISIONS_COPY.saveCheckpoint}
          </button>
        </div>
      </div>

      {error ? <p className="nw-notice-error" role="alert">{error}</p> : null}
      {notice ? <p className="nw-notice-status" role="status">{notice}</p> : null}

      {loading ? (
        <p className="nw-m" role="status">{REVISIONS_COPY.loadingList}</p>
      ) : revisions.length === 0 ? (
        <p className="nw-m">{REVISIONS_COPY.emptyList}</p>
      ) : (
        <div className="nw-revisions-layout">
          <ul className="nw-revisions-list" aria-label={REVISIONS_COPY.ariaTimeline}>
            {revisions.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="nw-revision-row"
                  aria-current={selected?.id === item.id ? 'true' : undefined}
                  onClick={() => void inspectRevision(item.id)}
                >
                  <div className="nw-revision-row-top">
                    <strong>{REVISIONS_COPY.versionNumber(item.revisionNumber)}</strong>
                    <span className="nw-revision-badge">
                      {item.label || SNAPSHOT_REASON_LABELS[item.snapshotReason]}
                    </span>
                  </div>
                  <small>
                    {new Date(item.createdAtIso).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    · {item.wordCount.toLocaleString()} {REVISIONS_COPY.wordSuffix}
                  </small>
                </button>
              </li>
            ))}
          </ul>

          <div className="nw-revision-preview">
            {loadingDetail ? (
              <p className="nw-m">{REVISIONS_COPY.loadingDetail}</p>
            ) : selected ? (
              <>
                <div className="nw-revision-preview-head">
                  <div>
                    <h4>
                      {REVISIONS_COPY.versionNumber(selected.revisionNumber)} ·{' '}
                      {selected.title || REVISIONS_COPY.untitled}
                    </h4>
                    <p className="nw-m">
                      {new Date(selected.createdAtIso).toLocaleString('zh-CN')} ·{' '}
                      {selected.wordCount.toLocaleString()} {REVISIONS_COPY.wordSuffix} ·{' '}
                      {REVISIONS_COPY.fingerprintLabel}{' '}
                      <code>{selected.contentSha256.slice(0, 10)}</code>
                    </p>
                  </div>
                  <button
                    className="nw-btn nw-pri"
                    type="button"
                    onClick={applyRestore}
                  >
                    {REVISIONS_COPY.restoreButton}
                  </button>
                </div>
                <div className="nw-revision-diff" aria-label={REVISIONS_COPY.ariaDiff}>
                  <p className="nw-m">{REVISIONS_COPY.diffLegend}</p>
                  {diffEntries.length === 0 ? (
                    <p className="nw-m">{REVISIONS_COPY.emptyBody}</p>
                  ) : (
                    <ol className="nw-revision-diff-list">
                      {diffEntries.slice(0, 80).map((entry, index) => (
                        <li key={`${entry.kind}-${index}`} data-diff={entry.kind}>
                          <span className="nw-diff-mark" aria-hidden="true">
                            {entry.kind === 'removed' ? '−' : entry.kind === 'added' ? '+' : '·'}
                          </span>
                          <span>{entry.text}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </>
            ) : (
              <p className="nw-m">{REVISIONS_COPY.selectPrompt}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
