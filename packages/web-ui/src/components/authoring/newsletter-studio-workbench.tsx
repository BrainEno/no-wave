'use client';

import { useMemo, useState } from 'react';
import {
  detectEditorialCalendarConflicts,
  exportEditorialCalendarToIcs,
  type EditorialCalendarEvent,
} from '../../lib/newsletter/editorial-calendar.ts';
import {
  renderNewsletterDigest,
  type NewsletterDigestDraft,
} from '../../lib/newsletter/newsletter-composer.ts';
import {
  getNewsletterStudioCopy,
  type NewsletterStudioLocale,
} from '../../lib/newsletter/newsletter-copy.ts';
import {
  computeCohortRetentionMatrix,
  evaluateDeliverabilityHealth,
  summarizeSubscriberSegments,
  type IssueDeliveryStats,
  type SubscriberRecord,
} from '../../lib/newsletter/subscriber-analytics.ts';

export interface NewsletterStudioWorkbenchProps {
  locale: NewsletterStudioLocale;
  initialDraft: NewsletterDigestDraft;
  subscribers: SubscriberRecord[];
  issueStats: IssueDeliveryStats[];
  calendarEvents: EditorialCalendarEvent[];
}

function downloadFile(filename: string, content: string, mimeType: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function NewsletterStudioWorkbench({
  locale,
  initialDraft,
  subscribers,
  issueStats,
  calendarEvents,
}: NewsletterStudioWorkbenchProps) {
  const copy = getNewsletterStudioCopy(locale);
  const [activeTab, setActiveTab] = useState<'composer' | 'analytics' | 'calendar'>('composer');
  const [previewMode, setPreviewMode] = useState<'html' | 'text'>('text');
  const [subject, setSubject] = useState(initialDraft.subject);
  const [preheader, setPreheader] = useState(initialDraft.preheader);
  const [editorialIntro, setEditorialIntro] = useState(initialDraft.editorialIntro);

  const currentDraft = useMemo<NewsletterDigestDraft>(
    () => ({
      ...initialDraft,
      subject,
      preheader,
      editorialIntro,
    }),
    [initialDraft, subject, preheader, editorialIntro],
  );

  const bundle = useMemo(() => renderNewsletterDigest(currentDraft), [currentDraft]);
  const segments = useMemo(() => summarizeSubscriberSegments(subscribers), [subscribers]);
  const cohorts = useMemo(() => computeCohortRetentionMatrix(subscribers, 6), [subscribers]);
  const health = useMemo(() => evaluateDeliverabilityHealth(issueStats), [issueStats]);
  const conflicts = useMemo(() => detectEditorialCalendarConflicts(calendarEvents), [calendarEvents]);

  const gradeLabel =
    health.grade === 'healthy'
      ? copy.gradeHealthy
      : health.grade === 'warning'
        ? copy.gradeWarning
        : copy.gradeCircuitOpen;

  return (
    <section className="nw-newsletter-shell" aria-label={copy.heading}>
      <header className="nw-newsletter-header">
        <p className="nw-newsletter-kicker">{copy.kicker}</p>
        <h1 className="nw-newsletter-title">{copy.heading}</h1>
        <p className="nw-newsletter-subtitle">{copy.subtitle}</p>
      </header>

      <nav className="nw-newsletter-tabs" aria-label={copy.heading}>
        <button
          type="button"
          className={activeTab === 'composer' ? 'nw-newsletter-tab nw-newsletter-tab-active' : 'nw-newsletter-tab'}
          onClick={() => setActiveTab('composer')}
        >
          {copy.tabComposer}
        </button>
        <button
          type="button"
          className={activeTab === 'analytics' ? 'nw-newsletter-tab nw-newsletter-tab-active' : 'nw-newsletter-tab'}
          onClick={() => setActiveTab('analytics')}
        >
          {copy.tabAnalytics}
        </button>
        <button
          type="button"
          className={activeTab === 'calendar' ? 'nw-newsletter-tab nw-newsletter-tab-active' : 'nw-newsletter-tab'}
          onClick={() => setActiveTab('calendar')}
        >
          {copy.tabCalendar}
        </button>
      </nav>

      {activeTab === 'composer' && (
        <div className="nw-newsletter-composer-grid">
          <div className="nw-newsletter-panel">
            <label className="nw-newsletter-field">
              <span>{copy.subjectLabel}</span>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              />
            </label>
            <label className="nw-newsletter-field">
              <span>{copy.preheaderLabel}</span>
              <input
                type="text"
                value={preheader}
                onChange={(e) => setPreheader(e.target.value)}
              />
            </label>
            <label className="nw-newsletter-field">
              <span>{copy.introLabel}</span>
              <textarea
                rows={4}
                value={editorialIntro}
                onChange={(e) => setEditorialIntro(e.target.value)}
              />
            </label>

            <div className="nw-newsletter-preflight">
              <div className="nw-newsletter-preflight-head">
                <h2>{copy.preflightHeading}</h2>
                <span
                  className={
                    bundle.preflight.readyToSend
                      ? 'nw-newsletter-badge-ok'
                      : 'nw-newsletter-badge-err'
                  }
                >
                  {bundle.preflight.readyToSend ? copy.preflightReady : copy.preflightBlocked}
                </span>
              </div>
              <p className="nw-newsletter-preflight-meta">
                {copy.preflightScoreLabel}: <strong>{bundle.preflight.score}/100</strong> ·{' '}
                {copy.htmlSizeLabel}: <strong>{bundle.preflight.htmlSizeKb} KB</strong>
              </p>
              {bundle.preflight.findings.length > 0 && (
                <ul className="nw-newsletter-findings">
                  {bundle.preflight.findings.map((f, idx) => (
                    <li key={`${f.code}-${idx}`} className={`nw-newsletter-finding-${f.severity}`}>
                      <strong>{f.code}</strong>: {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="nw-newsletter-actions">
              <button
                type="button"
                className="nw-newsletter-btn-primary"
                onClick={() =>
                  downloadFile(
                    `nowave-issue-${currentDraft.issueNumber}.html`,
                    bundle.html,
                    'text/html;charset=utf-8',
                  )
                }
              >
                {copy.downloadHtmlBtn}
              </button>
              <button
                type="button"
                className="nw-newsletter-btn-ghost"
                onClick={() =>
                  downloadFile(
                    `nowave-issue-${currentDraft.issueNumber}.txt`,
                    bundle.plainText,
                    'text/plain;charset=utf-8',
                  )
                }
              >
                {copy.downloadTextBtn}
              </button>
            </div>
          </div>

          <div className="nw-newsletter-panel">
            <div className="nw-newsletter-preview-switch">
              <button
                type="button"
                className={previewMode === 'text' ? 'nw-newsletter-tab nw-newsletter-tab-active' : 'nw-newsletter-tab'}
                onClick={() => setPreviewMode('text')}
              >
                {copy.previewTextTab}
              </button>
              <button
                type="button"
                className={previewMode === 'html' ? 'nw-newsletter-tab nw-newsletter-tab-active' : 'nw-newsletter-tab'}
                onClick={() => setPreviewMode('html')}
              >
                {copy.previewHtmlTab}
              </button>
            </div>
            <pre className="nw-newsletter-code-preview">
              {previewMode === 'text' ? bundle.plainText : bundle.html}
            </pre>
          </div>
        </div>
      )}

      {activeTab === 'analytics' && (
        <div className="nw-newsletter-analytics">
          <div className="nw-newsletter-panel">
            <div className="nw-newsletter-preflight-head">
              <h2>{copy.deliverabilityHeading}</h2>
              <span className={`nw-newsletter-grade-${health.grade}`}>{gradeLabel}</span>
            </div>
            <div className="nw-newsletter-kpi-grid">
              <div className="nw-newsletter-kpi">
                <span>{copy.metricDeliveryRate}</span>
                <strong>{(health.deliveryRate * 100).toFixed(1)}%</strong>
              </div>
              <div className="nw-newsletter-kpi">
                <span>{copy.metricOpenRate}</span>
                <strong>{(health.openRate * 100).toFixed(1)}%</strong>
              </div>
              <div className="nw-newsletter-kpi">
                <span>{copy.metricClickRate}</span>
                <strong>{(health.clickRate * 100).toFixed(1)}%</strong>
              </div>
              <div className="nw-newsletter-kpi">
                <span>{copy.metricHardBounce}</span>
                <strong>{(health.hardBounceRate * 100).toFixed(2)}%</strong>
              </div>
              <div className="nw-newsletter-kpi">
                <span>{copy.metricComplaintRate}</span>
                <strong>{(health.complaintRate * 100).toFixed(2)}%</strong>
              </div>
            </div>
            {health.alerts.length > 0 && (
              <ul className="nw-newsletter-findings">
                {health.alerts.map((alert, idx) => (
                  <li key={idx} className="nw-newsletter-finding-warning">
                    {alert}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="nw-newsletter-panel">
            <h2>{copy.segmentsHeading}</h2>
            <ul className="nw-newsletter-segment-list">
              {segments.map((seg) => (
                <li key={seg.segment} className="nw-newsletter-segment-row">
                  <span>{copy.segmentLabels[seg.segment]}</span>
                  <strong>
                    {seg.count} ({seg.sharePercent}%)
                  </strong>
                </li>
              ))}
            </ul>
          </div>

          <div className="nw-newsletter-panel">
            <h2>{copy.cohortsHeading}</h2>
            <table className="nw-newsletter-table">
              <thead>
                <tr>
                  <th>Cohort</th>
                  <th>N</th>
                  <th>M+0</th>
                  <th>M+1</th>
                  <th>M+2</th>
                  <th>M+3</th>
                  <th>M+4</th>
                  <th>M+5</th>
                </tr>
              </thead>
              <tbody>
                {cohorts.map((row) => (
                  <tr key={row.cohortMonth}>
                    <td>{row.cohortMonth}</td>
                    <td>{row.cohortSize}</td>
                    {row.retentionByOffset.map((pct, idx) => (
                      <td key={idx}>{pct}%</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'calendar' && (
        <div className="nw-newsletter-panel">
          <div className="nw-newsletter-preflight-head">
            <h2>{copy.calendarHeading}</h2>
            <button
              type="button"
              className="nw-newsletter-btn-primary"
              onClick={() =>
                downloadFile(
                  'nowave-editorial-calendar.ics',
                  exportEditorialCalendarToIcs(calendarEvents),
                  'text/calendar;charset=utf-8',
                )
              }
            >
              {copy.downloadIcsBtn}
            </button>
          </div>

          <div className="nw-newsletter-conflicts">
            <h3>{copy.conflictsHeading}</h3>
            {conflicts.length === 0 ? (
              <p className="nw-newsletter-ok-note">{copy.noConflictsLabel}</p>
            ) : (
              <ul className="nw-newsletter-findings">
                {conflicts.map((c, idx) => (
                  <li key={`${c.code}-${idx}`} className={`nw-newsletter-finding-${c.severity}`}>
                    <strong>{c.code}</strong>: {c.message}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <ul className="nw-newsletter-event-list">
            {calendarEvents.map((ev) => (
              <li key={ev.uid} className="nw-newsletter-event-row">
                <div>
                  <strong>{ev.title}</strong>
                  <p>
                    {ev.startsAtIso.slice(0, 10)} · {ev.kind} · {ev.ownerName}
                  </p>
                </div>
                {ev.issueSlug && <span className="nw-newsletter-pill">{ev.issueSlug}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
