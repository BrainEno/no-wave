"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { MODERATION_MAX_NOTE_LENGTH } from "@no-wave/web-http";
import {
  getModerationCopy,
  type ModerationLocale,
} from "../../lib/moderation-copy.ts";
import {
  createModerationIdempotencyKey,
  parseModerationDecisionNotice,
  summarizeAppealWindow,
  validateAppealDraft,
  type ModerationDecisionNotice,
} from "../../lib/moderation-state.ts";

export type ModerationDecisionsPanelProps = {
  initialDecisionId?: string;
  locale?: ModerationLocale;
  decisionEndpointBase?: string;
};

export function ModerationDecisionsPanel({
  initialDecisionId = "",
  locale = "zh-CN",
  decisionEndpointBase = "/api/authoring/moderation/decisions",
}: ModerationDecisionsPanelProps) {
  const copy = getModerationCopy(locale);
  const lookupId = useId();
  const appealNoteId = useId();

  const [decisionIdInput, setDecisionIdInput] = useState(initialDecisionId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<ModerationDecisionNotice | null>(null);

  const [appealNote, setAppealNote] = useState("");
  const [appealing, setAppealing] = useState(false);
  const [appealError, setAppealError] = useState("");
  const [appealSubmittedId, setAppealSubmittedId] = useState<string | null>(null);
  const [appealKey, setAppealKey] = useState(() =>
    createModerationIdempotencyKey("appeal"),
  );

  const fetchDecision = useCallback(async (id: string) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    setLoading(true);
    setError("");
    setNotice(null);
    setAppealSubmittedId(null);
    setAppealError("");
    try {
      const response = await fetch(
        `${decisionEndpointBase}/${encodeURIComponent(trimmed)}`,
        { credentials: "same-origin" },
      );
      if (response.status === 401) {
        setError(copy.unauthenticatedNotice);
        return;
      }
      if (!response.ok) {
        setError(copy.disabledNotice);
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      const parsed = parseModerationDecisionNotice(payload);
      if (!parsed) {
        setError(copy.disabledNotice);
        return;
      }
      setNotice(parsed);
      setAppealKey(createModerationIdempotencyKey("appeal"));
    } catch {
      setError(copy.disabledNotice);
    } finally {
      setLoading(false);
    }
  }, [copy.disabledNotice, copy.unauthenticatedNotice, decisionEndpointBase]);

  useEffect(() => {
    if (initialDecisionId.trim()) {
      void fetchDecision(initialDecisionId);
    }
  }, [fetchDecision, initialDecisionId]);

  async function handleAppealSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!notice) return;
    setAppealError("");
    const checked = validateAppealDraft({ notice, note: appealNote });
    if (!checked.ok) {
      setAppealError(checked.message);
      return;
    }
    setAppealing(true);
    try {
      const response = await fetch(
        `${decisionEndpointBase}/${encodeURIComponent(notice.id)}/appeals`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "idempotency-key": appealKey,
          },
          body: JSON.stringify(checked.value.note ? { note: checked.value.note } : {}),
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          typeof payload === "object" &&
          payload !== null &&
          "error" in payload &&
          typeof (payload as { error?: { message?: unknown } }).error?.message === "string"
            ? (payload as { error: { message: string } }).error.message
            : copy.disabledNotice;
        setAppealError(message);
        return;
      }
      const id =
        typeof payload === "object" &&
        payload !== null &&
        "data" in payload &&
        typeof (payload as { data?: { id?: unknown } }).data?.id === "string"
          ? (payload as { data: { id: string } }).data.id
          : notice.id;
      setAppealSubmittedId(id);
      setAppealNote("");
      setAppealKey(createModerationIdempotencyKey("appeal"));
    } catch {
      setAppealError(copy.disabledNotice);
    } finally {
      setAppealing(false);
    }
  }

  const appealWindow = notice ? summarizeAppealWindow(notice) : null;
  const remaining = Math.max(0, MODERATION_MAX_NOTE_LENGTH - appealNote.length);

  return (
    <section className="nw-mod-page" aria-labelledby="mod-decisions-heading">
      <header className="nw-mod-page__header">
        <p className="nw-kicker">ADR 0026</p>
        <h1 id="mod-decisions-heading" className="nw-mod-page__title">
          {copy.decisionSectionTitle}
        </h1>
        <p className="nw-mod-page__subtitle">{copy.decisionEmpty}</p>
      </header>

      <aside className="nw-mod-banner" role="note">
        {copy.nonEmergencyBanner}
      </aside>

      <form
        className="nw-mod-lookup"
        onSubmit={(e) => {
          e.preventDefault();
          void fetchDecision(decisionIdInput);
        }}
      >
        <label htmlFor={lookupId} className="nw-sr">
          {copy.decisionSectionTitle}
        </label>
        <input
          id={lookupId}
          type="text"
          className="nw-mod-input"
          value={decisionIdInput}
          placeholder="dec_..."
          onChange={(e) => setDecisionIdInput(e.target.value)}
        />
        <button
          type="submit"
          className="nw-mod-btn nw-mod-btn--primary"
          disabled={loading || decisionIdInput.trim().length === 0}
        >
          {loading ? copy.submittingLabel : copy.decisionSectionTitle}
        </button>
      </form>

      {error ? (
        <p className="nw-mod-error" role="alert">
          {error}
        </p>
      ) : null}

      {notice ? (
        <article className="nw-mod-card" data-testid="moderation-decision-card">
          <dl className="nw-mod-meta">
            <div className="nw-mod-meta__row">
              <dt>ID</dt>
              <dd className="nw-mod-code">{notice.id}</dd>
            </div>
            <div className="nw-mod-meta__row">
              <dt>{copy.receiptCaseIdLabel}</dt>
              <dd className="nw-mod-code">{notice.caseId}</dd>
            </div>
            <div className="nw-mod-meta__row">
              <dt>{copy.decisionActions[notice.action]}</dt>
              <dd>{copy.reasonCategories[notice.reasonCategory]}</dd>
            </div>
          </dl>

          {appealWindow?.open ? (
            <p className="nw-mod-pill">
              {copy.appealWindowRemaining(appealWindow.remainingDays)}
            </p>
          ) : (
            <p className="nw-mod-muted">{copy.appealWindowClosedNotice}</p>
          )}

          {appealSubmittedId ? (
            <div className="nw-mod-success" role="status">
              <p>{copy.appealSubmittedNotice}</p>
              <p className="nw-mod-code">{appealSubmittedId}</p>
            </div>
          ) : appealWindow?.open ? (
            <form className="nw-mod-form" onSubmit={(e) => { void handleAppealSubmit(e); }}>
              <h2 className="nw-mod-section-title">{copy.appealFormTitle}</h2>
              <div className="nw-mod-field">
                <label htmlFor={appealNoteId} className="nw-mod-label">
                  {copy.appealNoteLabel}
                </label>
                <textarea
                  id={appealNoteId}
                  className="nw-mod-textarea"
                  rows={4}
                  maxLength={MODERATION_MAX_NOTE_LENGTH}
                  value={appealNote}
                  placeholder={copy.appealNotePlaceholder}
                  onChange={(e) => setAppealNote(e.target.value)}
                />
                <span className="nw-mod-counter">
                  {copy.noteCounterLabel(remaining)}
                </span>
              </div>
              {appealError ? (
                <p className="nw-mod-error" role="alert">
                  {appealError}
                </p>
              ) : null}
              <div className="nw-mod-actions">
                <button
                  type="submit"
                  className="nw-mod-btn nw-mod-btn--primary"
                  disabled={appealing}
                >
                  {appealing ? copy.submittingLabel : copy.appealSubmitLabel}
                </button>
              </div>
            </form>
          ) : null}
        </article>
      ) : null}
    </section>
  );
}
