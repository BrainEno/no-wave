import { useCallback, useEffect, useState } from 'react';
import { RIGHTS_PANEL_COPY } from '@/lib/creator-desk-copy.ts';
import {
  buildAttestationReceiptJson,
  LICENSE_OPTIONS,
  licenseLabel,
  ORIGINALITY_OPTIONS,
  originalityLabel,
  type ArticleRightsDeclaration,
  type AuthorshipAttestation,
  type LicenseCode,
  type OriginalityKind,
} from '@/lib/creator-rights.ts';

export interface ArticleRightsPanelProps {
  readonly articleId: string | null;
  readonly articleSlug: string | null;
  readonly locale: 'zh-CN' | 'zh-TW' | 'en';
  readonly workType: 'novel' | 'poetry' | 'other';
  readonly title: string;
  readonly summary: string;
  readonly plainText: string;
  readonly authorDisplayName?: string;
}

export function ArticleRightsPanel({
  articleId,
  articleSlug,
  locale,
  workType,
  title,
  summary,
  plainText,
  authorDisplayName = '',
}: ArticleRightsPanelProps) {
  const [originalityKind, setOriginalityKind] = useState<OriginalityKind>('original_first');
  const [licenseCode, setLicenseCode] = useState<LicenseCode>('ALL_RIGHTS_RESERVED');
  const [allowReprint, setAllowReprint] = useState(false);
  const [allowAiTraining, setAllowAiTraining] = useState(false);
  const [firstPublishedNote, setFirstPublishedNote] = useState('');
  const [sourceAttribution, setSourceAttribution] = useState('');
  const [rightsStatement, setRightsStatement] = useState('');
  const [attestations, setAttestations] = useState<readonly AuthorshipAttestation[]>([]);
  const [declared, setDeclared] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadRights = useCallback(async () => {
    if (!articleId) {
      setDeclared(false);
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
        setDeclared(true);
        setOriginalityKind(r.originalityKind);
        setLicenseCode(r.licenseCode);
        setAllowReprint(r.allowReprint);
        setAllowAiTraining(r.allowAiTraining);
        setFirstPublishedNote(r.firstPublishedNote);
        setSourceAttribution(r.sourceAttribution);
        setRightsStatement(r.rightsStatement);
      } else {
        setDeclared(false);
      }
      setAttestations(payload.data?.attestations ?? []);
    } catch {
      // Quietly degrade if optional rights service is unavailable.
    } finally {
      setLoading(false);
    }
  }, [articleId]);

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
          originalityKind,
          licenseCode,
          allowReprint,
          allowAiTraining,
          firstPublishedNote,
          sourceAttribution,
          rightsStatement,
        }),
      });
      if (!response.ok) {
        throw new Error(RIGHTS_PANEL_COPY.saveError);
      }
      setDeclared(true);
      setNotice(RIGHTS_PANEL_COPY.savedNotice);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : RIGHTS_PANEL_COPY.saveFallbackError);
    } finally {
      setSaving(false);
    }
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
          originalityKind,
          licenseCode,
          allowAiTraining,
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

  const selectedLicense = LICENSE_OPTIONS.find((item) => item.value === licenseCode);
  const selectedOriginality = ORIGINALITY_OPTIONS.find((item) => item.value === originalityKind);

  if (!articleId) {
    return (
      <section className="nw-trust-panel" aria-label={RIGHTS_PANEL_COPY.ariaSection}>
        <p className="nw-m">{RIGHTS_PANEL_COPY.unsavedHint}</p>
      </section>
    );
  }

  return (
    <section className="nw-trust-panel" aria-label={RIGHTS_PANEL_COPY.ariaSection}>
      <div className="nw-trust-panel-head">
        <div>
          <h3>{RIGHTS_PANEL_COPY.title}</h3>
          <p className="nw-m">{RIGHTS_PANEL_COPY.subtitle}</p>
        </div>
        {declared ? (
          <span className="nw-rights-pill">
            {RIGHTS_PANEL_COPY.declaredPrefix}
            {originalityLabel(originalityKind)}
          </span>
        ) : null}
      </div>

      {loading ? <p className="nw-m">{RIGHTS_PANEL_COPY.loading}</p> : null}
      {error ? <p className="nw-notice-error" role="alert">{error}</p> : null}
      {notice ? <p className="nw-notice-status" role="status">{notice}</p> : null}

      <div className="nw-rights-grid">
        <label>
          {RIGHTS_PANEL_COPY.originalityLabel}
          <select
            value={originalityKind}
            onChange={(event) => setOriginalityKind(event.target.value as OriginalityKind)}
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
            value={licenseCode}
            onChange={(event) => setLicenseCode(event.target.value as LicenseCode)}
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
            checked={!allowAiTraining}
            onChange={(event) => setAllowAiTraining(!event.target.checked)}
          />
          {RIGHTS_PANEL_COPY.aiOptOutLabel}
        </label>
        <label className="nw-writing-check">
          <input
            type="checkbox"
            checked={allowReprint}
            onChange={(event) => setAllowReprint(event.target.checked)}
          />
          {RIGHTS_PANEL_COPY.allowReprintLabel}
        </label>
      </div>

      {originalityKind !== 'original_first' ? (
        <div className="nw-rights-grid">
          <label>
            {RIGHTS_PANEL_COPY.firstPublishedLabel}
            <input
              type="text"
              maxLength={500}
              value={firstPublishedNote}
              onChange={(event) => setFirstPublishedNote(event.target.value)}
              placeholder={RIGHTS_PANEL_COPY.firstPublishedPlaceholder}
            />
          </label>
          <label>
            {RIGHTS_PANEL_COPY.sourceAttributionLabel}
            <input
              type="text"
              maxLength={500}
              value={sourceAttribution}
              onChange={(event) => setSourceAttribution(event.target.value)}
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
          value={rightsStatement}
          onChange={(event) => setRightsStatement(event.target.value)}
          placeholder={RIGHTS_PANEL_COPY.rightsStatementPlaceholder}
        />
      </label>

      <div className="nw-authoring-actions">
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
