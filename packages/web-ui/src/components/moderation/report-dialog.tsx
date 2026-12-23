import { useEffect, useId, useRef, useState } from "react";
import {
  type ModerationReasonCode,
  type ModerationTargetType,
} from "@no-wave/web-http";
import {
  getModerationCopy,
  isUrgentSafetyReason,
  type ModerationLocale,
  type PlagiarismClaimantRole,
} from "../../lib/moderation-copy.ts";
import {
  createModerationIdempotencyKey,
  maxSupplementalReportNoteLength,
  parseModerationReportReceipt,
  remainingReportNoteCharacters,
  validateReportDraft,
  type ModerationReportReceipt,
} from "../../lib/moderation-state.ts";

export type ReportDialogProps = {
  open: boolean;
  targetType: ModerationTargetType;
  targetId: string;
  targetTitle?: string;
  locale?: ModerationLocale;
  onClose: () => void;
  onSubmitted?: (receipt: ModerationReportReceipt) => void;
  endpoint?: string;
};

const CLAIMANT_ROLES: readonly PlagiarismClaimantRole[] = [
  "author",
  "authorized_agent",
  "reader_tip",
];

export function ReportDialog({
  open,
  targetType,
  targetId,
  targetTitle,
  locale = "zh-CN",
  onClose,
  onSubmitted,
  endpoint = "/api/authoring/moderation/reports",
}: ReportDialogProps) {
  const copy = getModerationCopy(locale);
  const titleId = useId();
  const noteId = useId();
  const claimantRoleId = useId();
  const originalTitleId = useId();
  const originalSourceId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const [reason, setReason] = useState<ModerationReasonCode | null>(null);
  const [note, setNote] = useState("");
  const [claimantRole, setClaimantRole] = useState<PlagiarismClaimantRole>("author");
  const [originalWorkTitle, setOriginalWorkTitle] = useState("");
  const [originalSource, setOriginalSource] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<ModerationReportReceipt | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createModerationIdempotencyKey("report"),
  );

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  const urgent = isUrgentSafetyReason(reason);
  const isPlagiarismReason = reason === "copyright_or_privacy";
  const plagiarismClaim = isPlagiarismReason
    ? {
        claimantRole,
        originalWorkTitle,
        originalSource,
      }
    : undefined;
  const maxNoteLength = maxSupplementalReportNoteLength({
    reason,
    ...(plagiarismClaim ? { plagiarismClaim } : {}),
  });
  const remaining = remainingReportNoteCharacters({
    reason,
    note,
    ...(plagiarismClaim ? { plagiarismClaim } : {}),
  });

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const checked = validateReportDraft({
      targetType,
      targetId,
      reason,
      note,
      ...(isPlagiarismReason
        ? {
            plagiarismClaim: {
              claimantRole,
              originalWorkTitle,
              originalSource,
            },
          }
        : {}),
    });
    if (!checked.ok) {
      setError(checked.message);
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify(checked.value),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.status === 401) {
        setError(copy.unauthenticatedNotice);
        return;
      }
      if (response.status === 404 || response.status === 503) {
        setError(copy.disabledNotice);
        return;
      }
      if (!response.ok) {
        const message =
          typeof payload === "object" &&
          payload !== null &&
          "error" in payload &&
          typeof (payload as { error?: { message?: unknown } }).error?.message === "string"
            ? (payload as { error: { message: string } }).error.message
            : copy.disabledNotice;
        setError(message);
        return;
      }
      const parsed = parseModerationReportReceipt(payload);
      if (!parsed) {
        setError(copy.disabledNotice);
        return;
      }
      setReceipt(parsed);
      setIdempotencyKey(createModerationIdempotencyKey("report"));
      onSubmitted?.(parsed);
    } catch {
      setError(copy.disabledNotice);
    } finally {
      setSubmitting(false);
    }
  }

  function handleResetAndClose() {
    setReason(null);
    setNote("");
    setClaimantRole("author");
    setOriginalWorkTitle("");
    setOriginalSource("");
    setError("");
    setReceipt(null);
    setIdempotencyKey(createModerationIdempotencyKey("report"));
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="nw-mod-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        handleResetAndClose();
      }}
    >
      <div className="nw-mod-dialog__inner">
        <header className="nw-mod-dialog__header">
          <p className="nw-kicker">{copy.targetTypes[targetType]}</p>
          <h2 id={titleId} className="nw-mod-dialog__title">
            {receipt ? copy.receiptTitle : copy.dialogTitle}
          </h2>
          {targetTitle ? (
            <p className="nw-mod-dialog__target">{targetTitle}</p>
          ) : null}
          <p className="nw-mod-dialog__subtitle">
            {receipt ? copy.receiptBody : copy.dialogSubtitle}
          </p>
        </header>

        {!receipt ? (
          <aside className="nw-mod-banner nw-mod-banner--literary" role="note">
            {copy.literaryExpressionNotice}
          </aside>
        ) : null}

        <aside
          className={
            urgent ? "nw-mod-banner nw-mod-banner--urgent" : "nw-mod-banner"
          }
          role="note"
        >
          {urgent ? copy.urgentSafetyBanner : copy.nonEmergencyBanner}
        </aside>

        {receipt ? (
          <div className="nw-mod-receipt" data-testid="moderation-receipt">
            <dl className="nw-mod-meta">
              <div className="nw-mod-meta__row">
                <dt>{copy.receiptReportIdLabel}</dt>
                <dd className="nw-mod-code">{receipt.id}</dd>
              </div>
              <div className="nw-mod-meta__row">
                <dt>{copy.receiptCaseIdLabel}</dt>
                <dd className="nw-mod-code">{receipt.caseId}</dd>
              </div>
            </dl>
            <div className="nw-mod-actions">
              <button
                type="button"
                className="nw-mod-btn nw-mod-btn--primary"
                onClick={handleResetAndClose}
              >
                {copy.receiptDoneLabel}
              </button>
            </div>
          </div>
        ) : (
          <form className="nw-mod-form" onSubmit={(e) => { void handleSubmit(e); }}>
            <fieldset className="nw-mod-fieldset">
              <legend className="nw-mod-legend">{copy.reasonLegend}</legend>
              <div className="nw-mod-reasons">
                {copy.reasons.map((item) => (
                  <label key={item.code} className="nw-mod-reason">
                    <input
                      type="radio"
                      name="moderation-reason"
                      value={item.code}
                      checked={reason === item.code}
                      onChange={() => {
                        setReason(item.code);
                        setError("");
                      }}
                    />
                    <span className="nw-mod-reason__body">
                      <span className="nw-mod-reason__label">{item.label}</span>
                      <span className="nw-mod-reason__desc">
                        {item.description}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {isPlagiarismReason ? (
              <fieldset
                className="nw-mod-plagiarism-section"
                data-testid="plagiarism-claim-fields"
              >
                <legend className="nw-mod-legend">{copy.plagiarismSectionTitle}</legend>
                <p className="nw-mod-muted">{copy.plagiarismSectionHint}</p>

                <div className="nw-mod-field">
                  <label htmlFor={claimantRoleId} className="nw-mod-label">
                    {copy.plagiarismClaimantRoleLabel}
                  </label>
                  <select
                    id={claimantRoleId}
                    className="nw-mod-input"
                    value={claimantRole}
                    onChange={(e) =>
                      setClaimantRole(e.target.value as PlagiarismClaimantRole)
                    }
                  >
                    {CLAIMANT_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {copy.plagiarismClaimantRoles[role]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="nw-mod-field">
                  <label htmlFor={originalTitleId} className="nw-mod-label">
                    {copy.plagiarismOriginalTitleLabel}
                  </label>
                  <input
                    id={originalTitleId}
                    type="text"
                    className="nw-mod-input"
                    maxLength={160}
                    value={originalWorkTitle}
                    placeholder={copy.plagiarismOriginalTitlePlaceholder}
                    onChange={(e) => setOriginalWorkTitle(e.target.value)}
                  />
                </div>

                <div className="nw-mod-field">
                  <label htmlFor={originalSourceId} className="nw-mod-label">
                    {copy.plagiarismOriginalSourceLabel}
                  </label>
                  <input
                    id={originalSourceId}
                    type="text"
                    className="nw-mod-input"
                    maxLength={300}
                    value={originalSource}
                    placeholder={copy.plagiarismOriginalSourcePlaceholder}
                    onChange={(e) => setOriginalSource(e.target.value)}
                  />
                </div>
              </fieldset>
            ) : null}

            <div className="nw-mod-field">
              <label htmlFor={noteId} className="nw-mod-label">
                {isPlagiarismReason ? copy.plagiarismNoteLabel : copy.noteLabel}
              </label>
              <textarea
                id={noteId}
                className="nw-mod-textarea"
                rows={4}
                maxLength={maxNoteLength}
                value={note}
                placeholder={
                  isPlagiarismReason
                    ? copy.plagiarismNotePlaceholder
                    : copy.notePlaceholder
                }
                onChange={(e) => setNote(e.target.value)}
              />
              <span className="nw-mod-counter" data-testid="moderation-note-counter">
                {copy.noteCounterLabel(remaining)}
              </span>
            </div>

            {error ? (
              <p className="nw-mod-error" role="alert">
                {error}
              </p>
            ) : null}

            <div className="nw-mod-actions">
              <button
                type="button"
                className="nw-mod-btn"
                onClick={handleResetAndClose}
                disabled={submitting}
              >
                {copy.cancelLabel}
              </button>
              <button
                type="submit"
                className="nw-mod-btn nw-mod-btn--primary"
                disabled={submitting || !reason}
              >
                {submitting ? copy.submittingLabel : copy.submitLabel}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
