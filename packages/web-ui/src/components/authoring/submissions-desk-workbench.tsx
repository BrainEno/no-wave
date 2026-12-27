import { useMemo, useState } from 'react';
import { apiErrorMessage } from '../../lib/api-error.ts';
import { getUi } from '../../lib/ui-copy.ts';
import {
  composeEditorialDecisionLetter,
  type DecisionLetterTemplate,
} from '../../lib/submissions/blind-review-engine.ts';
import {
  buildSerialReleaseSchedule,
  type SerializedWorkPlan,
} from '../../lib/submissions/serialization-planner.ts';
import {
  getSubmissionsDeskCopy,
  type SubmissionsLocale,
} from '../../lib/submissions/submissions-copy.ts';

export type SubmissionStatusView =
  | 'received'
  | 'under_review'
  | 'revision_requested'
  | 'accepted'
  | 'declined'
  | 'withdrawn';

export type ReaderRoleView =
  | 'first_reader'
  | 'genre_editor'
  | 'managing_editor'
  | 'guest_critic';

export type BallotVoteView = 'strong_yes' | 'yes' | 'neutral' | 'no' | 'strong_no';

export interface SubmissionBallotItemView {
  readonly id: string;
  readonly readerRole: ReaderRoleView;
  readonly readerLabel: string;
  readonly readerUserId?: string;
  readonly revisionRound: number;
  readonly voice: number;
  readonly structure: number;
  readonly originality: number;
  readonly craft: number;
  readonly thematicFit: number;
  readonly vote: BallotVoteView;
  readonly confidentialNote?: string;
  readonly authorFeedback: string;
  readonly submittedAtIso: string;
  readonly updatedAtIso: string;
}

export interface SubmissionAuditItemView {
  readonly id: string;
  readonly actorUserId: string;
  readonly action: string;
  readonly summary: string;
  readonly createdAtIso: string;
}

export interface SubmissionItemView {
  readonly id: string;
  readonly publicationId: string;
  readonly blindToken: string;
  readonly viewerRole: 'editor' | 'reviewer' | 'author';
  readonly title: string;
  readonly genre: string;
  readonly wordCount: number;
  readonly language: 'zh-CN' | 'zh-TW' | 'en';
  readonly simultaneousSubmission: boolean;
  readonly status: SubmissionStatusView;
  readonly revisionRound: number;
  readonly requiredReaders: number;
  readonly redactedBodyText: string;
  readonly redactionCount: number;
  readonly bodyText?: string;
  readonly authorUserId?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  readonly authorHandle?: string;
  readonly authorAffiliation?: string;
  readonly decisionNote: string | null;
  readonly submittedAtIso: string;
  readonly updatedAtIso: string;
  readonly decidedAtIso: string | null;
  readonly assignments: readonly {
    readonly id: string;
    readonly readerUserId?: string;
    readonly readerRole: ReaderRoleView;
    readonly readerAffiliation?: string;
    readonly assignedAtIso: string;
  }[];
  readonly ballots: readonly SubmissionBallotItemView[];
  readonly consensus: {
    readonly revisionRound: number;
    readonly ballotCount: number;
    readonly requiredReaders: number;
    readonly quorumReached: boolean;
    readonly weightedScore: number;
    readonly isSplitDecision: boolean;
    readonly recommendation: 'accept' | 'revision_requested' | 'decline' | 'pending_quorum';
  };
  readonly sla: {
    readonly elapsedDays: number;
    readonly state: 'on_track' | 'warning' | 'breached';
  };
  readonly auditLogs: readonly SubmissionAuditItemView[];
}

export interface SerialChapterItemView {
  readonly chapterNumber: number;
  readonly slug: string;
  readonly title: string;
  readonly wordCount: number;
  readonly language: 'zh-CN' | 'zh-TW' | 'en';
  readonly accessTier: 'public' | 'subscriber_early' | 'member_only';
  readonly summary: string;
  readonly readyForRelease: boolean;
}

export interface SerializationPlanItemView {
  readonly id: string;
  readonly publicationId: string;
  readonly ownerUserId: string;
  readonly seriesSlug: string;
  readonly seriesTitle: string;
  readonly authorName: string;
  readonly cadence: 'weekly' | 'biweekly' | 'monthly';
  readonly launchDateIso: string;
  readonly chapters: readonly SerialChapterItemView[];
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface SubmissionsDeskSnapshotView {
  readonly publication: {
    readonly id: string;
    readonly title: string;
    readonly ownerUserId: string;
  };
  readonly publications: readonly { readonly id: string; readonly title: string }[];
  readonly actor: {
    readonly userId: string;
    readonly isPublicationOwner: boolean;
  };
  readonly stats: {
    readonly totalSubmissions: number;
    readonly received: number;
    readonly underReview: number;
    readonly revisionRequested: number;
    readonly accepted: number;
    readonly declined: number;
    readonly withdrawn: number;
    readonly slaWarningCount: number;
    readonly slaBreachedCount: number;
    readonly activeSerializationPlans: number;
  };
  readonly editorialQueue: readonly SubmissionItemView[];
  readonly assignedReviews: readonly SubmissionItemView[];
  readonly mySubmissions: readonly SubmissionItemView[];
  readonly serializationPlans: readonly SerializationPlanItemView[];
}

export type SubmissionsDeskLoadState =
  | { readonly status: 'ready'; readonly snapshot: SubmissionsDeskSnapshotView }
  | { readonly status: 'forbidden'; readonly errorCode: string; readonly errorMessage?: string }
  | { readonly status: 'not_found'; readonly errorCode: string; readonly errorMessage?: string }
  | { readonly status: 'unavailable'; readonly errorCode: string; readonly errorMessage?: string };

export interface SubmissionsDeskWorkbenchProps {
  readonly locale: SubmissionsLocale;
  readonly loadState: SubmissionsDeskLoadState;
  readonly apiEndpoint?: string;
}

async function postDeskAction<T>(
  endpoint: string,
  body: Record<string, unknown>,
  locale: SubmissionsLocale,
): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  const uiLocale = locale === 'zh' ? 'zh-CN' : 'en';
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as {
      data?: T;
      error?: { message?: string; code?: string };
    };
    if (!res.ok || json.data === undefined) {
      return {
        ok: false,
        message: apiErrorMessage(json, uiLocale, getUi(uiLocale).errors.internal),
      };
    }
    return { ok: true, data: json.data };
  } catch {
    return {
      ok: false,
      message: getUi(uiLocale).errors.network,
    };
  }
}

export function SubmissionsDeskWorkbench({
  locale,
  loadState,
  apiEndpoint = '/api/authoring/submissions',
}: SubmissionsDeskWorkbenchProps) {
  const copy = getSubmissionsDeskCopy(locale);

  const [snapshot, setSnapshot] = useState<SubmissionsDeskSnapshotView | null>(
    loadState.status === 'ready' ? loadState.snapshot : null,
  );
  const [activeTab, setActiveTab] = useState<'review' | 'intake' | 'letter' | 'serial'>('review');
  const [queueScope, setQueueScope] = useState<'editorial' | 'assigned' | 'mine'>('editorial');
  const [selectedId, setSelectedId] = useState<string>(
    loadState.status === 'ready'
      ? (loadState.snapshot.editorialQueue[0]?.id ??
          loadState.snapshot.assignedReviews[0]?.id ??
          loadState.snapshot.mySubmissions[0]?.id ??
          '')
      : '',
  );
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Intake form state
  const [intakeTitle, setIntakeTitle] = useState('');
  const [intakeGenre, setIntakeGenre] = useState('essay');
  const [intakeLang, setIntakeLang] = useState<'zh-CN' | 'zh-TW' | 'en'>('zh-CN');
  const [intakeAuthorName, setIntakeAuthorName] = useState('');
  const [intakeAuthorEmail, setIntakeAuthorEmail] = useState('');
  const [intakeAuthorHandle, setIntakeAuthorHandle] = useState('');
  const [intakeAuthorAffiliation, setIntakeAuthorAffiliation] = useState('');
  const [intakeRequiredReaders, setIntakeRequiredReaders] = useState(2);
  const [intakeSimultaneous, setIntakeSimultaneous] = useState(false);
  const [intakeBody, setIntakeBody] = useState('');

  // Assign reader form state
  const [readerUserId, setReaderUserId] = useState('');
  const [readerRole, setReaderRole] = useState<ReaderRoleView>('first_reader');
  const [readerAffiliation, setReaderAffiliation] = useState('');

  // Ballot form state
  const [voice, setVoice] = useState(4);
  const [structure, setStructure] = useState(4);
  const [originality, setOriginality] = useState(4);
  const [craft, setCraft] = useState(4);
  const [thematicFit, setThematicFit] = useState(4);
  const [vote, setVote] = useState<BallotVoteView>('yes');
  const [confidentialNote, setConfidentialNote] = useState('');
  const [authorFeedback, setAuthorFeedback] = useState('');

  // Decision & revision state
  const [decisionChoice, setDecisionChoice] = useState<
    'accepted' | 'revision_requested' | 'declined'
  >('accepted');
  const [decisionNote, setDecisionNote] = useState('');
  const [revisionBody, setRevisionBody] = useState('');

  // Decision letter state
  const [template, setTemplate] = useState<DecisionLetterTemplate>('accept');
  const [personalNotes, setPersonalNotes] = useState('');
  const [copied, setCopied] = useState(false);

  // Serialization plan form state
  const [serialSlug, setSerialSlug] = useState('');
  const [serialTitle, setSerialTitle] = useState('');
  const [serialAuthor, setSerialAuthor] = useState('');
  const [serialCadence, setSerialCadence] = useState<'weekly' | 'biweekly' | 'monthly'>('weekly');
  const [serialLaunchDate, setSerialLaunchDate] = useState('2027-01-15');
  const [serialChapters, setSerialChapters] = useState<SerialChapterItemView[]>([
    {
      chapterNumber: 1,
      slug: 'chapter-1',
      title: 'Chapter 1',
      wordCount: 3000,
      language: 'zh-CN',
      accessTier: 'public',
      summary: '',
      readyForRelease: true,
    },
  ]);

  const activeList: readonly SubmissionItemView[] = useMemo(() => {
    if (!snapshot) return [];
    if (queueScope === 'assigned') return snapshot.assignedReviews;
    if (queueScope === 'mine') return snapshot.mySubmissions;
    return snapshot.editorialQueue;
  }, [snapshot, queueScope]);

  const selectedSubmission: SubmissionItemView | null = useMemo(() => {
    if (activeList.length === 0) return null;
    return activeList.find((item) => item.id === selectedId) ?? activeList[0] ?? null;
  }, [activeList, selectedId]);

  const letter = useMemo(
    () =>
      composeEditorialDecisionLetter({
        locale,
        template,
        authorName: selectedSubmission?.authorName ?? 'Author',
        manuscriptTitle: selectedSubmission?.title ?? '',
        issueTitle: snapshot?.publication.title,
        editorName: snapshot?.publication.title ?? 'No Wave Editorial',
        personalizedNotes: personalNotes,
      }),
    [locale, template, selectedSubmission, snapshot, personalNotes],
  );

  const refreshDesk = async (publicationId?: string): Promise<void> => {
    const qs = publicationId ? `?publicationId=${encodeURIComponent(publicationId)}` : '';
    const res = await fetch(`${apiEndpoint}${qs}`);
    const json = (await res.json().catch(() => ({}))) as {
      data?: SubmissionsDeskSnapshotView;
    };
    if (res.ok && json.data) {
      setSnapshot(json.data);
    }
  };

  if (loadState.status !== 'ready' || !snapshot) {
    const heading =
      loadState.status === 'forbidden'
        ? copy.forbiddenHeading
        : loadState.status === 'not_found'
          ? copy.notFoundHeading
          : copy.unavailableHeading;
    const body =
      loadState.status === 'forbidden'
        ? copy.forbiddenBody
        : loadState.status === 'not_found'
          ? copy.notFoundBody
          : copy.unavailableBody;
    return (
      <section className="nw-submissions-shell" aria-label={copy.heading}>
        <header className="nw-submissions-header">
          <p className="nw-submissions-kicker">{copy.kicker}</p>
          <h1 className="nw-submissions-title">{copy.heading}</h1>
        </header>
        <div className="nw-submissions-panel" role="alert">
          <h2>{heading}</h2>
          <p>{body}</p>
          {loadState.status !== 'ready' && loadState.errorCode && (
            <span className="nw-submissions-pill">{loadState.errorCode}</span>
          )}
        </div>
      </section>
    );
  }

  const handleSubmitManuscript = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<SubmissionItemView>(apiEndpoint, {
      intent: 'submit_manuscript',
      publicationId: snapshot.publication.id,
      title: intakeTitle,
      genre: intakeGenre,
      language: intakeLang,
      authorName: intakeAuthorName,
      authorEmail: intakeAuthorEmail,
      authorHandle: intakeAuthorHandle,
      authorAffiliation: intakeAuthorAffiliation,
      requiredReaders: intakeRequiredReaders,
      simultaneousSubmission: intakeSimultaneous,
      bodyText: intakeBody,
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setIntakeTitle('');
    setIntakeBody('');
    setSelectedId(result.data.id);
    setActiveTab('review');
    setQueueScope('editorial');
    setBanner({ kind: 'ok', text: `${result.data.blindToken} — ${result.data.title}` });
    await refreshDesk(snapshot.publication.id);
  };

  const handleAssignReader = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!selectedSubmission) return;
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<SubmissionItemView>(apiEndpoint, {
      intent: 'assign_readers',
      submissionId: selectedSubmission.id,
      readers: [
        {
          readerUserId,
          readerRole,
          readerAffiliation,
        },
      ],
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setReaderUserId('');
    setReaderAffiliation('');
    setBanner({ kind: 'ok', text: `Assigned reader to ${result.data.blindToken}` });
    await refreshDesk(snapshot.publication.id);
  };

  const handleRecordBallot = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!selectedSubmission) return;
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<SubmissionItemView>(apiEndpoint, {
      intent: 'record_ballot',
      submissionId: selectedSubmission.id,
      voice,
      structure,
      originality,
      craft,
      thematicFit,
      vote,
      confidentialNote,
      authorFeedback,
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setConfidentialNote('');
    setAuthorFeedback('');
    setBanner({ kind: 'ok', text: `Ballot saved (${result.data.consensus.weightedScore} / 5.0)` });
    await refreshDesk(snapshot.publication.id);
  };

  const handleRecordDecision = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!selectedSubmission) return;
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<SubmissionItemView>(apiEndpoint, {
      intent: 'record_decision',
      submissionId: selectedSubmission.id,
      decision: decisionChoice,
      decisionNote,
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setBanner({ kind: 'ok', text: `Decision saved: ${result.data.status}` });
    await refreshDesk(snapshot.publication.id);
  };

  const handleSubmitRevision = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!selectedSubmission) return;
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<SubmissionItemView>(apiEndpoint, {
      intent: 'submit_revision',
      submissionId: selectedSubmission.id,
      bodyText: revisionBody,
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setRevisionBody('');
    setBanner({ kind: 'ok', text: `Revision round ${result.data.revisionRound} submitted` });
    await refreshDesk(snapshot.publication.id);
  };

  const handleWithdraw = async (): Promise<void> => {
    if (!selectedSubmission) return;
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<SubmissionItemView>(apiEndpoint, {
      intent: 'withdraw_submission',
      submissionId: selectedSubmission.id,
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setBanner({ kind: 'ok', text: `${result.data.blindToken} withdrawn` });
    await refreshDesk(snapshot.publication.id);
  };

  const handleSaveSerialization = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<SerializationPlanItemView>(apiEndpoint, {
      intent: 'save_serialization_plan',
      publicationId: snapshot.publication.id,
      seriesSlug: serialSlug,
      seriesTitle: serialTitle,
      authorName: serialAuthor,
      cadence: serialCadence,
      launchDateIso: serialLaunchDate,
      chapters: serialChapters,
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setBanner({ kind: 'ok', text: `Saved serialization plan: ${result.data.seriesTitle}` });
    await refreshDesk(snapshot.publication.id);
  };

  const handleDeleteSerialization = async (planId: string): Promise<void> => {
    setBusy(true);
    setBanner(null);
    const result = await postDeskAction<{ deleted: true; id: string }>(apiEndpoint, {
      intent: 'delete_serialization_plan',
      publicationId: snapshot.publication.id,
      planId,
    }, locale);
    setBusy(false);
    if (!result.ok) {
      setBanner({ kind: 'err', text: result.message });
      return;
    }
    setBanner({ kind: 'ok', text: 'Serialization plan deleted' });
    await refreshDesk(snapshot.publication.id);
  };

  const handleCopyLetter = async (): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(`${letter.subject}\n\n${letter.body}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="nw-submissions-shell" aria-label={copy.heading}>
      <header className="nw-submissions-header">
        <p className="nw-submissions-kicker">{copy.kicker}</p>
        <h1 className="nw-submissions-title">{copy.heading}</h1>
        <p className="nw-submissions-subtitle">{copy.subtitle}</p>
        <div className="nw-submissions-stats">
          <div className="nw-submissions-stat-card">
            <span>{copy.statTotal}</span>
            <strong>{snapshot.stats.totalSubmissions}</strong>
          </div>
          <div className="nw-submissions-stat-card">
            <span>{copy.statUnderReview}</span>
            <strong>{snapshot.stats.underReview}</strong>
          </div>
          <div className="nw-submissions-stat-card">
            <span>{copy.statAccepted}</span>
            <strong>{snapshot.stats.accepted}</strong>
          </div>
          <div className="nw-submissions-stat-card">
            <span>{copy.statSlaAlerts}</span>
            <strong>{snapshot.stats.slaWarningCount + snapshot.stats.slaBreachedCount}</strong>
          </div>
        </div>
      </header>

      {banner && (
        <div
          className={
            banner.kind === 'err' ? 'nw-submissions-banner-err' : 'nw-submissions-banner-ok'
          }
          role="status"
        >
          {banner.text}
        </div>
      )}

      <nav className="nw-submissions-tabs" aria-label={copy.heading}>
        <button
          type="button"
          className={
            activeTab === 'review' ? 'nw-submissions-tab nw-submissions-tab-active' : 'nw-submissions-tab'
          }
          onClick={() => setActiveTab('review')}
        >
          {copy.tabBlindReview}
        </button>
        <button
          type="button"
          className={
            activeTab === 'intake' ? 'nw-submissions-tab nw-submissions-tab-active' : 'nw-submissions-tab'
          }
          onClick={() => setActiveTab('intake')}
        >
          {copy.tabIntake}
        </button>
        <button
          type="button"
          className={
            activeTab === 'letter' ? 'nw-submissions-tab nw-submissions-tab-active' : 'nw-submissions-tab'
          }
          onClick={() => setActiveTab('letter')}
        >
          {copy.tabDecisionLetter}
        </button>
        <button
          type="button"
          className={
            activeTab === 'serial' ? 'nw-submissions-tab nw-submissions-tab-active' : 'nw-submissions-tab'
          }
          onClick={() => setActiveTab('serial')}
        >
          {copy.tabSerialization}
        </button>
      </nav>

      {activeTab === 'review' && (
        <div className="nw-submissions-stack">
          <div className="nw-submissions-scope-bar">
            <button
              type="button"
              className={
                queueScope === 'editorial'
                  ? 'nw-submissions-tab nw-submissions-tab-active'
                  : 'nw-submissions-tab'
              }
              onClick={() => setQueueScope('editorial')}
            >
              {copy.queueScopeEditorial} ({snapshot.editorialQueue.length})
            </button>
            <button
              type="button"
              className={
                queueScope === 'assigned'
                  ? 'nw-submissions-tab nw-submissions-tab-active'
                  : 'nw-submissions-tab'
              }
              onClick={() => setQueueScope('assigned')}
            >
              {copy.queueScopeAssigned} ({snapshot.assignedReviews.length})
            </button>
            <button
              type="button"
              className={
                queueScope === 'mine'
                  ? 'nw-submissions-tab nw-submissions-tab-active'
                  : 'nw-submissions-tab'
              }
              onClick={() => setQueueScope('mine')}
            >
              {copy.queueScopeMine} ({snapshot.mySubmissions.length})
            </button>
          </div>

          {activeList.length === 0 || !selectedSubmission ? (
            <div className="nw-submissions-panel">
              <h2>{copy.emptyQueueHeading}</h2>
              <p>{copy.emptyQueueBody}</p>
            </div>
          ) : (
            <div className="nw-submissions-grid">
              <div className="nw-submissions-panel">
                <ul className="nw-submissions-queue-list">
                  {activeList.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={
                          item.id === selectedSubmission.id
                            ? 'nw-submissions-queue-item nw-submissions-queue-item-active'
                            : 'nw-submissions-queue-item'
                        }
                        onClick={() => setSelectedId(item.id)}
                      >
                        <div className="nw-submissions-ballot-head">
                          <strong>{item.title}</strong>
                          <span className="nw-submissions-pill">
                            {copy.statusLabels[item.status]}
                          </span>
                        </div>
                        <span className="nw-submissions-meta">
                          {item.blindToken} · R{item.revisionRound} · {item.wordCount}w · SLA{' '}
                          {item.sla.elapsedDays}d ({item.sla.state})
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>

                <div className="nw-submissions-panel-head">
                  <h2>{copy.redactionHeading}</h2>
                  <span className="nw-submissions-pill">
                    {copy.redactionTotalLabel}: {selectedSubmission.redactionCount}
                  </span>
                </div>
                <pre className="nw-submissions-manuscript">
                  {selectedSubmission.redactedBodyText}
                </pre>

                {selectedSubmission.auditLogs.length > 0 && (
                  <div className="nw-submissions-warnings">
                    <h3>{copy.auditHeading}</h3>
                    <ul className="nw-submissions-ballot-list">
                      {selectedSubmission.auditLogs.map((entry) => (
                        <li key={entry.id} className="nw-submissions-ballot">
                          <span className="nw-submissions-meta">
                            {entry.createdAtIso} · {entry.action}
                          </span>
                          <span>{entry.summary}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="nw-submissions-panel">
                <div className="nw-submissions-panel-head">
                  <h2>{copy.consensusHeading}</h2>
                  {selectedSubmission.consensus.isSplitDecision && (
                    <span className="nw-submissions-warn">{copy.splitDecisionBadge}</span>
                  )}
                </div>
                <p className="nw-submissions-summary-line">
                  {copy.weightedScoreLabel}:{' '}
                  <strong>{selectedSubmission.consensus.weightedScore} / 5.0</strong> ·{' '}
                  {copy.quorumLabel}:{' '}
                  <strong>
                    {selectedSubmission.consensus.ballotCount} /{' '}
                    {selectedSubmission.consensus.requiredReaders}
                  </strong>{' '}
                  · {copy.recommendedActionLabel}:{' '}
                  <strong>
                    {copy.actionLabels[
                      selectedSubmission.consensus.recommendation === 'revision_requested'
                        ? 'revise_and_resubmit'
                        : selectedSubmission.consensus.recommendation
                    ]}
                  </strong>
                </p>

                <ul className="nw-submissions-ballot-list">
                  {selectedSubmission.ballots.map((b) => (
                    <li key={b.id} className="nw-submissions-ballot">
                      <div className="nw-submissions-ballot-head">
                        <strong>
                          {b.readerLabel} · R{b.revisionRound}
                        </strong>
                        <span className="nw-submissions-pill">{b.vote}</span>
                      </div>
                      <span className="nw-submissions-meta">
                        V:{b.voice} S:{b.structure} O:{b.originality} C:{b.craft} T:{b.thematicFit}
                      </span>
                      {b.authorFeedback && <p>{b.authorFeedback}</p>}
                      {b.confidentialNote && (
                        <p className="nw-submissions-meta">
                          [Editorial] {b.confidentialNote}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>

                {selectedSubmission.viewerRole === 'editor' && (
                  <form className="nw-submissions-form" onSubmit={(e) => void handleAssignReader(e)}>
                    <h3>{copy.assignHeading}</h3>
                    <label className="nw-submissions-field">
                      <span>{copy.readerUserIdLabel}</span>
                      <input
                        type="text"
                        required
                        value={readerUserId}
                        onChange={(e) => setReaderUserId(e.target.value)}
                      />
                    </label>
                    <label className="nw-submissions-field">
                      <span>{copy.readerRoleLabel}</span>
                      <select
                        value={readerRole}
                        onChange={(e) => setReaderRole(e.target.value as ReaderRoleView)}
                      >
                        <option value="first_reader">first_reader</option>
                        <option value="genre_editor">genre_editor</option>
                        <option value="managing_editor">managing_editor</option>
                        <option value="guest_critic">guest_critic</option>
                      </select>
                    </label>
                    <label className="nw-submissions-field">
                      <span>{copy.readerAffiliationLabel}</span>
                      <input
                        type="text"
                        value={readerAffiliation}
                        onChange={(e) => setReaderAffiliation(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="nw-submissions-btn-primary" disabled={busy}>
                      {busy ? copy.savingLabel : copy.assignBtn}
                    </button>
                  </form>
                )}

                {(selectedSubmission.viewerRole === 'editor' ||
                  selectedSubmission.viewerRole === 'reviewer') && (
                  <form className="nw-submissions-form" onSubmit={(e) => void handleRecordBallot(e)}>
                    <h3>{copy.ballotHeading}</h3>
                    <div className="nw-submissions-score-grid">
                      <label className="nw-submissions-field">
                        <span>{copy.scoreVoice}</span>
                        <input
                          type="number"
                          min={1}
                          max={5}
                          value={voice}
                          onChange={(e) => setVoice(Number(e.target.value))}
                        />
                      </label>
                      <label className="nw-submissions-field">
                        <span>{copy.scoreStructure}</span>
                        <input
                          type="number"
                          min={1}
                          max={5}
                          value={structure}
                          onChange={(e) => setStructure(Number(e.target.value))}
                        />
                      </label>
                      <label className="nw-submissions-field">
                        <span>{copy.scoreOriginality}</span>
                        <input
                          type="number"
                          min={1}
                          max={5}
                          value={originality}
                          onChange={(e) => setOriginality(Number(e.target.value))}
                        />
                      </label>
                      <label className="nw-submissions-field">
                        <span>{copy.scoreCraft}</span>
                        <input
                          type="number"
                          min={1}
                          max={5}
                          value={craft}
                          onChange={(e) => setCraft(Number(e.target.value))}
                        />
                      </label>
                      <label className="nw-submissions-field">
                        <span>{copy.scoreThematicFit}</span>
                        <input
                          type="number"
                          min={1}
                          max={5}
                          value={thematicFit}
                          onChange={(e) => setThematicFit(Number(e.target.value))}
                        />
                      </label>
                    </div>
                    <label className="nw-submissions-field">
                      <span>{copy.voteLabel}</span>
                      <select
                        value={vote}
                        onChange={(e) => setVote(e.target.value as BallotVoteView)}
                      >
                        <option value="strong_yes">strong_yes</option>
                        <option value="yes">yes</option>
                        <option value="neutral">neutral</option>
                        <option value="no">no</option>
                        <option value="strong_no">strong_no</option>
                      </select>
                    </label>
                    <label className="nw-submissions-field">
                      <span>{copy.confidentialNoteLabel}</span>
                      <textarea
                        rows={2}
                        value={confidentialNote}
                        onChange={(e) => setConfidentialNote(e.target.value)}
                      />
                    </label>
                    <label className="nw-submissions-field">
                      <span>{copy.authorFeedbackLabel}</span>
                      <textarea
                        rows={2}
                        value={authorFeedback}
                        onChange={(e) => setAuthorFeedback(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="nw-submissions-btn-primary" disabled={busy}>
                      {busy ? copy.savingLabel : copy.submitBallotBtn}
                    </button>
                  </form>
                )}

                {selectedSubmission.viewerRole === 'editor' && (
                  <form
                    className="nw-submissions-form"
                    onSubmit={(e) => void handleRecordDecision(e)}
                  >
                    <h3>{copy.decisionHeading}</h3>
                    <label className="nw-submissions-field">
                      <span>{copy.decisionSelectLabel}</span>
                      <select
                        value={decisionChoice}
                        onChange={(e) =>
                          setDecisionChoice(
                            e.target.value as 'accepted' | 'revision_requested' | 'declined',
                          )
                        }
                      >
                        <option value="accepted">{copy.templateAccept}</option>
                        <option value="revision_requested">{copy.templateRevise}</option>
                        <option value="declined">{copy.templateStandardDecline}</option>
                      </select>
                    </label>
                    <label className="nw-submissions-field">
                      <span>{copy.decisionNoteLabel}</span>
                      <textarea
                        rows={2}
                        value={decisionNote}
                        onChange={(e) => setDecisionNote(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="nw-submissions-btn-primary" disabled={busy}>
                      {busy ? copy.savingLabel : copy.recordDecisionBtn}
                    </button>
                  </form>
                )}

                {selectedSubmission.viewerRole === 'author' &&
                  selectedSubmission.status === 'revision_requested' && (
                    <form
                      className="nw-submissions-form"
                      onSubmit={(e) => void handleSubmitRevision(e)}
                    >
                      <h3>{copy.revisionHeading}</h3>
                      <label className="nw-submissions-field">
                        <span>{copy.revisionBodyLabel}</span>
                        <textarea
                          rows={5}
                          required
                          value={revisionBody}
                          onChange={(e) => setRevisionBody(e.target.value)}
                        />
                      </label>
                      <button type="submit" className="nw-submissions-btn-primary" disabled={busy}>
                        {busy ? copy.savingLabel : copy.submitRevisionBtn}
                      </button>
                    </form>
                  )}

                {(selectedSubmission.viewerRole === 'author' ||
                  selectedSubmission.viewerRole === 'editor') &&
                  selectedSubmission.status !== 'withdrawn' &&
                  selectedSubmission.status !== 'accepted' &&
                  selectedSubmission.status !== 'declined' && (
                    <button
                      type="button"
                      className="nw-submissions-tab"
                      disabled={busy}
                      onClick={() => void handleWithdraw()}
                    >
                      {copy.withdrawBtn}
                    </button>
                  )}
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'intake' && (
        <form className="nw-submissions-panel" onSubmit={(e) => void handleSubmitManuscript(e)}>
          <h2>{copy.intakeHeading}</h2>
          <div className="nw-submissions-grid">
            <label className="nw-submissions-field">
              <span>{copy.titleLabel}</span>
              <input
                type="text"
                required
                value={intakeTitle}
                onChange={(e) => setIntakeTitle(e.target.value)}
              />
            </label>
            <label className="nw-submissions-field">
              <span>{copy.genreLabel}</span>
              <input
                type="text"
                required
                value={intakeGenre}
                onChange={(e) => setIntakeGenre(e.target.value)}
              />
            </label>
            <label className="nw-submissions-field">
              <span>{copy.languageLabel}</span>
              <select
                value={intakeLang}
                onChange={(e) => setIntakeLang(e.target.value as 'zh-CN' | 'zh-TW' | 'en')}
              >
                <option value="zh-CN">zh-CN</option>
                <option value="zh-TW">zh-TW</option>
                <option value="en">en</option>
              </select>
            </label>
            <label className="nw-submissions-field">
              <span>{copy.authorNameLabel}</span>
              <input
                type="text"
                required
                value={intakeAuthorName}
                onChange={(e) => setIntakeAuthorName(e.target.value)}
              />
            </label>
            <label className="nw-submissions-field">
              <span>{copy.authorEmailLabel}</span>
              <input
                type="email"
                value={intakeAuthorEmail}
                onChange={(e) => setIntakeAuthorEmail(e.target.value)}
              />
            </label>
            <label className="nw-submissions-field">
              <span>{copy.authorHandleLabel}</span>
              <input
                type="text"
                value={intakeAuthorHandle}
                onChange={(e) => setIntakeAuthorHandle(e.target.value)}
              />
            </label>
            <label className="nw-submissions-field">
              <span>{copy.authorAffiliationLabel}</span>
              <input
                type="text"
                value={intakeAuthorAffiliation}
                onChange={(e) => setIntakeAuthorAffiliation(e.target.value)}
              />
            </label>
            <label className="nw-submissions-field">
              <span>{copy.requiredReadersLabel}</span>
              <input
                type="number"
                min={1}
                max={7}
                value={intakeRequiredReaders}
                onChange={(e) => setIntakeRequiredReaders(Number(e.target.value))}
              />
            </label>
          </div>
          <label className="nw-submissions-checkbox">
            <input
              type="checkbox"
              checked={intakeSimultaneous}
              onChange={(e) => setIntakeSimultaneous(e.target.checked)}
            />
            <span>{copy.simultaneousLabel}</span>
          </label>
          <label className="nw-submissions-field">
            <span>{copy.manuscriptBodyLabel}</span>
            <textarea
              rows={8}
              required
              value={intakeBody}
              onChange={(e) => setIntakeBody(e.target.value)}
            />
          </label>
          <button type="submit" className="nw-submissions-btn-primary" disabled={busy}>
            {busy ? copy.savingLabel : copy.submitManuscriptBtn}
          </button>
        </form>
      )}

      {activeTab === 'letter' && (
        <div className="nw-submissions-panel">
          <label className="nw-submissions-field">
            <span>{copy.letterTemplateLabel}</span>
            <select
              value={template}
              onChange={(e) => {
                setTemplate(e.target.value as DecisionLetterTemplate);
                setCopied(false);
              }}
            >
              <option value="accept">{copy.templateAccept}</option>
              <option value="revise_and_resubmit">{copy.templateRevise}</option>
              <option value="tiered_decline">{copy.templateTieredDecline}</option>
              <option value="standard_decline">{copy.templateStandardDecline}</option>
            </select>
          </label>

          <label className="nw-submissions-field">
            <span>{copy.personalNotesLabel}</span>
            <textarea
              rows={3}
              value={personalNotes}
              onChange={(e) => {
                setPersonalNotes(e.target.value);
                setCopied(false);
              }}
              placeholder={copy.personalNotesPlaceholder}
            />
          </label>

          <p className="nw-submissions-letter-subject">
            <strong>{copy.letterSubjectLabel}:</strong> {letter.subject}
          </p>
          <pre className="nw-submissions-manuscript">{letter.body}</pre>

          <button
            type="button"
            className="nw-submissions-btn-primary"
            onClick={() => void handleCopyLetter()}
          >
            {copied ? copy.copiedLetterBtn : copy.copyLetterBtn}
          </button>
        </div>
      )}

      {activeTab === 'serial' && (
        <div className="nw-submissions-stack">
          <div className="nw-submissions-panel">
            <h2>{copy.serialHeading}</h2>
            {snapshot.serializationPlans.length === 0 ? (
              <p>{copy.serialEmptyBody}</p>
            ) : (
              <div className="nw-submissions-stack">
                {snapshot.serializationPlans.map((plan) => {
                  const mapped: SerializedWorkPlan = {
                    seriesId: plan.id,
                    seriesSlug: plan.seriesSlug,
                    seriesTitle: plan.seriesTitle,
                    authorName: plan.authorName,
                    cadence: plan.cadence,
                    launchDateIso: plan.launchDateIso,
                    chapters: plan.chapters.map((chapter) => ({
                      ...chapter,
                      language: chapter.language === 'en' ? 'en' : 'zh-CN',
                      accessTier:
                        chapter.accessTier === 'member_only'
                          ? 'subscriber_only'
                          : chapter.accessTier,
                    })),
                  };
                  const report = buildSerialReleaseSchedule(mapped);
                  return (
                    <div key={plan.id} className="nw-submissions-ballot">
                      <div className="nw-submissions-panel-head">
                        <strong>
                          {plan.seriesTitle} ({plan.seriesSlug})
                        </strong>
                        <span className="nw-submissions-pill">
                          {copy.serialReadinessLabel}: {report.readinessPercent}%
                        </span>
                      </div>
                      {report.finalReleaseDateIso && (
                        <p className="nw-submissions-summary-line">
                          {copy.serialFinalDateLabel}:{' '}
                          <strong>{report.finalReleaseDateIso}</strong>
                        </p>
                      )}
                      <ol className="nw-submissions-chapter-list">
                        {report.schedule.map((ch) => (
                          <li key={ch.slug} className="nw-submissions-chapter">
                            <strong>
                              #{ch.chapterNumber} {ch.title}
                            </strong>
                            <span>
                              {ch.releaseDateIso} · {ch.accessTier} · {ch.readingMinutes}m
                            </span>
                          </li>
                        ))}
                      </ol>
                      <button
                        type="button"
                        className="nw-submissions-tab"
                        disabled={busy}
                        onClick={() => void handleDeleteSerialization(plan.id)}
                      >
                        {copy.serialDeleteBtn}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <form
            className="nw-submissions-panel"
            onSubmit={(e) => void handleSaveSerialization(e)}
          >
            <div className="nw-submissions-grid">
              <label className="nw-submissions-field">
                <span>{copy.serialSlugLabel}</span>
                <input
                  type="text"
                  required
                  value={serialSlug}
                  onChange={(e) => setSerialSlug(e.target.value)}
                />
              </label>
              <label className="nw-submissions-field">
                <span>{copy.serialTitleLabel}</span>
                <input
                  type="text"
                  required
                  value={serialTitle}
                  onChange={(e) => setSerialTitle(e.target.value)}
                />
              </label>
              <label className="nw-submissions-field">
                <span>{copy.serialAuthorLabel}</span>
                <input
                  type="text"
                  required
                  value={serialAuthor}
                  onChange={(e) => setSerialAuthor(e.target.value)}
                />
              </label>
              <label className="nw-submissions-field">
                <span>{copy.serialCadenceLabel}</span>
                <select
                  value={serialCadence}
                  onChange={(e) =>
                    setSerialCadence(e.target.value as 'weekly' | 'biweekly' | 'monthly')
                  }
                >
                  <option value="weekly">weekly</option>
                  <option value="biweekly">biweekly</option>
                  <option value="monthly">monthly</option>
                </select>
              </label>
              <label className="nw-submissions-field">
                <span>{copy.serialLaunchDateLabel}</span>
                <input
                  type="text"
                  required
                  value={serialLaunchDate}
                  onChange={(e) => setSerialLaunchDate(e.target.value)}
                />
              </label>
            </div>
            <div className="nw-submissions-scope-bar">
              <button
                type="button"
                className="nw-submissions-tab"
                onClick={() =>
                  setSerialChapters((prev) => [
                    ...prev,
                    {
                      chapterNumber: prev.length + 1,
                      slug: `chapter-${prev.length + 1}`,
                      title: `Chapter ${prev.length + 1}`,
                      wordCount: 3000,
                      language: 'zh-CN',
                      accessTier: 'subscriber_early',
                      summary: '',
                      readyForRelease: false,
                    },
                  ])
                }
              >
                {copy.serialAddChapterBtn} ({serialChapters.length})
              </button>
              <button type="submit" className="nw-submissions-btn-primary" disabled={busy}>
                {busy ? copy.savingLabel : copy.serialSaveBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
