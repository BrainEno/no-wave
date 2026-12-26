import { useCallback, useEffect, useState } from 'react';
import { RIGHTS_PANEL_COPY } from '@/lib/creator-desk-copy.ts';
import {
  buildAttestationReceiptJson,
  creatorRightsDraftFromDeclaration,
  DEFAULT_CREATOR_RIGHTS_DRAFT,
  LICENSE_OPTIONS,
  licenseLabel,
  ORIGINALITY_OPTIONS,
  originalityLabel,
  writeAuthorRightsDefaults,
  type ArticleRightsDeclaration,
  type AuthorshipAttestation,
  type CreatorRightsDraft,
  type LicenseCode,
  type OriginalityKind,
} from '@/lib/creator-rights.ts';

export interface ArticleRightsPanelProps {
  readonly articleId: string | null;
  readonly articleSlug: string | null;
  readonly viewerId?: string | null;
  readonly locale: 'zh-CN' | 'zh-TW' | 'en';
  readonly workType: 'novel' | 'poetry' | 'other';
  readonly title: string;
  readonly summary: string;
  readonly plainText: string;
  readonly authorDisplayName?: string;
  readonly draft?: CreatorRightsDraft;
  readonly onDraftChange?: (next: CreatorRightsDraft) => void;
  readonly declaredOnServer?: boolean;
  readonly onDeclaredOnServerChange?: (declared: boolean) => void;
}

export function ArticleRightsPanel({
  articleId,
  articleSlug,
  viewerId = null,
  locale,
  workType,
  title,
  summary,
  plainText,
  authorDisplayName = '',
  draft: controlledDraft,
  onDraftChange,
  declaredOnServer: controlledDeclared,
  onDeclaredOnServerChange,
}: ArticleRightsPanelProps) {
  const [uncontrolledDraft, setUncontrolledDraft] = useState<CreatorRightsDraft>(
    DEFAULT_CREATOR_RIGHTS_DRAFT,
  );
  const [uncontrolledDeclared, setUncontrolledDeclared] = useState(false);
  const [attestations, setAttestations] = useState<readonly AuthorshipAttestation[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const current = controlledDraft ?? uncontrolledDraft;
  const declared = controlledDeclared ?? uncontrolledDeclared;

  const updateDraft = useCallback(
    (patch: Partial<CreatorRightsDraft>) => {
      const next: CreatorRightsDraft = { ...current, ...patch };
      if (onDraftChange) {
        onDraftChange(next);
      } else {
        setUncontrolledDraft(next);
      }
    },
    [current, onDraftChange],
  );

  const setDeclaredState = useCallback(
    (value: boolean) => {
      if (onDeclaredOnServerChange) {
        onDeclaredOnServerChange(value);
      } else {
        setUncontrolledDeclared(value);
      }
    },
    [onDeclaredOnServerChange],
  );

  const loadRights = useCallback(async () => {
    if (!articleId) {
      setAttestations([]);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await fetch(
        `/api/authoring/trust?kind=rights&articleId=${encodeURIComponent(articleId)}`,
        { credentials: 'same-origin', cache: 'no-store' },
      );
      if (!response.ok) return;
      const payload = (await response.json()) as {
        data?: {
          rights?: ArticleRightsDeclaration | null;
          attestations?: AuthorshipAttestation[];
        };
      };
      const r = payload.data?.rights;
      if (r) {
        setDeclaredState(true);
        const fromServer = creatorRightsDraftFromDeclaration(r);
        if (onDraftChange) {
          onDraftChange(fromServer);
        } else {
          setUncontrolledDraft(fromServer);
        }
      } else {
        setDeclaredState(false);
      }
      setAttestations(payload.data?.attestations ?? []);
    } catch {
      // Quietly degrade if optional rights service is unavailable.
    } finally {
      setLoading(false);
    }
  }, [articleId, onDraftChange, setDeclaredState]);

  useEffect(() => {
    void loadRights();
  }, [loadRights]);

  async function saveRightsDeclaration() {
    if (!articleId || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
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
          intent: 'save_rights',
          articleId,
          slug: articleSlug ?? '',
          originalityKind: current.originalityKind,
          licenseCode: current.licenseCode,
          allowReprint: current.allowReprint,
          allowAiTraining: current.allowAiTraining,
          firstPublishedNote: current.firstPublishedNote,
          sourceAttribution: current.sourceAttribution,
          rightsStatement: current.rightsStatement,
        }),
      });
      if (!response.ok) {
        throw new Error(RIGHTS_PANEL_COPY.saveError);
      }
      setDeclaredState(true);
      setNotice(RIGHTS_PANEL_COPY.savedNotice);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : RIGHTS_PANEL_COPY.saveFallbackError);
    } finally {
      setSaving(false);
    }
  }

  function saveAsAuthorDefaults() {
    setError('');
    const ok = writeAuthorRightsDefaults(
      typeof window !== 'undefined' ? window.localStorage : null,
      viewerId,
      current,
    );
    setNotice(ok ? RIGHTS_PANEL_COPY.defaultsSavedNotice : RIGHTS_PANEL_COPY.defaultsSaveFailedNotice);
  }

  async function issueAttestation() {
    if (!articleId || issuing) return;
    if (!title.trim() || !plainText.trim()) {
      setError(RIGHTS_PANEL_COPY.emptyBeforeAttestError);
      return;
    }
    setIssuing(true);
    setError('');
    setNotice('');
    try {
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
          intent: 'issue_attestation',
          articleId,
          authorDisplayName,
          locale,
          workType,
          title,
          summary,
          plainText,
          originalityKind: current.originalityKind,
          licenseCode: current.licenseCode,
          allowAiTraining: current.allowAiTraining,
        }),
      });
      if (!response.ok) {
        throw new Error(RIGHTS_PANEL_COPY.attestError);
      }
      const payload = (await response.json()) as {
        data?: { attestation?: AuthorshipAttestation };
      };
      if (payload.data?.attestation) {
        const created = payload.data.attestation;
        setAttestations((prev) => [created, ...prev]);
        setNotice(RIGHTS_PANEL_COPY.attestedNotice(created.certificateCode));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : RIGHTS_PANEL_COPY.attestFallbackError);
    } finally {
      setIssuing(false);
    }
  }

  function downloadReceipt(attestation: AuthorshipAttestation) {
    const json = buildAttestationReceiptJson(attestation);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${attestation.certificateCode}.json`;
    document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  }

  const selectedLicense = LICENSE_OPTIONS.find((item) => item.value === current.licenseCode);
  const selectedOriginality = ORIGINALITY_OPTIONS.find(
    (item) => item.value === current.originalityKind,
  );

  return (
    <section className="nw-trust-panel" aria-label={RIGHTS_PANEL_COPY.ariaSection}>
      <div className="nw-trust-panel-head">
        <div>
          <h3>{RIGHTS_PANEL_COPY.title}</h3>
          <p className="nw-m">{RIGHTS_PANEL_COPY.subtitle}</p>
        </div>
        <span className="nw-rights-pill">
          {declared ? RIGHTS_PANEL_COPY.declaredPrefix : RIGHTS_PANEL_COPY.stagedPrefix}
          {originalityLabel(current.originalityKind)}
        </span>
      </div>

      {!articleId ? <p className="nw-m">{RIGHTS_PANEL_COPY.unsavedHint}</p> : null}
      {loading ? <p className="nw-m">{RIGHTS_PANEL_COPY.loading}</p> : null}
      {error ? (
        <p className="nw-notice-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="nw-notice-status" role="status">
          {notice}
        </p>
      ) : null}

      <div className="nw-rights-grid">
        <label>
          {RIGHTS_PANEL_COPY.originalityLabel}
          <select
            value={current.originalityKind}
            onChange={(event) =>
              updateDraft({ originalityKind: event.target.value as OriginalityKind })
            }
          >
            {ORIGINALITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.labelZh}
              </option>
            ))}
          </select>
          {selectedOriginality ? <small className="nw-m">{selectedOriginality.hintZh}</small> : null}
        </label>

        <label>
          {RIGHTS_PANEL_COPY.licenseLabel}
          <select
            value={current.licenseCode}
            onChange={(event) => updateDraft({ licenseCode: event.target.value as LicenseCode })}
          >
            {LICENSE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.labelZh}
              </option>
            ))}
          </select>
          {selectedLicense ? <small className="nw-m">{selectedLicense.summaryZh}</small> : null}
        </label>
      </div>

      <div className="nw-rights-checks">
        <label className="nw-writing-check">
          <input
            type="checkbox"
            checked={!current.allowAiTraining}
            onChange={(event) => updateDraft({ allowAiTraining: !event.target.checked })}
          />
          {RIGHTS_PANEL_COPY.aiOptOutLabel}
        </label>
        <label className="nw-writing-check">
          <input
            type="checkbox"
            checked={current.allowReprint}
            onChange={(event) => updateDraft({ allowReprint: event.target.checked })}
          />
          {RIGHTS_PANEL_COPY.allowReprintLabel}
        </label>
      </div>

      {current.originalityKind !== 'original_first' ? (
        <div className="nw-rights-grid">
          <label>
            {RIGHTS_PANEL_COPY.firstPublishedLabel}
            <input
              type="text"
              maxLength={500}
              value={current.firstPublishedNote}
              onChange={(event) => updateDraft({ firstPublishedNote: event.target.value })}
              placeholder={RIGHTS_PANEL_COPY.firstPublishedPlaceholder}
            />
          </label>
          <label>
            {RIGHTS_PANEL_COPY.sourceAttributionLabel}
            <input
              type="text"
              maxLength={500}
              value={current.sourceAttribution}
              onChange={(event) => updateDraft({ sourceAttribution: event.target.value })}
              placeholder={RIGHTS_PANEL_COPY.sourceAttributionPlaceholder}
            />
          </label>
        </div>
      ) : null}

      <label className="nw-rights-statement-field">
        {RIGHTS_PANEL_COPY.rightsStatementLabel}
        <input
          type="text"
          maxLength={500}
          value={current.rightsStatement}
          onChange={(event) => updateDraft({ rightsStatement: event.target.value })}
          placeholder={RIGHTS_PANEL_COPY.rightsStatementPlaceholder}
        />
      </label>

      <div className="nw-authoring-actions">
        {articleId ? (
          <>
            <button
              className="nw-btn nw-pri"
              type="button"
              disabled={saving}
              onClick={() => void saveRightsDeclaration()}
            >
              {saving ? RIGHTS_PANEL_COPY.saving : RIGHTS_PANEL_COPY.saveButton}
            </button>
            <button
              className="nw-btn"
              type="button"
              disabled={issuing}
              onClick={() => void issueAttestation()}
            >
              {issuing ? RIGHTS_PANEL_COPY.issuing : RIGHTS_PANEL_COPY.issueButton}
            </button>
          </>
        ) : (
          <p className="nw-m">{RIGHTS_PANEL_COPY.issueUnsavedHint}</p>
        )}
        {viewerId ? (
          <button className="nw-btn" type="button" onClick={saveAsAuthorDefaults}>
            {RIGHTS_PANEL_COPY.saveAsDefaults}
          </button>
        ) : null}
      </div>

      {attestations.length > 0 ? (
        <div className="nw-attestations-block">
          <h4>{RIGHTS_PANEL_COPY.attestationsHeading(attestations.length)}</h4>
          <ul className="nw-attestations-list">
            {attestations.map((att) => (
              <li key={att.id} className="nw-attestation-row">
                <div>
                  <strong>{att.certificateCode}</strong>
                  <span className="nw-m">
                    {' '}
                    · {originalityLabel(att.originalityKind)} · {licenseLabel(att.licenseCode)}
                  </span>
                  <div className="nw-m">
                    {RIGHTS_PANEL_COPY.issuedAtPrefix}
                    {new Date(att.issuedAtIso).toLocaleString('zh-CN')} ·{' '}
                    {att.wordCount.toLocaleString()} {RIGHTS_PANEL_COPY.wordSuffix} ·{' '}
                    {RIGHTS_PANEL_COPY.contentHashLabel}{' '}
                    <code>{att.contentSha256.slice(0, 16)}……</code>
                  </div>
                </div>
                <button
                  className="nw-btn"
                  type="button"
                  onClick={() => downloadReceipt(att)}
                >
                  {RIGHTS_PANEL_COPY.downloadReceipt}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
