import { getGovernanceCopy } from "../../lib/governance/governance-copy.ts";
import type {
  GovernanceLocale,
  PublicTransparencyReport,
} from "../../lib/governance/governance-types.ts";

export interface TransparencyReportViewProps {
  readonly report: PublicTransparencyReport | null;
  readonly locale?: GovernanceLocale;
  readonly unavailableMessage?: string;
}

function formatHours(hours: number | null, suffix: string): string {
  if (hours === null || !Number.isFinite(hours)) return "—";
  return `${hours.toFixed(1)}${suffix}`;
}

function renderBreakdown(
  title: string,
  entries: Readonly<Record<string, number>>,
  emptyLabel: string,
) {
  const rows = Object.entries(entries).sort((a, b) => b[1] - a[1]);
  return (
    <article className="nw-gov-card">
      <h3 className="nw-gov-card__title">{title}</h3>
      {rows.length === 0 ? (
        <p className="nw-gov-card__body">{emptyLabel}</p>
      ) : (
        <dl className="nw-gov-kv-list">
          {rows.map(([key, count]) => (
            <div key={key} className="nw-gov-kv-row">
              <dt>{key}</dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
      )}
    </article>
  );
}

export function TransparencyReportView({
  report,
  locale = "zh-CN",
  unavailableMessage,
}: TransparencyReportViewProps) {
  const copy = getGovernanceCopy(locale);

  if (!report) {
    return (
      <section className="nw-gov-page" aria-labelledby="gov-transparency-heading">
        <header className="nw-gov-header">
          <p className="nw-kicker">{copy.transparencyKicker}</p>
          <h1 id="gov-transparency-heading" className="nw-gov-title">
            {copy.transparencyTitle}
          </h1>
          <p className="nw-gov-subtitle">{copy.transparencySubtitle}</p>
        </header>
        <div className="nw-gov-notice nw-gov-notice--warn" role="status">
          {unavailableMessage || copy.transparencyUnavailable}
        </div>
      </section>
    );
  }

  const { liveMetrics, policy, snapshots } = report;

  return (
    <section className="nw-gov-page" aria-labelledby="gov-transparency-heading">
      <header className="nw-gov-header">
        <p className="nw-kicker">{copy.transparencyKicker}</p>
        <div className="nw-gov-header__row">
          <h1 id="gov-transparency-heading" className="nw-gov-title">
            {copy.transparencyTitle}
          </h1>
          <span className="nw-gov-badge">{copy.policyVersionBadge(policy.version)}</span>
        </div>
        <p className="nw-gov-subtitle">{copy.transparencySubtitle}</p>
      </header>

      <aside className="nw-gov-notice" role="note">
        {copy.transparencyZeroPiiNotice}
      </aside>

      {!report.moderationEnabled ? (
        <div className="nw-gov-notice nw-gov-notice--warn" role="status">
          {copy.transparencyModerationDisabled}
        </div>
      ) : null}

      <section className="nw-gov-section" aria-labelledby="gov-live-metrics-heading">
        <div className="nw-gov-section__header">
          <h2 id="gov-live-metrics-heading" className="nw-gov-section__title">
            {copy.liveMetricsTitle}
          </h2>
          <span className="nw-gov-code">{report.generatedAt.slice(0, 19).replace("T", " ")} UTC</span>
        </div>

        <div className="nw-gov-kpi-grid" data-testid="transparency-kpi-grid">
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricTotalReports}</span>
            <strong className="nw-gov-kpi__value">{liveMetrics.totalReports}</strong>
          </div>
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricTotalCases}</span>
            <strong className="nw-gov-kpi__value">{liveMetrics.totalCases}</strong>
          </div>
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricOpenCases}</span>
            <strong className="nw-gov-kpi__value">{liveMetrics.openCases}</strong>
          </div>
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricHoldRate}</span>
            <strong className="nw-gov-kpi__value">{liveMetrics.holdRatePercent.toFixed(1)}%</strong>
          </div>
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricActiveHolds}</span>
            <strong className="nw-gov-kpi__value">{liveMetrics.activeHolds}</strong>
          </div>
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricAppealReversalRate}</span>
            <strong className="nw-gov-kpi__value">
              {liveMetrics.appealReversalRatePercent.toFixed(1)}%
            </strong>
          </div>
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricMedianDecisionHours}</span>
            <strong className="nw-gov-kpi__value">
              {formatHours(liveMetrics.medianDecisionHours, copy.hoursSuffix)}
            </strong>
          </div>
          <div className="nw-gov-kpi">
            <span className="nw-gov-kpi__label">{copy.metricReassessments}</span>
            <strong className="nw-gov-kpi__value">{liveMetrics.holdReassessmentsTotal}</strong>
          </div>
        </div>

        <div className="nw-gov-card-grid">
          {renderBreakdown(copy.breakdownByReason, liveMetrics.reportsByReason, copy.noDataLabel)}
          {renderBreakdown(
            copy.breakdownByTarget,
            liveMetrics.reportsByTargetType,
            copy.noDataLabel,
          )}
          {renderBreakdown(
            copy.breakdownByCategory,
            liveMetrics.decisionsByCategory,
            copy.noDataLabel,
          )}
        </div>
      </section>

      <section className="nw-gov-section" aria-labelledby="gov-policy-heading">
        <div className="nw-gov-section__header">
          <h2 id="gov-policy-heading" className="nw-gov-section__title">
            {copy.policySectionTitle}
          </h2>
          <span className="nw-gov-badge">{copy.policyVersionBadge(policy.version)}</span>
        </div>

        <p className="nw-gov-card__body">{policy.rubricSummary}</p>

        <div className="nw-gov-card-grid">
          <article className="nw-gov-card">
            <h3 className="nw-gov-card__title">{copy.slaParametersTitle}</h3>
            <dl className="nw-gov-kv-list">
              <div className="nw-gov-kv-row">
                <dt>{copy.paramHoldInterval}</dt>
                <dd>{policy.holdReassessmentIntervalDays}d</dd>
              </div>
              <div className="nw-gov-kv-row">
                <dt>{copy.paramSlaWarning}</dt>
                <dd>{policy.caseSlaWarningDays}d</dd>
              </div>
              <div className="nw-gov-kv-row">
                <dt>{copy.paramSlaCritical}</dt>
                <dd>{policy.caseEscalationDays}d</dd>
              </div>
              <div className="nw-gov-kv-row">
                <dt>{copy.paramAppealWindow}</dt>
                <dd>{policy.appealWindowDays}d</dd>
              </div>
              <div className="nw-gov-kv-row">
                <dt>{copy.paramEvidenceRetention}</dt>
                <dd>{policy.evidenceRetentionDays}d</dd>
              </div>
              <div className="nw-gov-kv-row">
                <dt>{copy.paramAuditRetention}</dt>
                <dd>{policy.auditRetentionDays}d</dd>
              </div>
            </dl>
          </article>

          <article className="nw-gov-card">
            <h3 className="nw-gov-card__title">{copy.brightLinesTitle}</h3>
            <ul className="nw-gov-list">
              {policy.brightLines.map((rule) => (
                <li key={rule.code}>
                  <strong>{locale === "en" ? rule.titleEn : rule.titleZh}</strong>
                  <p className="nw-gov-card__body">
                    {locale === "en" ? rule.guidanceEn : rule.guidanceZh}
                  </p>
                </li>
              ))}
            </ul>
          </article>
        </div>
      </section>

      <section className="nw-gov-section" aria-labelledby="gov-snapshots-heading">
        <div className="nw-gov-section__header">
          <h2 id="gov-snapshots-heading" className="nw-gov-section__title">
            {copy.snapshotsTitle}
          </h2>
        </div>

        {snapshots.length === 0 ? (
          <p className="nw-gov-card__body">{copy.snapshotsEmpty}</p>
        ) : (
          <div className="nw-gov-table-wrap">
            <table className="nw-gov-table">
              <thead>
                <tr>
                  <th>{copy.tablePeriodCol}</th>
                  <th>{copy.tableWindowCol}</th>
                  <th>{copy.metricTotalReports}</th>
                  <th>{copy.metricTotalCases}</th>
                  <th>{copy.metricHoldRate}</th>
                  <th>{copy.metricAppealReversalRate}</th>
                  <th>{copy.metricReassessments}</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.map((snap) => (
                  <tr key={snap.id}>
                    <td>
                      <strong>{snap.periodLabel}</strong>
                    </td>
                    <td className="nw-gov-code">
                      {snap.periodStart.slice(0, 10)} → {snap.periodEnd.slice(0, 10)}
                    </td>
                    <td>{snap.metrics.totalReports}</td>
                    <td>{snap.metrics.totalCases}</td>
                    <td>{snap.metrics.holdRatePercent.toFixed(1)}%</td>
                    <td>{snap.metrics.appealReversalRatePercent.toFixed(1)}%</td>
                    <td>{snap.metrics.holdReassessmentsTotal}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
