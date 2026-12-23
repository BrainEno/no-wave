import type { RecoveryDiffReport } from "../../lib/writing-recovery-diff.ts";
import {
  getRecoveryDiffCopy,
  type RecoveryDiffViewLocale,
} from "../../lib/writing-recovery-diff-copy.ts";

export type RecoveryDiffViewProps = Readonly<{
  report: RecoveryDiffReport;
  locale?: RecoveryDiffViewLocale;
}>;

export function WritingRecoveryDiffView({
  report,
  locale = "zh-CN",
}: RecoveryDiffViewProps) {
  const labels = getRecoveryDiffCopy(locale);
  const changedFields = report.fieldDeltas.filter((d) => d.changed);
  const changedHunks = report.paragraphHunks.filter(
    (h) => h.kind !== "unchanged",
  );

  return (
    <section className="nw-rec-diff" aria-label={labels.heading}>
      <header className="nw-rec-diff__head">
        <h3 className="nw-rec-diff__title">{labels.heading}</h3>
        <span
          className={`nw-rec-diff__relation nw-rec-diff__relation--${report.relation}`}
        >
          {labels.relations[report.relation]}
        </span>
      </header>

      {!report.hasAnyDifference ? (
        <p className="nw-rec-diff__empty" role="status">
          {labels.noDiffNotice}
        </p>
      ) : (
        <>
          {changedFields.length > 0 ? (
            <div className="nw-rec-diff__block">
              <h4 className="nw-rec-diff__subhead">
                {labels.fieldSectionTitle}
              </h4>
              <dl className="nw-rec-diff__fields">
                {changedFields.map((delta) => (
                  <div key={delta.field} className="nw-rec-diff__field-row">
                    <dt>{labels.fields[delta.field]}</dt>
                    <dd>
                      <div className="nw-rec-diff__val nw-rec-diff__val--server">
                        <span>{labels.serverLabel}:</span>{" "}
                        {delta.serverValue || "—"}
                      </div>
                      <div className="nw-rec-diff__val nw-rec-diff__val--local">
                        <span>{labels.localLabel}:</span>{" "}
                        {delta.localValue || "—"}
                      </div>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}

          {changedHunks.length > 0 ? (
            <div className="nw-rec-diff__block">
              <h4 className="nw-rec-diff__subhead">
                {labels.paragraphSectionTitle}
              </h4>
              <ol className="nw-rec-diff__hunks">
                {changedHunks.map((hunk) => (
                  <li
                    key={`${hunk.index}-${hunk.kind}`}
                    className={`nw-rec-diff__hunk nw-rec-diff__hunk--${hunk.kind}`}
                  >
                    <span className="nw-rec-diff__kind">
                      {labels.hunkKinds[hunk.kind]}
                    </span>
                    {hunk.serverText ? (
                      <p className="nw-rec-diff__text nw-rec-diff__text--server">
                        {hunk.serverText}
                      </p>
                    ) : null}
                    {hunk.localText ? (
                      <p className="nw-rec-diff__text nw-rec-diff__text--local">
                        {hunk.localText}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {report.truncatedHunks ? (
            <p className="nw-rec-diff__truncated" role="note">
              {labels.truncatedNotice}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
