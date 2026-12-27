import { useMemo, useState } from 'react';
import { apiErrorMessage } from '../../lib/api-error.ts';
import { getUi } from '../../lib/ui-copy.ts';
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

export interface StudioPublicationView {
  readonly id: string;
  readonly ownerUserId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly fromName: string;
  readonly defaultLocale: 'zh-CN' | 'en';
}

export interface StudioDraftView {
  readonly id: string;
  readonly publicationId: string;
  readonly issueNumber: number;
  readonly subject: string;
  readonly previewText: string;
  readonly markdownBody: string;
  readonly segment: string;
  readonly status: 'draft' | 'scheduled' | 'dispatched';
  readonly scheduledForIso: string | null;
  readonly campaignId: string | null;
  readonly updatedAtIso: string;
}

export interface StudioSubscriberView {
  readonly subscriberId: string;
  readonly email: string;
  readonly locale: 'zh-CN' | 'en';
  readonly tier: 'free' | 'patron';
  readonly segments: readonly string[];
  readonly status: 'pending_opt_in' | 'active' | 'unsubscribed' | 'bounced' | 'complained';
  readonly createdAtIso: string;
  readonly confirmedAtIso?: string;
}

export interface StudioSuppressionView {
  readonly email: string;
  readonly reason: 'unsubscribed' | 'hard_bounce' | 'complaint';
  readonly suppressedAtIso: string;
}

export interface StudioCampaignView {
  readonly id: string;
  readonly issueNumber: number;
  readonly segment: string;
  readonly subject: string;
  readonly status: string;
  readonly queuedCount: number;
  readonly retryingCount: number;
  readonly acceptedCount: number;
  readonly deliveredCount: number;
  readonly bouncedCount: number;
  readonly complainedCount: number;
  readonly failedCount: number;
  readonly createdAtIso: string;
}

export interface StudioDeliveryView {
  readonly deliveryId: string;
  readonly campaignId: string;
  readonly recipientEmail: string;
  readonly status: string;
  readonly providerKind: string | null;
  readonly attemptCount: number;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly updatedAtIso: string;
}

export interface StudioOptInJobView {
  readonly id: string;
  readonly recipientEmail: string;
  readonly status: string;
  readonly attempts: number;
  readonly providerKind: string | null;
  readonly lastErrorCode: string | null;
  readonly updatedAtIso: string;
}

export interface StudioCalendarEventView {
  readonly id: string;
  readonly publicationId: string;
  readonly title: string;
  readonly dateIso: string;
  readonly kind: 'essay' | 'newsletter' | 'salon' | 'deadline';
  readonly status: 'planned' | 'in_progress' | 'ready' | 'published';
  readonly notes: string;
}

export interface StudioStatsView {
  readonly totalSubscribers: number;
  readonly activeSubscribers: number;
  readonly pendingOptInSubscribers: number;
  readonly suppressedCount: number;
  readonly patronSubscribers: number;
  readonly queuedDeliveries: number;
  readonly retryingDeliveries: number;
  readonly acceptedDeliveries: number;
  readonly deliveredCount: number;
  readonly failedDeliveries: number;
  readonly bouncedCount: number;
  readonly complainedCount: number;
  readonly pendingOptInEmails: number;
  readonly failedOptInEmails: number;
}

export interface StudioMailCapabilityView {
  readonly enabled: boolean;
  readonly provider: string | null;
  readonly ready: boolean;
  readonly reason: string | null;
}

export interface NewsletterStudioSnapshotView {
  readonly publication: StudioPublicationView;
  readonly drafts: readonly StudioDraftView[];
  readonly subscribers: readonly StudioSubscriberView[];
  readonly suppressions: readonly StudioSuppressionView[];
  readonly campaigns: readonly StudioCampaignView[];
  readonly deliveries: readonly StudioDeliveryView[];
  readonly optInOutbox: readonly StudioOptInJobView[];
  readonly calendarEvents: readonly StudioCalendarEventView[];
  readonly stats: StudioStatsView;
  readonly mailCapability: StudioMailCapabilityView;
}

export type NewsletterStudioLoadState =
  | { readonly status: 'ready'; readonly snapshot: NewsletterStudioSnapshotView }
  | { readonly status: 'forbidden'; readonly errorCode?: string; readonly errorMessage?: string }
  | { readonly status: 'not_found'; readonly errorCode?: string; readonly errorMessage?: string }
  | { readonly status: 'unavailable'; readonly errorCode?: string; readonly errorMessage?: string };

export interface NewsletterStudioWorkbenchProps {
  readonly locale: NewsletterStudioLocale;
  readonly loadState: NewsletterStudioLoadState;
  readonly apiEndpoint?: string;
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

function toIcsCalendarEvents(
  events: readonly StudioCalendarEventView[],
  fromName: string,
): EditorialCalendarEvent[] {
  return events.map((ev) => ({
    uid: `${ev.id}@nowave.local`,
    title: ev.title,
    kind:
      ev.kind === 'deadline'
        ? 'draft_deadline'
        : ev.kind === 'newsletter'
          ? 'newsletter_send'
          : 'issue_embargo',
    startsAtIso: `${ev.dateIso}T08:00:00.000Z`,
    endsAtIso: `${ev.dateIso}T09:00:00.000Z`,
    ownerName: fromName,
    issueSlug: ev.id,
  }));
}

export function NewsletterStudioWorkbench({
  locale,
  loadState,
  apiEndpoint = '/api/authoring/newsletter',
}: NewsletterStudioWorkbenchProps) {
  const copy = getNewsletterStudioCopy(locale);

  if (loadState.status !== 'ready') {
    const title =
      loadState.status === 'forbidden'
        ? copy.errorForbiddenTitle
        : loadState.status === 'not_found'
          ? copy.errorNotFoundTitle
          : copy.errorUnavailableTitle;
    const body =
      loadState.status === 'forbidden'
        ? copy.errorForbiddenBody
        : loadState.status === 'not_found'
          ? copy.errorNotFoundBody
          : copy.errorUnavailableBody;
    return (
      <section
        className="nw-newsletter-shell"
        aria-label={copy.heading}
        data-studio-status={loadState.status}
      >
        <header className="nw-newsletter-header">
          <p className="nw-newsletter-kicker">{copy.kicker}</p>
          <h1 className="nw-newsletter-title">{copy.heading}</h1>
        </header>
        <div className="nw-newsletter-panel" role="alert">
          <h2>{title}</h2>
          <p>{body}</p>
          {loadState.errorCode && <p className="nw-newsletter-meta">{loadState.errorCode}</p>}
        </div>
      </section>
    );
  }

  return (
    <ReadyNewsletterStudioWorkbench
      locale={locale}
      initialSnapshot={loadState.snapshot}
      apiEndpoint={apiEndpoint}
    />
  );
}

function ReadyNewsletterStudioWorkbench({
  locale,
  initialSnapshot,
  apiEndpoint,
}: {
  readonly locale: NewsletterStudioLocale;
  readonly initialSnapshot: NewsletterStudioSnapshotView;
  readonly apiEndpoint: string;
}) {
  const copy = getNewsletterStudioCopy(locale);
  const [snapshot, setSnapshot] = useState<NewsletterStudioSnapshotView>(initialSnapshot);
  const [activeTab, setActiveTab] = useState<'composer' | 'analytics' | 'calendar'>('composer');
  const [previewMode, setPreviewMode] = useState<'html' | 'text'>('text');

  const firstDraft = snapshot.drafts[0];
  const [selectedDraftId, setSelectedDraftId] = useState<string | undefined>(firstDraft?.id);
  const [issueNumber, setIssueNumber] = useState<number>(firstDraft?.issueNumber ?? 1);
  const [segment, setSegment] = useState<string>(firstDraft?.segment ?? 'all');
  const [subject, setSubject] = useState<string>(firstDraft?.subject ?? '');
  const [preheader, setPreheader] = useState<string>(firstDraft?.previewText ?? '');
  const [markdownBody, setMarkdownBody] = useState<string>(firstDraft?.markdownBody ?? '');

  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventDate, setNewEventDate] = useState('');
  const [newEventKind, setNewEventKind] = useState<'essay' | 'newsletter' | 'salon' | 'deadline'>('newsletter');

  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const previewDraft = useMemo<NewsletterDigestDraft>(
    () => ({
      issueNumber: Math.max(1, issueNumber),
      subject: subject || snapshot.publication.title,
      preheader: preheader || snapshot.publication.subtitle,
      locale: snapshot.publication.defaultLocale,
      publicationName: snapshot.publication.title,
      editorialIntro: markdownBody,
      editorName: snapshot.publication.fromName,
      sendDateIso: new Date().toISOString(),
      webViewUrl: '',
      unsubscribeUrl: '/api/v1/newsletter/unsubscribe',
      unsubscribeMailto: '',
      postalAddress: snapshot.publication.fromName,
      featured: [],
    }),
    [issueNumber, subject, preheader, markdownBody, snapshot.publication],
  );

  const bundle = useMemo(() => renderNewsletterDigest(previewDraft), [previewDraft]);
  const icsEvents = useMemo(
    () => toIcsCalendarEvents(snapshot.calendarEvents, snapshot.publication.fromName),
    [snapshot.calendarEvents, snapshot.publication.fromName],
  );
  const conflicts = useMemo(() => detectEditorialCalendarConflicts(icsEvents), [icsEvents]);

  async function refreshSnapshot(): Promise<void> {
    const res = await fetch(
      `${apiEndpoint}?publicationId=${encodeURIComponent(snapshot.publication.id)}`,
      { credentials: 'same-origin' },
    );
    if (!res.ok) return;
    const json = (await res.json()) as { data?: NewsletterStudioSnapshotView };
    if (json.data) {
      setSnapshot(json.data);
    }
  }

  async function runStudioAction(
    payload: Record<string, unknown>,
    successMsg: string,
    onSuccess?: (data: unknown) => void,
  ): Promise<void> {
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(apiEndpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          publicationId: snapshot.publication.id,
          ...payload,
        }),
      });
      const json = (await res.json()) as {
        data?: unknown;
        error?: { code?: string; message?: string };
      };
      if (!res.ok) {
        const uiLocale = locale === 'zh' ? 'zh-CN' : 'en';
        setErrorMessage(
          `${copy.actionFailedPrefix}${apiErrorMessage(json, uiLocale, getUi(uiLocale).errors.internal)}`,
        );
        return;
      }
      onSuccess?.(json.data);
      setStatusMessage(successMsg);
      await refreshSnapshot();
    } catch {
      const uiLocale = locale === 'zh' ? 'zh-CN' : 'en';
      setErrorMessage(
        `${copy.actionFailedPrefix}${getUi(uiLocale).errors.network}`,
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveDraft(): Promise<void> {
    await runStudioAction(
      {
        intent: 'save_draft',
        draftId: selectedDraftId,
        issueNumber,
        subject,
        previewText: preheader,
        markdownBody,
        segment,
        status: 'draft',
      },
      copy.draftSavedMsg,
      (data) => {
        const saved = data as StudioDraftView | undefined;
        if (saved?.id) setSelectedDraftId(saved.id);
      },
    );
  }

  async function handleEnqueueCampaign(): Promise<void> {
    await runStudioAction(
      {
        intent: 'enqueue_campaign',
        draftId: selectedDraftId,
        issueNumber,
        subject,
        markdownBody,
        segment,
      },
      copy.campaignEnqueuedMsg,
    );
  }

  async function handleDispatchPending(): Promise<void> {
    await runStudioAction({ intent: 'dispatch_pending' }, copy.dispatchCompletedMsg);
  }

  async function handleAddCalendarEvent(): Promise<void> {
    if (!newEventTitle.trim() || !newEventDate.trim()) return;
    await runStudioAction(
      {
        intent: 'save_calendar_event',
        title: newEventTitle.trim(),
        dateIso: newEventDate.trim(),
        kind: newEventKind,
        status: 'planned',
      },
      copy.calendarAddBtn,
      () => {
        setNewEventTitle('');
        setNewEventDate('');
      },
    );
  }

  async function handleDeleteCalendarEvent(eventId: string): Promise<void> {
    await runStudioAction(
      { intent: 'delete_calendar_event', eventId },
      copy.calendarDeleteBtn,
    );
  }

  function loadDraftIntoEditor(draft: StudioDraftView): void {
    setSelectedDraftId(draft.id);
    setIssueNumber(draft.issueNumber);
    setSubject(draft.subject);
    setPreheader(draft.previewText);
    setMarkdownBody(draft.markdownBody);
    setSegment(draft.segment);
  }

  return (
    <section
      className="nw-newsletter-shell"
      aria-label={copy.heading}
      data-studio-status="ready"
      data-publication-id={snapshot.publication.id}
    >
      <header className="nw-newsletter-header">
        <p className="nw-newsletter-kicker">{copy.kicker}</p>
        <h1 className="nw-newsletter-title">{snapshot.publication.title}</h1>
        <p className="nw-newsletter-subtitle">{copy.subtitle}</p>
        {snapshot.mailCapability.ready ? (
          <p className="nw-newsletter-meta" data-mail-ready="true">
            {copy.mailReadyPrefix}
            {snapshot.mailCapability.provider}
          </p>
        ) : (
          <div className="nw-newsletter-panel" role="status" data-mail-ready="false">
            <p>{copy.mailUnconfiguredBanner}</p>
          </div>
        )}
      </header>

      {statusMessage && (
        <div className="nw-newsletter-panel" role="status">
          <p>{statusMessage}</p>
        </div>
      )}
      {errorMessage && (
        <div className="nw-newsletter-panel" role="alert">
          <p>{errorMessage}</p>
        </div>
      )}

      <nav className="nw-newsletter-tabs" aria-label={copy.heading}>
        <button
          type="button"
          className={
            activeTab === 'composer'
              ? 'nw-newsletter-tab nw-newsletter-tab-active'
              : 'nw-newsletter-tab'
          }
          onClick={() => setActiveTab('composer')}
        >
          {copy.tabComposer}
        </button>
        <button
          type="button"
          className={
            activeTab === 'analytics'
              ? 'nw-newsletter-tab nw-newsletter-tab-active'
              : 'nw-newsletter-tab'
          }
          onClick={() => setActiveTab('analytics')}
        >
          {copy.tabAnalytics}
        </button>
        <button
          type="button"
          className={
            activeTab === 'calendar'
              ? 'nw-newsletter-tab nw-newsletter-tab-active'
              : 'nw-newsletter-tab'
          }
          onClick={() => setActiveTab('calendar')}
        >
          {copy.tabCalendar}
        </button>
      </nav>

      {activeTab === 'composer' && (
        <div className="nw-newsletter-composer-grid">
          <div className="nw-newsletter-panel">
            <label className="nw-newsletter-field">
              <span>{copy.issueNumberLabel}</span>
              <input
                type="number"
                min={1}
                value={issueNumber}
                onChange={(e) => setIssueNumber(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
            <label className="nw-newsletter-field">
              <span>{copy.segmentLabel}</span>
              <input
                type="text"
                value={segment}
                onChange={(e) => setSegment(e.target.value)}
              />
            </label>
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
                rows={6}
                value={markdownBody}
                onChange={(e) => setMarkdownBody(e.target.value)}
              />
            </label>
            <div className="nw-newsletter-actions">
              <button
                type="button"
                className="nw-newsletter-btn"
                disabled={submitting}
                onClick={() => void handleSaveDraft()}
              >
                {submitting ? copy.savingLabel : copy.saveDraftBtn}
              </button>
              <button
                type="button"
                className="nw-newsletter-btn"
                disabled={submitting}
                onClick={() => void handleEnqueueCampaign()}
              >
                {copy.enqueueCampaignBtn}
              </button>
              <button
                type="button"
                className="nw-newsletter-btn"
                disabled={submitting}
                onClick={() => void handleDispatchPending()}
              >
                {copy.dispatchOutboxBtn}
              </button>
              <button
                type="button"
                className="nw-newsletter-btn"
                onClick={() =>
                  downloadFile(`issue-${issueNumber}.html`, bundle.html, 'text/html;charset=utf-8')
                }
              >
                {copy.downloadHtmlBtn}
              </button>
              <button
                type="button"
                className="nw-newsletter-btn"
                onClick={() =>
                  downloadFile(`issue-${issueNumber}.txt`, bundle.plainText, 'text/plain;charset=utf-8')
                }
              >
                {copy.downloadTextBtn}
              </button>
            </div>

            <h3>{copy.draftsHeading}</h3>
            {snapshot.drafts.length === 0 ? (
              <p className="nw-newsletter-meta">{copy.emptyDraftsMsg}</p>
            ) : (
              <ul className="nw-newsletter-list">
                {snapshot.drafts.map((d) => (
                  <li key={d.id}>
                    <button
                      type="button"
                      className="nw-newsletter-tab"
                      onClick={() => loadDraftIntoEditor(d)}
                    >
                      #{d.issueNumber} · {d.subject} ({d.status})
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="nw-newsletter-panel">
            <h2>{copy.preflightHeading}</h2>
            <p className="nw-newsletter-meta">
              {copy.preflightScoreLabel}: {bundle.preflight.score}/100 ·{' '}
              {bundle.preflight.readyToSend ? copy.preflightReady : copy.preflightBlocked} ·{' '}
              {copy.htmlSizeLabel}: {bundle.htmlByteLength} B
            </p>
            <div className="nw-newsletter-actions">
              <button
                type="button"
                className={
                  previewMode === 'text'
                    ? 'nw-newsletter-tab nw-newsletter-tab-active'
                    : 'nw-newsletter-tab'
                }
                onClick={() => setPreviewMode('text')}
              >
                {copy.previewTextTab}
              </button>
              <button
                type="button"
                className={
                  previewMode === 'html'
                    ? 'nw-newsletter-tab nw-newsletter-tab-active'
                    : 'nw-newsletter-tab'
                }
                onClick={() => setPreviewMode('html')}
              >
                {copy.previewHtmlTab}
              </button>
            </div>
            <pre className="nw-newsletter-preview">
              {previewMode === 'html' ? bundle.html : bundle.plainText}
            </pre>
          </div>
        </div>
      )}

      {activeTab === 'analytics' && (
        <div className="nw-newsletter-analytics-grid">
          <div className="nw-newsletter-panel">
            <h2>{copy.deliverabilityHeading}</h2>
            <dl className="nw-newsletter-metrics">
              <div>
                <dt>{copy.statTotalSubscribers}</dt>
                <dd>{snapshot.stats.totalSubscribers}</dd>
              </div>
              <div>
                <dt>{copy.statActiveSubscribers}</dt>
                <dd>{snapshot.stats.activeSubscribers}</dd>
              </div>
              <div>
                <dt>{copy.statPendingOptIn}</dt>
                <dd>{snapshot.stats.pendingOptInSubscribers}</dd>
              </div>
              <div>
                <dt>{copy.statSuppressed}</dt>
                <dd>{snapshot.stats.suppressedCount}</dd>
              </div>
              <div>
                <dt>{copy.statQueuedDeliveries}</dt>
                <dd>{snapshot.stats.queuedDeliveries}</dd>
              </div>
              <div>
                <dt>{copy.statRetryingDeliveries}</dt>
                <dd>{snapshot.stats.retryingDeliveries}</dd>
              </div>
              <div>
                <dt>{copy.statAcceptedDeliveries}</dt>
                <dd>{snapshot.stats.acceptedDeliveries}</dd>
              </div>
              <div>
                <dt>{copy.statDeliveredCount}</dt>
                <dd>{snapshot.stats.deliveredCount}</dd>
              </div>
              <div>
                <dt>{copy.statFailedDeliveries}</dt>
                <dd>{snapshot.stats.failedDeliveries}</dd>
              </div>
            </dl>
          </div>

          <div className="nw-newsletter-panel">
            <h2>{copy.subscribersHeading}</h2>
            {snapshot.subscribers.length === 0 ? (
              <p className="nw-newsletter-meta">{copy.emptySubscribersMsg}</p>
            ) : (
              <ul className="nw-newsletter-list">
                {snapshot.subscribers.map((sub) => (
                  <li key={sub.subscriberId}>
                    {sub.email} · {sub.status} · {sub.tier} · {sub.locale}
                  </li>
                ))}
              </ul>
            )}

            <h2>{copy.suppressionsHeading}</h2>
            {snapshot.suppressions.length === 0 ? (
              <p className="nw-newsletter-meta">{copy.emptySuppressionsMsg}</p>
            ) : (
              <ul className="nw-newsletter-list">
                {snapshot.suppressions.map((sup) => (
                  <li key={sup.email}>
                    {sup.email} · {sup.reason} · {sup.suppressedAtIso}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="nw-newsletter-panel">
            <h2>{copy.deliveriesHeading}</h2>
            {snapshot.deliveries.length === 0 ? (
              <p className="nw-newsletter-meta">{copy.emptyDeliveriesMsg}</p>
            ) : (
              <ul className="nw-newsletter-list">
                {snapshot.deliveries.map((del) => (
                  <li key={del.deliveryId}>
                    {del.recipientEmail} · {del.status} · #{del.attemptCount}
                    {del.lastErrorCode ? ` · ${del.lastErrorCode}` : ''}
                  </li>
                ))}
              </ul>
            )}

            <h2>{copy.optInOutboxHeading}</h2>
            {snapshot.optInOutbox.length === 0 ? (
              <p className="nw-newsletter-meta">{copy.emptyDeliveriesMsg}</p>
            ) : (
              <ul className="nw-newsletter-list">
                {snapshot.optInOutbox.map((job) => (
                  <li key={job.id}>
                    {job.recipientEmail} · {job.status} · #{job.attempts}
                    {job.lastErrorCode ? ` · ${job.lastErrorCode}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {activeTab === 'calendar' && (
        <div className="nw-newsletter-panel">
          <h2>{copy.calendarHeading}</h2>
          <div className="nw-newsletter-composer-grid">
            <label className="nw-newsletter-field">
              <span>{copy.calendarAddTitleLabel}</span>
              <input
                type="text"
                value={newEventTitle}
                onChange={(e) => setNewEventTitle(e.target.value)}
              />
            </label>
            <label className="nw-newsletter-field">
              <span>{copy.calendarAddDateLabel}</span>
              <input
                type="date"
                value={newEventDate}
                onChange={(e) => setNewEventDate(e.target.value)}
              />
            </label>
            <label className="nw-newsletter-field">
              <span>{copy.calendarAddKindLabel}</span>
              <select
                value={newEventKind}
                onChange={(e) =>
                  setNewEventKind(e.target.value as 'essay' | 'newsletter' | 'salon' | 'deadline')
                }
              >
                <option value="newsletter">newsletter</option>
                <option value="essay">essay</option>
                <option value="salon">salon</option>
                <option value="deadline">deadline</option>
              </select>
            </label>
          </div>
          <div className="nw-newsletter-actions">
            <button
              type="button"
              className="nw-newsletter-btn"
              disabled={submitting}
              onClick={() => void handleAddCalendarEvent()}
            >
              {copy.calendarAddBtn}
            </button>
            <button
              type="button"
              className="nw-newsletter-btn"
              onClick={() =>
                downloadFile(
                  'no-wave-editorial-calendar.ics',
                  exportEditorialCalendarToIcs(icsEvents),
                  'text/calendar;charset=utf-8',
                )
              }
            >
              {copy.downloadIcsBtn}
            </button>
          </div>

          {snapshot.calendarEvents.length === 0 ? (
            <p className="nw-newsletter-meta">{copy.emptyCalendarMsg}</p>
          ) : (
            <ul className="nw-newsletter-list">
              {snapshot.calendarEvents.map((ev) => (
                <li key={ev.id}>
                  <span>
                    {ev.dateIso} · {ev.title} ({ev.kind} / {ev.status})
                  </span>{' '}
                  <button
                    type="button"
                    className="nw-newsletter-tab"
                    disabled={submitting}
                    onClick={() => void handleDeleteCalendarEvent(ev.id)}
                  >
                    {copy.calendarDeleteBtn}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <h3>{copy.conflictsHeading}</h3>
          {conflicts.length === 0 ? (
            <p className="nw-newsletter-meta">{copy.noConflictsLabel}</p>
          ) : (
            <ul className="nw-newsletter-list">
              {conflicts.map((c, idx) => (
                <li key={idx}>{c.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
