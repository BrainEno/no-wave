/**
 * Explicit local recovery preview & uncertain-submit safeguard banner (#418).
 *
 * Surfaces diff metadata, body excerpt, export-before-restore controls, and
 * non-replay warnings without auto-mutating server state.
 */

import type { Locale } from "../../lib/content.ts";
import { getWritingRecoveryBannerCopy } from "../../lib/writing-recovery-copy.ts";
import type { RecoveryDiffSummary } from "../../lib/writing-recovery-export.ts";

export type WritingRecoveryBannerProps = {
  locale?: Locale;
  mode: "recovery-preview" | "uncertain-submit";
  savedAtLabel?: string;
  diff?: RecoveryDiffSummary | null;
  onRestore?: () => void;
  onExportJson?: () => void;
  onExportMarkdown?: () => void;
  onDiscard?: () => void;
  onAcknowledgeUncertain?: () => void;
};

export function WritingRecoveryBanner({
  locale = "zh-CN",
  mode,
  savedAtLabel,
  diff,
  onRestore,
  onExportJson,
  onExportMarkdown,
  onDiscard,
  onAcknowledgeUncertain,
}: WritingRecoveryBannerProps) {
  const copy = getWritingRecoveryBannerCopy(locale);

  if (mode === "uncertain-submit") {
    return (
      <section
        className="nw-recovery-banner nw-recovery-banner--uncertain"
        role="alert"
        aria-label={copy.regionLabel}
      >
        <div className="nw-recovery-banner__head">
          <h2 className="nw-recovery-banner__title">{copy.uncertainHeading}</h2>
          <p className="nw-recovery-banner__sub">{copy.uncertainBody}</p>
        </div>
        <div className="nw-recovery-banner__actions">
          {onExportJson ? (
            <button
              type="button"
              className="nw-recovery-banner__btn nw-recovery-banner__btn--secondary"
              onClick={onExportJson}
            >
              {copy.exportJsonButton}
            </button>
          ) : null}
          {onAcknowledgeUncertain ? (
            <button
              type="button"
              className="nw-recovery-banner__btn nw-recovery-banner__btn--primary"
              onClick={onAcknowledgeUncertain}
            >
              {copy.acknowledgeUncertainButton}
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  const changedFields: string[] = [];
  if (diff?.titleChanged) changedFields.push(copy.fieldTitle);
  if (diff?.summaryChanged) changedFields.push(copy.fieldSummary);
  if (diff?.bodyChanged) changedFields.push(copy.fieldBody);
  if (diff?.tagsChanged) changedFields.push(copy.fieldTags);

  const deltaText =
    diff === null || diff === undefined
      ? "0"
      : diff.wordCountDelta > 0
        ? `+${diff.wordCountDelta}`
        : String(diff.wordCountDelta);

  return (
    <section
      className="nw-recovery-banner"
      role="region"
      aria-label={copy.regionLabel}
    >
      <div className="nw-recovery-banner__head">
        <h2 className="nw-recovery-banner__title">{copy.detectedHeading}</h2>
        <p className="nw-recovery-banner__sub">{copy.detectedSubcopy}</p>
      </div>

      {diff ? (
        <dl className="nw-recovery-banner__meta">
          {savedAtLabel ? (
            <div className="nw-recovery-banner__meta-item">
              <dt>{copy.savedAtLabel}</dt>
              <dd>{savedAtLabel}</dd>
            </div>
          ) : null}
          <div className="nw-recovery-banner__meta-item">
            <dt>{copy.wordCountLabel}</dt>
            <dd>{diff.recoveredWordCount}</dd>
          </div>
          <div className="nw-recovery-banner__meta-item">
            <dt>{copy.deltaLabel}</dt>
            <dd>{deltaText}</dd>
          </div>
          {changedFields.length > 0 ? (
            <div className="nw-recovery-banner__meta-item">
              <dt>{copy.changedFieldsLabel}</dt>
              <dd>{changedFields.join(" / ")}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {diff ? (
        <div className="nw-recovery-banner__excerpt">
          <div className="nw-recovery-banner__excerpt-label">{copy.excerptHeading}</div>
          <p className="nw-recovery-banner__excerpt-body">
            {diff.excerpt || copy.emptyExcerpt}
          </p>
        </div>
      ) : null}

      <div className="nw-recovery-banner__actions">
        {onRestore ? (
          <button
            type="button"
            className="nw-recovery-banner__btn nw-recovery-banner__btn--primary"
            onClick={onRestore}
          >
            {copy.restoreButton}
          </button>
        ) : null}
        {onExportJson ? (
          <button
            type="button"
            className="nw-recovery-banner__btn nw-recovery-banner__btn--secondary"
            onClick={onExportJson}
          >
            {copy.exportJsonButton}
          </button>
        ) : null}
        {onExportMarkdown ? (
          <button
            type="button"
            className="nw-recovery-banner__btn nw-recovery-banner__btn--secondary"
            onClick={onExportMarkdown}
          >
            {copy.exportMarkdownButton}
          </button>
        ) : null}
        {onDiscard ? (
          <button
            type="button"
            className="nw-recovery-banner__btn nw-recovery-banner__btn--ghost"
            onClick={onDiscard}
          >
            {copy.discardButton}
          </button>
        ) : null}
      </div>

      <p className="nw-recovery-banner__note">{copy.boundaryNote}</p>
    </section>
  );
}
