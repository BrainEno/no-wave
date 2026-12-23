import { useId, useState, type FormEvent } from "react";
import {
  MODERATION_REASON_CATEGORIES,
  buildReportIdempotencyKey,
  evaluateReportEligibility,
  getModerationCopy,
  sanitizeReportDetails,
  type ModerationCapabilitySnapshot,
  type ModerationLocale,
  type ModerationReasonCategory,
  type ModerationTargetKind,
} from "../../lib/moderation-capability.ts";

export type ReportSubmissionPayload = Readonly<{
  targetKind: ModerationTargetKind;
  targetId: string;
  reasonCategory: ModerationReasonCategory;
  details: string;
  idempotencyKey: string;
}>;

export type ReportTriggerProps = Readonly<{
  capability: ModerationCapabilitySnapshot;
  targetKind: ModerationTargetKind;
  targetId: string;
  targetAuthorId: string;
  targetIsHeld?: boolean;
  locale?: ModerationLocale;
  onSubmitReport: (payload: ReportSubmissionPayload) => Promise<void>;
}>;

export function ReportTrigger({
  capability,
  targetKind,
  targetId,
  targetAuthorId,
  targetIsHeld = false,
  locale = "zh-CN",
  onSubmitReport,
}: ReportTriggerProps) {
  const eligibility = evaluateReportEligibility({
    capability,
    targetAuthorId,
    targetIsHeld,
  });

  const [open, setOpen] = useState(false);
  const [reasonCategory, setReasonCategory] =
    useState<ModerationReasonCategory>("harassment");
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const headingId = useId();
  const reasonFieldId = useId();
  const detailsFieldId = useId();

  // Strict default-off invariant: render nothing when feature is disabled or viewer ineligible.
  if (!eligibility.canReport) {
    return null;
  }

  const copy = getModerationCopy(locale);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const cleanedDetails = sanitizeReportDetails(details);
      const idempotencyKey = buildReportIdempotencyKey({
        targetKind,
        targetId,
        reasonCategory,
        nonce: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      });

      await onSubmitReport({
        targetKind,
        targetId,
        reasonCategory,
        details: cleanedDetails,
        idempotencyKey,
      });

      setSubmitted(true);
      setDetails("");
      setOpen(false);
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : copy.errorFallback;
      setErrorMessage(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="nw-report-trigger-root">
      {submitted ? (
        <span className="nw-report-submitted-badge" role="status">
          {copy.submittedBanner}
        </span>
      ) : (
        <button
          type="button"
          className="nw-report-trigger-btn"
          onClick={() => {
            setErrorMessage(null);
            setOpen(true);
          }}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          {copy.reportButtonLabel}
        </button>
      )}

      {open ? (
        <div
          className="nw-report-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
        >
          <div className="nw-report-dialog">
            <h2 id={headingId} className="nw-report-dialog-title">
              {copy.dialogTitle}
            </h2>
            <p className="nw-report-dialog-subtitle">{copy.dialogSubtitle}</p>

            <form
              className="nw-report-form"
              onSubmit={(event) => {
                void handleSubmit(event);
              }}
            >
              <label className="nw-report-field" htmlFor={reasonFieldId}>
                <span className="nw-report-label">{copy.reasonLabel}</span>
                <select
                  id={reasonFieldId}
                  className="nw-report-select"
                  value={reasonCategory}
                  onChange={(event) =>
                    setReasonCategory(
                      event.target.value as ModerationReasonCategory,
                    )
                  }
                  disabled={submitting}
                >
                  {MODERATION_REASON_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {copy.reasons[category]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="nw-report-field" htmlFor={detailsFieldId}>
                <span className="nw-report-label">{copy.detailsLabel}</span>
                <textarea
                  id={detailsFieldId}
                  className="nw-report-textarea"
                  rows={4}
                  maxLength={500}
                  value={details}
                  placeholder={copy.detailsPlaceholder}
                  onChange={(event) => setDetails(event.target.value)}
                  disabled={submitting}
                />
              </label>

              {errorMessage ? (
                <p className="nw-report-error" role="alert">
                  {errorMessage}
                </p>
              ) : null}

              <div className="nw-report-actions">
                <button
                  type="button"
                  className="nw-report-cancel-btn"
                  onClick={() => setOpen(false)}
                  disabled={submitting}
                >
                  {copy.cancelLabel}
                </button>
                <button
                  type="submit"
                  className="nw-report-submit-btn"
                  disabled={submitting}
                >
                  {submitting ? copy.submittingLabel : copy.submitLabel}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
