'use client';

import { useMemo, useState } from 'react';
import {
  buildBlindReadingPacket,
  composeEditorialDecisionLetter,
  evaluateBlindReviewConsensus,
  type BlindReaderBallot,
  type BlindRedactionInput,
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

export interface SubmissionsDeskWorkbenchProps {
  locale: SubmissionsLocale;
  packetId: string;
  submission: BlindRedactionInput;
  ballots: BlindReaderBallot[];
  serialPlan: SerializedWorkPlan;
  editorName: string;
  issueTitle?: string;
}

export function SubmissionsDeskWorkbench({
  locale,
  packetId,
  submission,
  ballots,
  serialPlan,
  editorName,
  issueTitle,
}: SubmissionsDeskWorkbenchProps) {
  const copy = getSubmissionsDeskCopy(locale);
  const [activeTab, setActiveTab] = useState<'review' | 'letter' | 'serial'>('review');
  const [template, setTemplate] = useState<DecisionLetterTemplate>('accept');
  const [personalNotes, setPersonalNotes] = useState('');
  const [copied, setCopied] = useState(false);

  const blindPacket = useMemo(
    () => buildBlindReadingPacket(packetId, submission),
    [packetId, submission],
  );
  const consensus = useMemo(() => evaluateBlindReviewConsensus(ballots), [ballots]);
  const letter = useMemo(
    () =>
      composeEditorialDecisionLetter({
        locale,
        template,
        authorName: submission.authorName,
        manuscriptTitle: submission.manuscriptTitle,
        issueTitle,
        editorName,
        personalizedNotes: personalNotes,
      }),
    [locale, template, submission.authorName, submission.manuscriptTitle, issueTitle, editorName, personalNotes],
  );
  const serialReport = useMemo(() => buildSerialReleaseSchedule(serialPlan), [serialPlan]);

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
      </header>

      <nav className="nw-submissions-tabs" aria-label={copy.heading}>
        <button
          type="button"
          className={activeTab === 'review' ? 'nw-submissions-tab nw-submissions-tab-active' : 'nw-submissions-tab'}
          onClick={() => setActiveTab('review')}
        >
          {copy.tabBlindReview}
        </button>
        <button
          type="button"
          className={activeTab === 'letter' ? 'nw-submissions-tab nw-submissions-tab-active' : 'nw-submissions-tab'}
          onClick={() => setActiveTab('letter')}
        >
          {copy.tabDecisionLetter}
        </button>
        <button
          type="button"
          className={activeTab === 'serial' ? 'nw-submissions-tab nw-submissions-tab-active' : 'nw-submissions-tab'}
          onClick={() => setActiveTab('serial')}
        >
          {copy.tabSerialization}
        </button>
      </nav>

      {activeTab === 'review' && (
        <div className="nw-submissions-grid">
          <div className="nw-submissions-panel">
            <div className="nw-submissions-panel-head">
              <h2>{copy.redactionHeading}</h2>
              <span className="nw-submissions-pill">
                {copy.redactionTotalLabel}: {blindPacket.totalRedactions}
              </span>
            </div>
            <pre className="nw-submissions-manuscript">{blindPacket.anonymizedBody}</pre>
          </div>

          <div className="nw-submissions-panel">
            <div className="nw-submissions-panel-head">
              <h2>{copy.consensusHeading}</h2>
              {consensus.isSplitDecision && (
                <span className="nw-submissions-warn">{copy.splitDecisionBadge}</span>
              )}
            </div>
            <p className="nw-submissions-summary-line">
              {copy.weightedScoreLabel}: <strong>{consensus.weightedAverageScore} / 5.0</strong> ·{' '}
              {copy.recommendedActionLabel}:{' '}
              <strong>{copy.actionLabels[consensus.recommendedAction]}</strong>
            </p>
            <ul className="nw-submissions-ballot-list">
              {ballots.map((b) => (
                <li key={b.readerId} className="nw-submissions-ballot">
                  <div className="nw-submissions-ballot-head">
                    <strong>{b.readerRole}</strong>
                    <span className="nw-submissions-pill">{b.vote}</span>
                  </div>
                  <p>{b.craftNotes}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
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
        <div className="nw-submissions-panel">
          <div className="nw-submissions-panel-head">
            <h2>{copy.serialHeading}</h2>
            <span className="nw-submissions-pill">
              {copy.serialReadinessLabel}: {serialReport.readinessPercent}%
            </span>
          </div>
          {serialReport.finalReleaseDateIso && (
            <p className="nw-submissions-summary-line">
              {copy.serialFinalDateLabel}: <strong>{serialReport.finalReleaseDateIso}</strong>
            </p>
          )}
          <div className="nw-submissions-warnings">
            <h3>{copy.serialWarningsHeading}</h3>
            {serialReport.pacingWarnings.length === 0 ? (
              <p>{copy.serialNoWarnings}</p>
            ) : (
              <ul>
                {serialReport.pacingWarnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}
          </div>
          <ol className="nw-submissions-chapter-list">
            {serialReport.schedule.map((ch) => (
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
        </div>
      )}
    </section>
  );
}
