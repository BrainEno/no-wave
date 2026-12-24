import type {
  EditorialReadinessReport,
  PreflightSeverity,
} from "@/lib/creator/editorial-readiness.ts";
import { CREATOR_STUDIO_COPY } from "@/lib/creator/creator-studio-copy.ts";

type EditorialPreflightPanelProps = {
  reports: readonly EditorialReadinessReport[];
  selectedKey: string | null;
  onSelectKey: (key: string) => void;
};

function reportKey(
  report: Pick<EditorialReadinessReport, "articleId" | "locale">,
): string {
  return `${report.articleId}:${report.locale}`;
}

function severityLabel(severity: PreflightSeverity): string {
  if (severity === "pass") return CREATOR_STUDIO_COPY.preflight.severityPass;
  if (severity === "warn") return CREATOR_STUDIO_COPY.preflight.severityWarn;
  return CREATOR_STUDIO_COPY.preflight.severityFail;
}

function gradeLabel(grade: EditorialReadinessReport["grade"]): string {
  if (grade === "ready") return CREATOR_STUDIO_COPY.preflight.gradeReady;
  if (grade === "review") return CREATOR_STUDIO_COPY.preflight.gradeReview;
  return CREATOR_STUDIO_COPY.preflight.gradeDraft;
}

/**
 * Interactive 10-point literary pre-publish quality & readability inspector.
 */
export function EditorialPreflightPanel({
  reports,
  selectedKey,
  onSelectKey,
}: EditorialPreflightPanelProps) {
  const copy = CREATOR_STUDIO_COPY.preflight;
  const active =
    reports.find((item) => reportKey(item) === selectedKey) ??
    reports[0] ??
    null;

  if (!active) {
    return (
      <section className="nw-ci-card" data-testid="editorial-preflight-empty">
        <h2>{copy.heading}</h2>
        <p className="nw-ci-sub">{copy.noSelection}</p>
      </section>
    );
  }

  return (
    <section className="nw-ci-section" data-testid="editorial-preflight-panel">
      <div className="nw-ci-section-head">
        <div>
          <h2>{copy.heading}</h2>
          <p className="nw-ci-sub">{copy.subheading}</p>
        </div>
        <label className="nw-ci-select-wrap">
          <span className="nw-ci-select-label">{copy.selectLabel}</span>
          <select
            className="nw-ci-select"
            value={reportKey(active)}
            onChange={(event) => onSelectKey(event.target.value)}
            data-testid="preflight-work-select"
          >
            {reports.map((item) => {
              const key = reportKey(item);
              return (
                <option key={key} value={key}>
                  {item.title} ({item.locale}) — {item.score}
                </option>
              );
            })}
          </select>
        </label>
      </div>

      <div className="nw-ci-preflight-summary">
        <div
          className="nw-ci-score-box"
          data-grade={active.grade}
          data-testid="preflight-score-box"
        >
          <span className="nw-ci-score-label">{copy.scoreLabel}</span>
          <strong className="nw-ci-score-value">{active.score}</strong>
          <span className="nw-ci-grade-pill" data-grade={active.grade}>
            {gradeLabel(active.grade)} ·{" "}
            {copy.passedCount(active.passedCount, active.totalChecks)}
          </span>
        </div>

        <dl className="nw-ci-mini-metrics">
          <div>
            <dt>{copy.statsParagraphs}</dt>
            <dd>{active.metrics.paragraphCount}</dd>
          </div>
          <div>
            <dt>{copy.statsAvgSentence}</dt>
            <dd>
              {active.metrics.avgSentenceLength} {copy.charsPerSentenceUnit}
            </dd>
          </div>
          <div>
            <dt>{copy.statsReadingTime}</dt>
            <dd>
              {active.metrics.estimatedReadingMinutes} {copy.minutesUnit}
            </dd>
          </div>
          <div>
            <dt>{copy.statsCjkRatio}</dt>
            <dd>{active.metrics.cjkRatio}%</dd>
          </div>
        </dl>
      </div>

      <ul className="nw-ci-check-list" data-testid="preflight-check-list">
        {active.checks.map((check) => (
          <li
            key={check.id}
            className="nw-ci-check-item"
            data-severity={check.severity}
          >
            <div className="nw-ci-check-top">
              <span
                className="nw-ci-check-badge"
                data-severity={check.severity}
              >
                {severityLabel(check.severity)}
              </span>
              <strong className="nw-ci-check-title">{check.label}</strong>
              <span className="nw-ci-check-weight">
                {check.earned}/{check.weight}
              </span>
            </div>
            <p className="nw-ci-check-detail">{check.detail}</p>
            {check.recommendation ? (
              <p className="nw-ci-check-rec">{check.recommendation}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
