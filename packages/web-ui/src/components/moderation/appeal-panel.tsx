import { useId, useState, type FormEvent } from "react";
import {
  buildAppealIdempotencyKey,
  getAppealPanelCopy,
  sanitizeAppealStatement,
} from "../../lib/moderation-appeal-copy.ts";
import {
  evaluateAppealEligibility,
  type ModerationCapabilitySnapshot,
  type ModerationLocale,
} from "../../lib/moderation-capability.ts";

export type AppealSubmissionPayload = Readonly<{
  caseId: string;
  statement: string;
  idempotencyKey: string;
}>;

export type AppealPanelProps = Readonly<{
  capability: ModerationCapabilitySnapshot;
  caseId: string;
  subjectUserId: string;
  decisionAction: "no_action" | "visibility_hold";
  decidedAtIso: string;
  alreadyAppealed: boolean;
  locale?: ModerationLocale;
  onSubmitAppeal: (payload: AppealSubmissionPayload) => Promise<void>;
}>;

export function AppealPanel({
  capability,
  caseId,
  subjectUserId,
  decisionAction,
  decidedAtIso,
  alreadyAppealed,
  locale = "zh-CN",
  onSubmitAppeal,
}: AppealPanelProps) {
  const eligibility = evaluateAppealEligibility({
    capability,
    subjectUserId,
    decisionAction,
    decidedAtIso,
    alreadyAppealed,
  });

  const [statement, setStatement] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const headingId = useId();
  const fieldId = useId();

  // Strict default-off & eligibility guard: render nothing unless eligible.
  if (!eligibility.canAppeal) {
    return null;
  }

  const copy = getAppealPanelCopy(locale);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const cleaned = sanitizeAppealStatement(statement);
    if (cleaned.length < 10) {
      setErrorMessage(copy.validationMinChars);
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const idempotencyKey = buildAppealIdempotencyKey(
        caseId,
        `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      );
      await onSubmitAppeal({
        caseId,
        statement: cleaned,
        idempotencyKey,
      });
      setSubmitted(true);
      setStatement("");
    } catch (error) {
      const msg =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : copy.errorFallback;
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className="nw-appeal-panel"
      aria-labelledby={headingId}
    >
      <header className="nw-appeal-panel__head">
        <h3 id={headingId} className="nw-appeal-panel__title">
          {copy.heading}
        </h3>
        <span className="nw-appeal-panel__window">
          {copy.windowRemainingPrefix}
          {eligibility.remainingHours}
          {copy.windowRemainingSuffix}
        </span>
      </header>

      <p className="nw-appeal-panel__notice">{copy.holdNotice}</p>

      {submitted ? (
        <p className="nw-appeal-panel__submitted" role="status">
          {copy.submittedBanner}
        </p>
      ) : (
        <form
          className="nw-appeal-panel__form"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <label className="nw-appeal-panel__field" htmlFor={fieldId}>
            <span className="nw-appeal-panel__label">{copy.statementLabel}</span>
            <textarea
              id={fieldId}
              className="nw-appeal-panel__textarea"
              rows={4}
              maxLength={1000}
              value={statement}
              placeholder={copy.statementPlaceholder}
              onChange={(event) => setStatement(event.target.value)}
              disabled={submitting}
            />
          </label>

          {errorMessage ? (
            <p className="nw-appeal-panel__error" role="alert">
              {errorMessage}
            </p>
          ) : null}

          <div className="nw-appeal-panel__actions">
            <button
              type="submit"
              className="nw-appeal-panel__submit"
              disabled={submitting}
            >
              {submitting ? copy.submittingLabel : copy.submitLabel}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
