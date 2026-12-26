import { useCallback, useEffect, useState } from "react";
import { getGovernanceCopy } from "../../lib/governance/governance-copy.ts";
import {
  createGovernanceIdempotencyKey,
  type GlobalModerationAuditRecord,
  type GovernanceEscalationRecord,
  type GovernanceHoldReassessmentOutcome,
  type GovernanceHoldRecord,
  type GovernanceLocale,
  type GovernanceOverviewSnapshot,
} from "../../lib/governance/governance-types.ts";

export interface AdminGovernanceConsoleProps {
  readonly locale?: GovernanceLocale;
  readonly endpoint?: string;
}

type ConsoleTab = "escalations" | "holds" | "audit" | "policy" | "snapshots";

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof (payload as { error?: { message?: unknown } }).error?.message === "string"
  ) {
    return (payload as { error: { message: string } }).error.message;
  }
  return fallback;
}

export function AdminGovernanceConsole({
  locale = "zh-CN",
  endpoint = "/api/authoring/admin/governance",
}: AdminGovernanceConsoleProps) {
  const copy = getGovernanceCopy(locale);

  const [tab, setTab] = useState<ConsoleTab>("escalations");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [banner, setBanner] = useState("");
  const [overview, setOverview] = useState<GovernanceOverviewSnapshot | null>(null);

  // Escalation actions
  const [sweeping, setSweeping] = useState(false);
  const [escalationNotes, setEscalationNotes] = useState<Record<string, string>>({});
  const [busyEscalationId, setBusyEscalationId] = useState<string | null>(null);

  // Hold reassessment state
  const [selectedHoldId, setSelectedHoldId] = useState<string | null>(null);
  const [reassessOutcome, setReassessOutcome] =
    useState<GovernanceHoldReassessmentOutcome>("renewed");
  const [reassessRationale, setReassessRationale] = useState("");
  const [reassessNextDays, setReassessNextDays] = useState("90");
  const [submittingReassess, setSubmittingReassess] = useState(false);

  // Audit filter state
  const [auditActorFilter, setAuditActorFilter] = useState("");
  const [auditActionFilter, setAuditActionFilter] = useState("");
  const [auditCaseFilter, setAuditCaseFilter] = useState("");
  const [auditRows, setAuditRows] = useState<readonly GlobalModerationAuditRecord[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Policy publish form
  const [rubricSummary, setRubricSummary] = useState("");
  const [holdIntervalDays, setHoldIntervalDays] = useState("90");
  const [slaWarningDays, setSlaWarningDays] = useState("14");
  const [slaEscalationDays, setSlaEscalationDays] = useState("180");
  const [appealWindowDays, setAppealWindowDays] = useState("30");
  const [evidenceRetentionDays, setEvidenceRetentionDays] = useState("90");
  const [auditRetentionDays, setAuditRetentionDays] = useState("365");
  const [publishingPolicy, setPublishingPolicy] = useState(false);

  // Snapshot publish form
  const [snapshotPeriodLabel, setSnapshotPeriodLabel] = useState("");
  const [snapshotStart, setSnapshotStart] = useState("");
  const [snapshotEnd, setSnapshotEnd] = useState("");
  const [publishingSnapshot, setPublishingSnapshot] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${endpoint}?view=overview`, {
        credentials: "same-origin",
      });
      if (response.status === 401) {
        setError(copy.adminUnauthenticatedNotice);
        setOverview(null);
        return;
      }
      if (response.status === 403) {
        setError(copy.adminForbiddenNotice);
        setOverview(null);
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok || typeof payload !== "object" || payload === null || !("data" in payload)) {
        setError(extractErrorMessage(payload, copy.adminLoadError));
        return;
      }
      const data = (payload as { data: GovernanceOverviewSnapshot }).data;
      setOverview(data);
      setAuditRows(data.recentAudit);
      setRubricSummary(data.policy.rubricSummary);
      setHoldIntervalDays(String(data.policy.holdReassessmentIntervalDays));
      setSlaWarningDays(String(data.policy.caseSlaWarningDays));
      setSlaEscalationDays(String(data.policy.caseEscalationDays));
      setAppealWindowDays(String(data.policy.appealWindowDays));
      setEvidenceRetentionDays(String(data.policy.evidenceRetentionDays));
      setAuditRetentionDays(String(data.policy.auditRetentionDays));
    } catch {
      setError(copy.adminLoadError);
    } finally {
      setLoading(false);
    }
  }, [copy.adminForbiddenNotice, copy.adminLoadError, copy.adminUnauthenticatedNotice, endpoint]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function handleRunSweep() {
    setSweeping(true);
    setError("");
    setBanner("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ intent: "sweep_escalations" }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(extractErrorMessage(payload, copy.adminLoadError));
        return;
      }
      const result = (payload as { data?: { createdCount?: number; totalOpen?: number } }).data;
      setBanner(copy.sweepResultNotice(result?.createdCount ?? 0, result?.totalOpen ?? 0));
      await loadOverview();
    } catch {
      setError(copy.adminLoadError);
    } finally {
      setSweeping(false);
    }
  }

  async function handleUpdateEscalation(
    escalation: GovernanceEscalationRecord,
    status: "acknowledged" | "resolved",
  ) {
    setBusyEscalationId(escalation.id);
    setError("");
    setBanner("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          intent: "update_escalation_status",
          escalationId: escalation.id,
          status,
          note: escalationNotes[escalation.id]?.trim() || undefined,
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(extractErrorMessage(payload, copy.adminLoadError));
        return;
      }
      await loadOverview();
    } catch {
      setError(copy.adminLoadError);
    } finally {
      setBusyEscalationId(null);
    }
  }

  async function handleReassessHold(event: React.FormEvent<HTMLFormElement>, hold: GovernanceHoldRecord) {
    event.preventDefault();
    setSubmittingReassess(true);
    setError("");
    setBanner("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "idempotency-key": createGovernanceIdempotencyKey("reassess"),
        },
        body: JSON.stringify({
          intent: "reassess_hold",
          holdId: hold.holdId,
          outcome: reassessOutcome,
          rationale: reassessRationale.trim(),
          nextReviewDays:
            reassessOutcome === "renewed" ? Number.parseInt(reassessNextDays, 10) : undefined,
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(extractErrorMessage(payload, copy.adminLoadError));
        return;
      }
      setBanner(
        reassessOutcome === "released"
          ? copy.reassessSuccessReleased
          : copy.reassessSuccessRenewed,
      );
      setSelectedHoldId(null);
      setReassessRationale("");
      await loadOverview();
    } catch {
      setError(copy.adminLoadError);
    } finally {
      setSubmittingReassess(false);
    }
  }

  async function handleSearchAudit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoadingAudit(true);
    setError("");
    try {
      const params = new URLSearchParams({ view: "audit" });
      if (auditActorFilter.trim()) params.set("actorId", auditActorFilter.trim());
      if (auditActionFilter.trim()) params.set("action", auditActionFilter.trim());
      if (auditCaseFilter.trim()) params.set("caseId", auditCaseFilter.trim());
      const response = await fetch(`${endpoint}?${params.toString()}`, {
        credentials: "same-origin",
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok || typeof payload !== "object" || payload === null || !("data" in payload)) {
        setError(extractErrorMessage(payload, copy.adminLoadError));
        return;
      }
      const rows = (payload as { data: GlobalModerationAuditRecord[] }).data;
      setAuditRows(Array.isArray(rows) ? rows : []);
    } catch {
      setError(copy.adminLoadError);
    } finally {
      setLoadingAudit(false);
    }
  }

  async function handlePublishPolicy(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!overview) return;
    setPublishingPolicy(true);
    setError("");
    setBanner("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          intent: "publish_policy",
          holdReassessmentIntervalDays: Number.parseInt(holdIntervalDays, 10),
          caseSlaWarningDays: Number.parseInt(slaWarningDays, 10),
          caseEscalationDays: Number.parseInt(slaEscalationDays, 10),
          appealWindowDays: Number.parseInt(appealWindowDays, 10),
          evidenceRetentionDays: Number.parseInt(evidenceRetentionDays, 10),
          auditRetentionDays: Number.parseInt(auditRetentionDays, 10),
          rubricSummary: rubricSummary.trim(),
          brightLines: overview.policy.brightLines,
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(extractErrorMessage(payload, copy.adminLoadError));
        return;
      }
      const version = (payload as { data?: { version?: number } }).data?.version ?? overview.policy.version + 1;
      setBanner(copy.policyPublishedNotice(version));
      await loadOverview();
    } catch {
      setError(copy.adminLoadError);
    } finally {
      setPublishingPolicy(false);
    }
  }

  async function handlePublishSnapshot(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPublishingSnapshot(true);
    setError("");
    setBanner("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          intent: "publish_snapshot",
          periodLabel: snapshotPeriodLabel.trim(),
          periodStart: snapshotStart.trim(),
          periodEnd: snapshotEnd.trim(),
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(extractErrorMessage(payload, copy.adminLoadError));
        return;
      }
      setBanner(copy.snapshotPublishedNotice);
      setSnapshotPeriodLabel("");
      setSnapshotStart("");
      setSnapshotEnd("");
      await loadOverview();
    } catch {
      setError(copy.adminLoadError);
    } finally {
      setPublishingSnapshot(false);
    }
  }

  return (
    <section className="nw-gov-page" aria-labelledby="admin-gov-heading">
      <header className="nw-gov-header">
        <p className="nw-kicker">{copy.adminKicker}</p>
        <div className="nw-gov-header__row">
          <h1 id="admin-gov-heading" className="nw-gov-title">
            {copy.adminTitle}
          </h1>
          <nav className="nw-gov-nav-links" aria-label="Governance navigation">
            <a className="nw-gov-btn" href="/admin/moderation">
              {copy.adminLinkModerationQueue}
            </a>
            <a className="nw-gov-btn" href="/transparency">
              {copy.adminLinkTransparency}
            </a>
            <button
              type="button"
              className="nw-gov-btn"
              onClick={() => {
                void loadOverview();
              }}
              disabled={loading}
            >
              {copy.refreshLabel}
            </button>
          </nav>
        </div>
        <p className="nw-gov-subtitle">{copy.adminSubtitle}</p>
      </header>

      {error ? (
        <div className="nw-gov-notice nw-gov-notice--error" role="alert">
          {error}
        </div>
      ) : null}

      {banner ? (
        <div className="nw-gov-notice nw-gov-notice--ok" role="status">
          {banner}
        </div>
      ) : null}

      {overview ? (
        <>
          <div className="nw-gov-kpi-grid">
            <div className="nw-gov-kpi">
              <span className="nw-gov-kpi__label">{copy.metricOpenCases}</span>
              <strong className="nw-gov-kpi__value">{overview.liveMetrics.openCases}</strong>
            </div>
            <div className="nw-gov-kpi">
              <span className="nw-gov-kpi__label">{copy.metricActiveHolds}</span>
              <strong className="nw-gov-kpi__value">{overview.liveMetrics.activeHolds}</strong>
            </div>
            <div className="nw-gov-kpi">
              <span className="nw-gov-kpi__label">{copy.holdOverdueBadge}</span>
              <strong className="nw-gov-kpi__value">{overview.activeHoldsDueForReassessment}</strong>
            </div>
            <div className="nw-gov-kpi">
              <span className="nw-gov-kpi__label">{copy.tabEscalations}</span>
              <strong className="nw-gov-kpi__value">{overview.openEscalations.length}</strong>
            </div>
            <div className="nw-gov-kpi">
              <span className="nw-gov-kpi__label">{copy.policyVersionBadge(overview.policy.version)}</span>
              <strong className="nw-gov-kpi__value">v{overview.policy.version}</strong>
            </div>
          </div>

          <div className="nw-gov-tabs" role="tablist">
            {(
              [
                ["escalations", copy.tabEscalations],
                ["holds", copy.tabHolds],
                ["audit", copy.tabAudit],
                ["policy", copy.tabPolicy],
                ["snapshots", copy.tabSnapshots],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={tab === key ? "nw-gov-tab nw-gov-tab--active" : "nw-gov-tab"}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "escalations" ? (
            <section className="nw-gov-section">
              <div className="nw-gov-section__header">
                <h2 className="nw-gov-section__title">{copy.slaBucketsTitle}</h2>
                <button
                  type="button"
                  className="nw-gov-btn nw-gov-btn--primary"
                  onClick={() => {
                    void handleRunSweep();
                  }}
                  disabled={sweeping}
                >
                  {sweeping ? copy.sweepingLabel : copy.sweepButton}
                </button>
              </div>

              <div className="nw-gov-kpi-grid">
                <div className="nw-gov-kpi">
                  <span className="nw-gov-kpi__label">{copy.slaUnder7d}</span>
                  <strong className="nw-gov-kpi__value">{overview.slaAgingBuckets.under7Days}</strong>
                </div>
                <div className="nw-gov-kpi">
                  <span className="nw-gov-kpi__label">{copy.sla7To14d}</span>
                  <strong className="nw-gov-kpi__value">{overview.slaAgingBuckets.days7To14}</strong>
                </div>
                <div className="nw-gov-kpi">
                  <span className="nw-gov-kpi__label">{copy.sla14To180d}</span>
                  <strong className="nw-gov-kpi__value">{overview.slaAgingBuckets.days14To180}</strong>
                </div>
                <div className="nw-gov-kpi">
                  <span className="nw-gov-kpi__label">{copy.slaOver180d}</span>
                  <strong className="nw-gov-kpi__value">{overview.slaAgingBuckets.over180Days}</strong>
                </div>
              </div>

              {overview.openEscalations.length === 0 ? (
                <p className="nw-gov-card__body">{copy.escalationsEmpty}</p>
              ) : (
                <ul className="nw-gov-list">
                  {overview.openEscalations.map((esc) => (
                    <li key={esc.id} className="nw-gov-row">
                      <div className="nw-gov-row__main">
                        <div className="nw-gov-row__meta">
                          <span
                            className={
                              esc.severity === "critical"
                                ? "nw-gov-badge nw-gov-badge--critical"
                                : "nw-gov-badge nw-gov-badge--warning"
                            }
                          >
                            {copy.escalationKinds[esc.kind]}
                          </span>
                          <span className="nw-gov-badge">{copy.escalationStatuses[esc.status]}</span>
                          <span className="nw-gov-code">{esc.id}</span>
                        </div>
                        <p className="nw-gov-card__body">{esc.summary}</p>
                        <input
                          type="text"
                          className="nw-gov-input"
                          value={escalationNotes[esc.id] ?? ""}
                          placeholder={copy.resolutionNotePlaceholder}
                          onChange={(e) =>
                            setEscalationNotes((prev) => ({
                              ...prev,
                              [esc.id]: e.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="nw-gov-actions">
                        {esc.status === "open" ? (
                          <button
                            type="button"
                            className="nw-gov-btn"
                            disabled={busyEscalationId === esc.id}
                            onClick={() => {
                              void handleUpdateEscalation(esc, "acknowledged");
                            }}
                          >
                            {copy.acknowledgeAction}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="nw-gov-btn nw-gov-btn--primary"
                          disabled={busyEscalationId === esc.id}
                          onClick={() => {
                            void handleUpdateEscalation(esc, "resolved");
                          }}
                        >
                          {copy.resolveAction}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {tab === "holds" ? (
            <section className="nw-gov-section">
              {overview.recentHolds.length === 0 ? (
                <p className="nw-gov-card__body">{copy.holdsEmpty}</p>
              ) : (
                <ul className="nw-gov-list">
                  {overview.recentHolds.map((hold) => (
                    <li key={hold.holdId} className="nw-gov-card">
                      <div className="nw-gov-row__meta">
                        <span
                          className={
                            !hold.active
                              ? "nw-gov-badge nw-gov-badge--ok"
                              : hold.overdueForReassessment
                                ? "nw-gov-badge nw-gov-badge--critical"
                                : "nw-gov-badge nw-gov-badge--warning"
                          }
                        >
                          {!hold.active
                            ? copy.holdReleasedBadge
                            : hold.overdueForReassessment
                              ? copy.holdOverdueBadge
                              : copy.holdActiveBadge}
                        </span>
                        <span className="nw-gov-code">{hold.holdId}</span>
                        <span>
                          {hold.targetType}:{hold.targetId}
                        </span>
                        <span>
                          #{hold.reassessmentCount} · Next {hold.nextReviewAt.slice(0, 10)}
                        </span>
                      </div>
                      {hold.lastRationale ? (
                        <p className="nw-gov-card__body">{hold.lastRationale}</p>
                      ) : null}
                      {hold.active ? (
                        selectedHoldId === hold.holdId ? (
                          <form
                            className="nw-gov-form"
                            onSubmit={(e) => {
                              void handleReassessHold(e, hold);
                            }}
                          >
                            <div className="nw-gov-form__grid">
                              <div className="nw-gov-field">
                                <label className="nw-gov-label" htmlFor={`outcome-${hold.holdId}`}>
                                  {copy.tabHolds}
                                </label>
                                <select
                                  id={`outcome-${hold.holdId}`}
                                  className="nw-gov-select"
                                  value={reassessOutcome}
                                  onChange={(e) =>
                                    setReassessOutcome(
                                      e.target.value === "released" ? "released" : "renewed",
                                    )
                                  }
                                >
                                  <option value="renewed">{copy.reassessRenewLabel}</option>
                                  <option value="released">{copy.reassessReleaseLabel}</option>
                                </select>
                              </div>
                              {reassessOutcome === "renewed" ? (
                                <div className="nw-gov-field">
                                  <label className="nw-gov-label" htmlFor={`days-${hold.holdId}`}>
                                    {copy.reassessNextDaysLabel}
                                  </label>
                                  <input
                                    id={`days-${hold.holdId}`}
                                    type="number"
                                    min={7}
                                    max={180}
                                    className="nw-gov-input"
                                    value={reassessNextDays}
                                    onChange={(e) => setReassessNextDays(e.target.value)}
                                  />
                                </div>
                              ) : null}
                            </div>
                            <div className="nw-gov-field">
                              <textarea
                                className="nw-gov-textarea"
                                rows={3}
                                value={reassessRationale}
                                placeholder={copy.reassessRationalePlaceholder}
                                onChange={(e) => setReassessRationale(e.target.value)}
                              />
                            </div>
                            <div className="nw-gov-actions">
                              <button
                                type="submit"
                                className="nw-gov-btn nw-gov-btn--primary"
                                disabled={submittingReassess || reassessRationale.trim().length < 8}
                              >
                                {copy.reassessSubmitLabel}
                              </button>
                              <button
                                type="button"
                                className="nw-gov-btn"
                                onClick={() => setSelectedHoldId(null)}
                              >
                                {copy.cancelLabel}
                              </button>
                            </div>
                          </form>
                        ) : (
                          <div className="nw-gov-actions">
                            <button
                              type="button"
                              className="nw-gov-btn nw-gov-btn--primary"
                              onClick={() => {
                                setSelectedHoldId(hold.holdId);
                                setReassessOutcome("renewed");
                                setReassessRationale("");
                                setReassessNextDays(
                                  String(overview.policy.holdReassessmentIntervalDays),
                                );
                              }}
                            >
                              {copy.reassessSubmitLabel}
                            </button>
                          </div>
                        )
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {tab === "audit" ? (
            <section className="nw-gov-section">
              <form
                className="nw-gov-form"
                onSubmit={(e) => {
                  void handleSearchAudit(e);
                }}
              >
                <div className="nw-gov-form__grid">
                  <input
                    type="text"
                    className="nw-gov-input"
                    value={auditActorFilter}
                    placeholder={copy.auditFilterActorPlaceholder}
                    onChange={(e) => setAuditActorFilter(e.target.value)}
                  />
                  <input
                    type="text"
                    className="nw-gov-input"
                    value={auditActionFilter}
                    placeholder={copy.auditFilterActionPlaceholder}
                    onChange={(e) => setAuditActionFilter(e.target.value)}
                  />
                  <input
                    type="text"
                    className="nw-gov-input"
                    value={auditCaseFilter}
                    placeholder={copy.auditFilterCasePlaceholder}
                    onChange={(e) => setAuditCaseFilter(e.target.value)}
                  />
                </div>
                <div className="nw-gov-actions">
                  <button
                    type="submit"
                    className="nw-gov-btn nw-gov-btn--primary"
                    disabled={loadingAudit}
                  >
                    {copy.auditFilterApply}
                  </button>
                </div>
              </form>

              {auditRows.length === 0 ? (
                <p className="nw-gov-card__body">{copy.auditEmpty}</p>
              ) : (
                <div className="nw-gov-table-wrap">
                  <table className="nw-gov-table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Action</th>
                        <th>Actor</th>
                        <th>Case</th>
                        <th>Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditRows.map((row) => (
                        <tr key={row.id}>
                          <td className="nw-gov-code">{row.id}</td>
                          <td className="nw-gov-code">{row.action}</td>
                          <td className="nw-gov-code">{row.actorId}</td>
                          <td className="nw-gov-code">{row.caseId ?? "—"}</td>
                          <td className="nw-gov-code">
                            {row.createdAt.slice(0, 19).replace("T", " ")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : null}

          {tab === "policy" ? (
            <section className="nw-gov-section">
              <form
                className="nw-gov-form"
                onSubmit={(e) => {
                  void handlePublishPolicy(e);
                }}
              >
                <h2 className="nw-gov-section__title">{copy.policyFormTitle}</h2>
                <div className="nw-gov-field">
                  <label className="nw-gov-label" htmlFor="gov-policy-summary">
                    {copy.policySectionTitle}
                  </label>
                  <textarea
                    id="gov-policy-summary"
                    className="nw-gov-textarea"
                    rows={4}
                    value={rubricSummary}
                    onChange={(e) => setRubricSummary(e.target.value)}
                  />
                </div>
                <div className="nw-gov-form__grid">
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="gov-hold-days">
                      Hold Interval (d)
                    </label>
                    <input
                      id="gov-hold-days"
                      type="number"
                      min={7}
                      max={180}
                      className="nw-gov-input"
                      value={holdIntervalDays}
                      onChange={(e) => setHoldIntervalDays(e.target.value)}
                    />
                  </div>
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="gov-warn-days">
                      SLA Warning (d)
                    </label>
                    <input
                      id="gov-warn-days"
                      type="number"
                      min={1}
                      max={90}
                      className="nw-gov-input"
                      value={slaWarningDays}
                      onChange={(e) => setSlaWarningDays(e.target.value)}
                    />
                  </div>
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="gov-esc-days">
                      SLA Critical (d)
                    </label>
                    <input
                      id="gov-esc-days"
                      type="number"
                      min={14}
                      max={365}
                      className="nw-gov-input"
                      value={slaEscalationDays}
                      onChange={(e) => setSlaEscalationDays(e.target.value)}
                    />
                  </div>
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="gov-appeal-days">
                      Appeal Window (d)
                    </label>
                    <input
                      id="gov-appeal-days"
                      type="number"
                      min={7}
                      max={90}
                      className="nw-gov-input"
                      value={appealWindowDays}
                      onChange={(e) => setAppealWindowDays(e.target.value)}
                    />
                  </div>
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="gov-ev-days">
                      Evidence Retention (d)
                    </label>
                    <input
                      id="gov-ev-days"
                      type="number"
                      min={30}
                      max={365}
                      className="nw-gov-input"
                      value={evidenceRetentionDays}
                      onChange={(e) => setEvidenceRetentionDays(e.target.value)}
                    />
                  </div>
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="gov-audit-days">
                      Audit Retention (d)
                    </label>
                    <input
                      id="gov-audit-days"
                      type="number"
                      min={90}
                      max={1825}
                      className="nw-gov-input"
                      value={auditRetentionDays}
                      onChange={(e) => setAuditRetentionDays(e.target.value)}
                    />
                  </div>
                </div>
                <div className="nw-gov-actions">
                  <button
                    type="submit"
                    className="nw-gov-btn nw-gov-btn--primary"
                    disabled={publishingPolicy || rubricSummary.trim().length < 20}
                  >
                    {copy.policyPublishButton}
                  </button>
                </div>
              </form>
            </section>
          ) : null}

          {tab === "snapshots" ? (
            <section className="nw-gov-section">
              <form
                className="nw-gov-form"
                onSubmit={(e) => {
                  void handlePublishSnapshot(e);
                }}
              >
                <h2 className="nw-gov-section__title">{copy.snapshotFormTitle}</h2>
                <div className="nw-gov-form__grid">
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="snap-label">
                      {copy.snapshotPeriodLabel}
                    </label>
                    <input
                      id="snap-label"
                      type="text"
                      className="nw-gov-input"
                      placeholder="2026-Q4"
                      value={snapshotPeriodLabel}
                      onChange={(e) => setSnapshotPeriodLabel(e.target.value)}
                    />
                  </div>
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="snap-start">
                      {copy.snapshotStartLabel}
                    </label>
                    <input
                      id="snap-start"
                      type="text"
                      className="nw-gov-input"
                      placeholder="2026-10-01T00:00:00Z"
                      value={snapshotStart}
                      onChange={(e) => setSnapshotStart(e.target.value)}
                    />
                  </div>
                  <div className="nw-gov-field">
                    <label className="nw-gov-label" htmlFor="snap-end">
                      {copy.snapshotEndLabel}
                    </label>
                    <input
                      id="snap-end"
                      type="text"
                      className="nw-gov-input"
                      placeholder="2026-12-31T23:59:59Z"
                      value={snapshotEnd}
                      onChange={(e) => setSnapshotEnd(e.target.value)}
                    />
                  </div>
                </div>
                <div className="nw-gov-actions">
                  <button
                    type="submit"
                    className="nw-gov-btn nw-gov-btn--primary"
                    disabled={
                      publishingSnapshot ||
                      !snapshotPeriodLabel.trim() ||
                      !snapshotStart.trim() ||
                      !snapshotEnd.trim()
                    }
                  >
                    {copy.snapshotPublishButton}
                  </button>
                </div>
              </form>

              {overview.snapshots.length === 0 ? (
                <p className="nw-gov-card__body">{copy.snapshotsEmpty}</p>
              ) : (
                <div className="nw-gov-table-wrap">
                  <table className="nw-gov-table">
                    <thead>
                      <tr>
                        <th>Period</th>
                        <th>Window</th>
                        <th>Reports</th>
                        <th>Cases</th>
                        <th>Hold Rate</th>
                        <th>Published By</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.snapshots.map((snap) => (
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
                          <td className="nw-gov-code">{snap.publishedBy ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
