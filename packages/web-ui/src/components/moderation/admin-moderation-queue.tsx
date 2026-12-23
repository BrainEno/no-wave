import { useCallback, useEffect, useState } from "react";
import {
  MODERATION_CASE_STATUSES,
  MODERATION_DECISION_ACTIONS,
  MODERATION_REASON_CATEGORIES,
  type ModerationAppealOutcome,
  type ModerationCaseStatus,
  type ModerationDecisionAction,
  type ModerationReasonCategory,
} from "@no-wave/web-http";
import {
  getModerationCopy,
  type ModerationLocale,
} from "../../lib/moderation-copy.ts";
import {
  createModerationIdempotencyKey,
  isSafeExternalHttpUrl,
  parseModerationCaseDetail,
  parseModerationQueuePage,
  parsePlagiarismClaimNote,
  validateAdminAppealResolution,
  validateAdminDecisionDraft,
  type ModerationCaseDetail,
  type ModerationQueueItem,
} from "../../lib/moderation-state.ts";

export type AdminModerationQueueProps = {
  locale?: ModerationLocale;
  casesEndpoint?: string;
  appealsEndpoint?: string;
};

export function AdminModerationQueue({
  locale = "zh-CN",
  casesEndpoint = "/api/authoring/admin/moderation/cases",
  appealsEndpoint = "/api/authoring/admin/moderation/appeals",
}: AdminModerationQueueProps) {
  const copy = getModerationCopy(locale);

  const [statusFilter, setStatusFilter] = useState<ModerationCaseStatus | "all">("open");
  const [cases, setCases] = useState<ModerationQueueItem[]>([]);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [queueError, setQueueError] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ModerationCaseDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [action, setAction] = useState<ModerationDecisionAction>("no_action");
  const [reasonCategory, setReasonCategory] =
    useState<ModerationReasonCategory>("no_action");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  const loadQueue = useCallback(async () => {
    setLoadingQueue(true);
    setQueueError("");
    try {
      const qs = new URLSearchParams({ limit: "50", offset: "0" });
      if (statusFilter !== "all") qs.set("status", statusFilter);
      const response = await fetch(`${casesEndpoint}?${qs.toString()}`, {
        credentials: "same-origin",
      });
      if (!response.ok) {
        setQueueError(copy.disabledNotice);
        setCases([]);
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      const parsed = parseModerationQueuePage(payload);
      if (!parsed) {
        setQueueError(copy.disabledNotice);
        return;
      }
      setCases(parsed);
    } catch {
      setQueueError(copy.disabledNotice);
    } finally {
      setLoadingQueue(false);
    }
  }, [casesEndpoint, copy.disabledNotice, statusFilter]);

  const loadDetail = useCallback(
    async (caseId: string) => {
      setSelectedId(caseId);
      setLoadingDetail(true);
      setActionError("");
      setActionNotice("");
      try {
        const response = await fetch(
          `${casesEndpoint}/${encodeURIComponent(caseId)}`,
          { credentials: "same-origin" },
        );
        if (!response.ok) {
          setActionError(copy.disabledNotice);
          setDetail(null);
          return;
        }
        const payload: unknown = await response.json().catch(() => null);
        const parsed = parseModerationCaseDetail(payload);
        setDetail(parsed);
      } catch {
        setActionError(copy.disabledNotice);
        setDetail(null);
      } finally {
        setLoadingDetail(false);
      }
    },
    [casesEndpoint, copy.disabledNotice],
  );

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  async function handleRecordDecision(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    setActionError("");
    setActionNotice("");
    const checked = validateAdminDecisionDraft({
      caseDetail: detail,
      action,
      reasonCategory,
    });
    if (!checked.ok) {
      setActionError(checked.message);
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch(
        `${casesEndpoint}/${encodeURIComponent(detail.id)}/decisions`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "idempotency-key": createModerationIdempotencyKey("decision"),
          },
          body: JSON.stringify({
            action: checked.value.action,
            reasonCategory: checked.value.reasonCategory,
            expectedVersion: checked.value.expectedVersion,
          }),
        },
      );
      if (!response.ok) {
        setActionError(copy.disabledNotice);
        return;
      }
      setActionNotice(copy.decisionActions[checked.value.action]);
      await loadQueue();
      await loadDetail(detail.id);
    } catch {
      setActionError(copy.disabledNotice);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResolveAppeal(
    appealId: string,
    outcome: ModerationAppealOutcome,
  ) {
    if (!detail) return;
    const appeal = detail.appeals.find((a) => a.id === appealId);
    if (!appeal) return;
    const checked = validateAdminAppealResolution({ appeal, outcome });
    if (!checked.ok) {
      setActionError(checked.message);
      return;
    }
    setSubmitting(true);
    setActionError("");
    setActionNotice("");
    try {
      const response = await fetch(
        `${appealsEndpoint}/${encodeURIComponent(appealId)}/resolutions`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "idempotency-key": createModerationIdempotencyKey("resolution"),
          },
          body: JSON.stringify({ outcome }),
        },
      );
      if (!response.ok) {
        setActionError(copy.adminConflictReminder);
        return;
      }
      setActionNotice(copy.appealOutcomes[outcome]);
      await loadQueue();
      await loadDetail(detail.id);
    } catch {
      setActionError(copy.disabledNotice);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="nw-mod-page" aria-labelledby="admin-mod-heading">
      <header className="nw-mod-page__header">
        <p className="nw-kicker">ADR 0026</p>
        <h1 id="admin-mod-heading" className="nw-mod-page__title">
          {copy.adminQueueTitle}
        </h1>
        <p className="nw-mod-page__subtitle">{copy.adminQueueSubtitle}</p>
      </header>

      <aside className="nw-mod-banner" role="note">
        {copy.adminConflictReminder}
      </aside>

      <div className="nw-mod-filters" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={statusFilter === "all"}
          className={
            statusFilter === "all"
              ? "nw-mod-tab nw-mod-tab--active"
              : "nw-mod-tab"
          }
          onClick={() => setStatusFilter("all")}
        >
          {copy.adminFilterAll}
        </button>
        {MODERATION_CASE_STATUSES.map((st) => (
          <button
            key={st}
            type="button"
            role="tab"
            aria-selected={statusFilter === st}
            className={
              statusFilter === st
                ? "nw-mod-tab nw-mod-tab--active"
                : "nw-mod-tab"
            }
            onClick={() => setStatusFilter(st)}
          >
            {copy.caseStatuses[st]}
          </button>
        ))}
      </div>

      {queueError ? (
        <p className="nw-mod-error" role="alert">
          {queueError}
        </p>
      ) : null}

      <div className="nw-mod-split">
        <div className="nw-mod-list" aria-busy={loadingQueue}>
          {cases.length === 0 && !loadingQueue ? (
            <p className="nw-mod-muted">{copy.adminEmptyQueue}</p>
          ) : (
            cases.map((item) => (
              <button
                key={item.id}
                type="button"
                className={
                  selectedId === item.id
                    ? "nw-mod-queue-item nw-mod-queue-item--active"
                    : "nw-mod-queue-item"
                }
                onClick={() => void loadDetail(item.id)}
              >
                <span className="nw-mod-queue-item__top">
                  <span className="nw-mod-code">{item.id}</span>
                  <span className="nw-mod-pill">
                    {copy.caseStatuses[item.status]}
                  </span>
                </span>
                <span className="nw-mod-queue-item__meta">
                  {copy.targetTypes[item.targetType]} · {item.targetId} · v
                  {item.version}
                </span>
              </button>
            ))
          )}
        </div>

        <div className="nw-mod-detail" aria-busy={loadingDetail}>
          {detail ? (
            <article className="nw-mod-card">
              <header className="nw-mod-detail__header">
                <h2 className="nw-mod-section-title">
                  {copy.targetTypes[detail.targetType]} · {detail.targetId}
                </h2>
                <span className="nw-mod-pill">
                  {copy.caseStatuses[detail.status]} (v{detail.version})
                </span>
              </header>

              <ul className="nw-mod-reports-list">
                {detail.reports.map((rep) => {
                  const claim = parsePlagiarismClaimNote(rep.note);
                  return (
                    <li key={rep.id} className="nw-mod-report-row">
                      <div className="nw-mod-queue-item__top">
                        <strong>{copy.reasonLabels[rep.reason]}</strong>
                        <span className="nw-mod-code">{rep.reason}</span>
                      </div>
                      {claim ? (
                        <div className="nw-mod-plagiarism-card" data-testid="plagiarism-evidence-card">
                          <strong>{copy.plagiarismEvidenceTitle}</strong>
                          <dl className="nw-mod-meta">
                            <div className="nw-mod-meta__row">
                              <dt>{copy.plagiarismClaimantRoleLabel}</dt>
                              <dd>{copy.plagiarismClaimantRoles[claim.claimantRole]}</dd>
                            </div>
                            {claim.originalWorkTitle ? (
                              <div className="nw-mod-meta__row">
                                <dt>{copy.plagiarismOriginalTitleLabel}</dt>
                                <dd>{claim.originalWorkTitle}</dd>
                              </div>
                            ) : null}
                            {claim.originalSource ? (
                              <div className="nw-mod-meta__row">
                                <dt>{copy.plagiarismOriginalSourceLabel}</dt>
                                <dd>
                                  {claim.originalSourceIsUrl && isSafeExternalHttpUrl(claim.originalSource) ? (
                                    <a
                                      href={claim.originalSource}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="nw-mod-link"
                                    >
                                      {copy.plagiarismSourceLinkLabel}: {claim.originalSource}
                                    </a>
                                  ) : (
                                    claim.originalSource
                                  )}
                                </dd>
                              </div>
                            ) : null}
                          </dl>
                          {claim.detail ? <p>{claim.detail}</p> : null}
                        </div>
                      ) : rep.note ? (
                        <p>{rep.note}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>

              {detail.status === "open" ? (
                <form className="nw-mod-form" onSubmit={(e) => { void handleRecordDecision(e); }}>
                  <div className="nw-mod-field">
                    <select
                      className="nw-mod-input"
                      value={action}
                      onChange={(e) =>
                        setAction(e.target.value as ModerationDecisionAction)
                      }
                    >
                      {MODERATION_DECISION_ACTIONS.map((act) => (
                        <option key={act} value={act}>
                          {copy.decisionActions[act]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="nw-mod-field">
                    <select
                      className="nw-mod-input"
                      value={reasonCategory}
                      onChange={(e) =>
                        setReasonCategory(
                          e.target.value as ModerationReasonCategory,
                        )
                      }
                    >
                      {MODERATION_REASON_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {copy.reasonCategories[cat]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="nw-mod-actions">
                    <button
                      type="submit"
                      className="nw-mod-btn nw-mod-btn--primary"
                      disabled={submitting}
                    >
                      {copy.adminDecisionSubmitLabel}
                    </button>
                  </div>
                </form>
              ) : null}

              {detail.appeals.some((a) => a.status === "pending") ? (
                <div className="nw-mod-appeals">
                  <h3 className="nw-mod-section-title">
                    {copy.adminAppealResolveTitle}
                  </h3>
                  {detail.appeals
                    .filter((a) => a.status === "pending")
                    .map((appeal) => (
                      <div key={appeal.id} className="nw-mod-appeal-row">
                        <span className="nw-mod-code">{appeal.id}</span>
                        <div className="nw-mod-actions">
                          <button
                            type="button"
                            className="nw-mod-btn"
                            disabled={submitting}
                            onClick={() =>
                              void handleResolveAppeal(appeal.id, "upheld")
                            }
                          >
                            {copy.appealOutcomes.upheld}
                          </button>
                          <button
                            type="button"
                            className="nw-mod-btn nw-mod-btn--primary"
                            disabled={submitting}
                            onClick={() =>
                              void handleResolveAppeal(appeal.id, "reversed")
                            }
                          >
                            {copy.appealOutcomes.reversed}
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              ) : null}

              {actionError ? (
                <p className="nw-mod-error" role="alert">
                  {actionError}
                </p>
              ) : null}
              {actionNotice ? (
                <p className="nw-mod-success" role="status">
                  {actionNotice}
                </p>
              ) : null}
            </article>
          ) : null}
        </div>
      </div>
    </section>
  );
}
