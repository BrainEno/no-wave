import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isAuthoringLocale } from "@no-wave/web-http";
import { Link } from "@/lib/framework/link.tsx";
import type { ArticleContentBlock, WorkType } from "@/lib/content.ts";
import { parseWorkType } from "@/lib/work-types.ts";
import { CREATOR_STUDIO_COPY } from "@/lib/creator/creator-studio-copy.ts";
import type { AuthoringWorkSnapshot } from "@/lib/creator/editorial-readiness.ts";
import {
  computeCreatorPortfolioAnalytics,
  exportPortfolioCsv,
  exportPortfolioMarkdown,
  type EditionParityState,
} from "@/lib/creator/publication-analytics.ts";
import {
  buildLiterarySeriesDossiers,
  exportSeriesDossierMarkdown,
  type LiterarySeriesDossier,
} from "@/lib/creator/series-dossier.ts";
import {
  authorFeedPath,
  buildAbsoluteFeedUrl,
} from "@/lib/syndication/author-feed.ts";
import {
  buildAuthorOpmlEntry,
  buildAuthorOpmlFilename,
  buildOpmlDocument,
  buildSiteOpmlEntry,
} from "@/lib/syndication/opml-builder.ts";
import { EditorialPreflightPanel } from "./editorial-preflight-panel.tsx";

type InsightsTab = "overview" | "preflight" | "series" | "syndication";
type LoadStatus = "loading" | "ready" | "error";

type SessionAuthorInfo = {
  username: string;
  displayName: string;
  bio: string;
};

function parseArticleSnapshot(value: unknown): AuthoringWorkSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.id !== "string" ||
    typeof raw.slug !== "string" ||
    typeof raw.title !== "string" ||
    typeof raw.locale !== "string" ||
    !isAuthoringLocale(raw.locale) ||
    (raw.status !== "draft" && raw.status !== "published") ||
    !Array.isArray(raw.contentBlocks)
  ) {
    return null;
  }
  const workType: WorkType =
    parseWorkType(
      typeof raw.workType === "string" ? raw.workType : undefined,
    ) ?? "other";
  return {
    id: raw.id,
    slug: raw.slug,
    title: raw.title,
    description:
      typeof raw.description === "string" ? raw.description : undefined,
    summary: typeof raw.summary === "string" ? raw.summary : undefined,
    locale: raw.locale as AuthoringWorkSnapshot["locale"],
    status: raw.status,
    workType,
    contentBlocks: raw.contentBlocks as ArticleContentBlock[],
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
    publishedAt:
      typeof raw.publishedAt === "string" ? raw.publishedAt : undefined,
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((item): item is string => typeof item === "string")
      : undefined,
    categories: Array.isArray(raw.categories)
      ? raw.categories.filter(
          (item): item is string => typeof item === "string",
        )
      : undefined,
  };
}

function parseSessionAuthor(payload: unknown): SessionAuthorInfo | null {
  if (typeof payload !== "object" || payload === null) return null;
  const data =
    "data" in payload ? (payload as { data?: unknown }).data : payload;
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  const user = (
    typeof record.user === "object" && record.user !== null
      ? record.user
      : record
  ) as Record<string, unknown>;
  const username =
    typeof user.username === "string" ? user.username.trim() : "";
  if (!username) return null;
  return {
    username,
    displayName:
      typeof user.displayName === "string" && user.displayName.trim()
        ? user.displayName.trim()
        : username,
    bio: typeof user.bio === "string" ? user.bio.trim() : "",
  };
}

function heightTier(pct: number): string {
  if (pct <= 0) return "0";
  return String(Math.min(10, Math.max(1, Math.round(pct / 10))));
}

function parityCellLabel(state: EditionParityState): string {
  if (state === "published") return CREATOR_STUDIO_COPY.parity.present;
  if (state === "draft") return CREATOR_STUDIO_COPY.parity.draftOnly;
  return CREATOR_STUDIO_COPY.parity.missing;
}

function currentOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "https://nowave.example";
}

function downloadTextFile(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Creator Insights & Editorial Preflight Studio (`/write/insights`).
 *
 * Fetches the signed-in author's full multi-locale portfolio from
 * `/api/authoring/articles?allLocales=1` and computes KPIs, monthly velocity,
 * tri-locale parity, 10-point pre-publish readiness checks, serialized anthology
 * dossiers, and syndication / portfolio exports entirely client-side.
 */
export function CreatorInsightsWorkbench() {
  const copy = CREATOR_STUDIO_COPY;
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [editions, setEditions] = useState<AuthoringWorkSnapshot[]>([]);
  const [authorInfo, setAuthorInfo] = useState<SessionAuthorInfo | null>(null);
  const [activeTab, setActiveTab] = useState<InsightsTab>("overview");
  const [gapsOnly, setGapsOnly] = useState(false);
  const [selectedPreflightKey, setSelectedPreflightKey] = useState<
    string | null
  >(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadPortfolio = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setStatus("loading");
    setNotice(null);
    try {
      const [articlesRes, sessionRes] = await Promise.all([
        fetch("/api/authoring/articles?allLocales=1", {
          credentials: "same-origin",
        }),
        fetch("/api/authoring/session", { credentials: "same-origin" }),
      ]);
      if (seq !== requestSeqRef.current) return;
      if (!articlesRes.ok) {
        setEditions([]);
        setAuthorInfo(null);
        setSelectedPreflightKey(null);
        setStatus("error");
        return;
      }
      const articlesPayload = (await articlesRes.json()) as { data?: unknown };
      if (seq !== requestSeqRef.current) return;
      const rawList = Array.isArray(articlesPayload?.data)
        ? articlesPayload.data
        : [];
      const parsed = rawList
        .map(parseArticleSnapshot)
        .filter((item): item is AuthoringWorkSnapshot => item !== null);
      setEditions(parsed);

      if (sessionRes.ok) {
        const sessionPayload = (await sessionRes.json()) as unknown;
        if (seq !== requestSeqRef.current) return;
        setAuthorInfo(parseSessionAuthor(sessionPayload));
      } else {
        setAuthorInfo(null);
      }
      setStatus("ready");
    } catch {
      if (seq !== requestSeqRef.current) return;
      setEditions([]);
      setAuthorInfo(null);
      setSelectedPreflightKey(null);
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void loadPortfolio();
  }, [loadPortfolio]);

  const analytics = useMemo(
    () => computeCreatorPortfolioAnalytics(editions),
    [editions],
  );
  const seriesDossiers = useMemo(
    () => buildLiterarySeriesDossiers(editions),
    [editions],
  );

  const visibleParityRows = useMemo(
    () =>
      gapsOnly
        ? analytics.parityRows.filter((row) => row.missingCount > 0)
        : analytics.parityRows,
    [analytics.parityRows, gapsOnly],
  );

  async function handleCopy(text: string) {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setNotice(copy.syndication.copiedNotice);
      } else {
        setNotice(copy.syndication.copyFailedNotice);
      }
    } catch {
      setNotice(copy.syndication.copyFailedNotice);
    }
  }

  function handleExportOpml() {
    if (!authorInfo) return;
    const origin = currentOrigin();
    const xml = buildOpmlDocument({
      title: `${authorInfo.displayName} — No Wave`,
      ownerName: authorInfo.displayName,
      groupByCategory: true,
      entries: [
        buildAuthorOpmlEntry(authorInfo, "zh-CN", origin, "atom"),
        buildAuthorOpmlEntry(authorInfo, "en", origin, "atom"),
        buildSiteOpmlEntry("zh-CN", origin, "atom"),
      ],
    });
    downloadTextFile(
      buildAuthorOpmlFilename(authorInfo.username),
      xml,
      "text/x-opml; charset=utf-8",
    );
    setNotice(copy.syndication.exportedReportNotice("OPML"));
  }

  function handleExportMarkdown() {
    const md = exportPortfolioMarkdown(analytics, {
      authorName: authorInfo?.displayName,
    });
    downloadTextFile(
      "nowave-creator-insights.md",
      md,
      "text/markdown; charset=utf-8",
    );
    setNotice(copy.syndication.exportedReportNotice("Markdown"));
  }

  function handleExportCsv() {
    const csv = exportPortfolioCsv(analytics);
    downloadTextFile(
      "nowave-portfolio-catalogue.csv",
      csv,
      "text/csv; charset=utf-8",
    );
    setNotice(copy.syndication.exportedReportNotice("CSV"));
  }

  function handleExportJson() {
    const json = JSON.stringify(analytics, null, 2);
    downloadTextFile(
      "nowave-creator-analytics.json",
      json,
      "application/json; charset=utf-8",
    );
    setNotice(copy.syndication.exportedReportNotice("JSON"));
  }

  function handleExportSeriesDossier(dossier: LiterarySeriesDossier) {
    const md = exportSeriesDossierMarkdown(dossier);
    const safeSlug = dossier.seriesTitle
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
      .replace(/^-|-$/g, "");
    downloadTextFile(
      `series-${safeSlug || "dossier"}.md`,
      md,
      "text/markdown; charset=utf-8",
    );
    setNotice(copy.series.exportedNotice);
  }

  const origin = currentOrigin();
  const atomZhUrl = authorInfo
    ? buildAbsoluteFeedUrl(
        authorFeedPath(authorInfo.username, "zh-CN", "atom"),
        origin,
      )
    : "";
  const rssZhUrl = authorInfo
    ? buildAbsoluteFeedUrl(
        authorFeedPath(authorInfo.username, "zh-CN", "rss"),
        origin,
      )
    : "";
  const atomEnUrl = authorInfo
    ? buildAbsoluteFeedUrl(
        authorFeedPath(authorInfo.username, "en", "atom"),
        origin,
      )
    : "";

  return (
    <div className="nw-ci-shell" data-testid="creator-insights-workbench">
      <header className="nw-ci-header">
        <div>
          <p className="nw-ci-eyebrow">{copy.eyebrow}</p>
          <h1 className="nw-ci-title">{copy.heading}</h1>
          <p className="nw-ci-lead">{copy.lead}</p>
        </div>
        <div className="nw-ci-header-actions">
          <Link className="nw-ci-nav-link" href="/write">
            {copy.backToDesk}
          </Link>
          <Link className="nw-ci-nav-link" href="/write/library">
            {copy.openCatalogue}
          </Link>
          <button
            type="button"
            className="nw-ci-action-btn"
            onClick={() => void loadPortfolio()}
          >
            {copy.refreshData}
          </button>
        </div>
      </header>

      {notice ? (
        <p
          className="nw-ci-notice"
          role="status"
          aria-live="polite"
          data-testid="creator-insights-notice"
        >
          {notice}
        </p>
      ) : null}

      {status === "loading" ? (
        <p className="nw-ci-status" role="status">
          {copy.loading}
        </p>
      ) : status === "error" ? (
        <div className="nw-ci-card" role="alert">
          <p>{copy.loadError}</p>
          <button
            type="button"
            className="nw-ci-action-btn"
            onClick={() => void loadPortfolio()}
          >
            {copy.refreshData}
          </button>
        </div>
      ) : editions.length === 0 ? (
        <div className="nw-ci-card" data-testid="creator-insights-empty">
          <h2>{copy.emptyTitle}</h2>
          <p className="nw-ci-sub">{copy.emptyBody}</p>
          <Link className="nw-ci-nav-link" href="/write">
            {copy.emptyAction}
          </Link>
        </div>
      ) : (
        <>
          <section
            className="nw-ci-kpi-grid"
            aria-label={copy.tabs.overview}
            data-testid="creator-kpi-grid"
          >
            <article className="nw-ci-kpi">
              <span className="nw-ci-kpi-label">{copy.kpis.totalWorks}</span>
              <strong className="nw-ci-kpi-value">
                {analytics.kpis.uniqueWorks}
              </strong>
              <span className="nw-ci-kpi-meta">
                {copy.kpis.publishedCount} {analytics.kpis.publishedWorks} ·{" "}
                {copy.kpis.draftCount} {analytics.kpis.draftWorks}
              </span>
            </article>
            <article className="nw-ci-kpi">
              <span className="nw-ci-kpi-label">{copy.kpis.totalEditions}</span>
              <strong className="nw-ci-kpi-value">
                {analytics.kpis.totalEditions}
              </strong>
              <span className="nw-ci-kpi-meta">
                {copy.parity.complete} {analytics.kpis.triLocaleCompleteWorks}
              </span>
            </article>
            <article className="nw-ci-kpi">
              <span className="nw-ci-kpi-label">{copy.kpis.totalChars}</span>
              <strong className="nw-ci-kpi-value">
                {analytics.kpis.totalChars.toLocaleString("en-US")}
              </strong>
              <span className="nw-ci-kpi-meta">
                {copy.kpis.readingHours} {analytics.kpis.totalReadingHours}{" "}
                {copy.kpis.hoursUnit}
              </span>
            </article>
            <article className="nw-ci-kpi">
              <span className="nw-ci-kpi-label">{copy.kpis.avgReadiness}</span>
              <strong className="nw-ci-kpi-value">
                {analytics.kpis.averageReadinessScore}
              </strong>
              <span className="nw-ci-kpi-meta">
                {copy.kpis.activeStreak} {analytics.kpis.activeMonthStreak}{" "}
                {copy.kpis.streakUnit}
              </span>
            </article>
          </section>

          <nav className="nw-ci-tabs" aria-label={copy.heading} role="tablist">
            {(["overview", "preflight", "series", "syndication"] as const).map(
              (tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab}
                  className="nw-ci-tab"
                  data-active={activeTab === tab ? "true" : "false"}
                  data-testid={`insights-tab-${tab}`}
                  onClick={() => setActiveTab(tab)}
                >
                  {copy.tabs[tab]}
                </button>
              ),
            )}
          </nav>

          {activeTab === "overview" ? (
            <div className="nw-ci-stack" data-testid="insights-panel-overview">
              <section className="nw-ci-section">
                <h2>{copy.velocity.heading}</h2>
                <p className="nw-ci-sub">{copy.velocity.subheading}</p>
                {analytics.velocity.length === 0 ? (
                  <p className="nw-ci-sub">{copy.velocity.empty}</p>
                ) : (
                  <div className="nw-ci-velocity-chart" role="list">
                    {analytics.velocity.map((bucket) => (
                      <div
                        key={bucket.month}
                        className="nw-ci-bar-col"
                        role="listitem"
                      >
                        <span className="nw-ci-bar-count">
                          {bucket.totalCount}
                        </span>
                        <div className="nw-ci-bar-track">
                          <div
                            className="nw-ci-bar-fill"
                            data-height-tier={heightTier(
                              bucket.relativeHeightPct,
                            )}
                            title={`${bucket.month}: ${copy.velocity.publishedLabel} ${bucket.publishedCount}, ${copy.velocity.draftLabel} ${bucket.draftCount}, ${bucket.totalChars} ${copy.velocity.charsLabel}`}
                          />
                        </div>
                        <span className="nw-ci-bar-month">
                          {bucket.month.slice(5)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="nw-ci-section">
                <h2>{copy.workTypes.heading}</h2>
                <p className="nw-ci-sub">{copy.workTypes.subheading}</p>
                <div className="nw-ci-type-grid">
                  {analytics.workTypeBreakdown.map((row) => (
                    <article key={row.workType} className="nw-ci-type-card">
                      <div className="nw-ci-type-top">
                        <strong>{copy.workTypes.labels[row.workType]}</strong>
                        <span>{copy.workTypes.shareLabel(row.sharePct)}</span>
                      </div>
                      <p className="nw-ci-sub">
                        {copy.kpis.publishedCount} {row.publishedCount} ·{" "}
                        {copy.kpis.draftCount} {row.draftCount} ·{" "}
                        {row.totalChars.toLocaleString("en-US")}{" "}
                        {copy.kpis.charsUnit}
                      </p>
                    </article>
                  ))}
                </div>
              </section>

              <section className="nw-ci-section">
                <div className="nw-ci-section-head">
                  <div>
                    <h2>{copy.parity.heading}</h2>
                    <p className="nw-ci-sub">{copy.parity.subheading}</p>
                  </div>
                  <div className="nw-ci-filter-group">
                    <button
                      type="button"
                      className="nw-ci-filter-btn"
                      data-active={!gapsOnly ? "true" : "false"}
                      onClick={() => setGapsOnly(false)}
                    >
                      {copy.parity.filterAll}
                    </button>
                    <button
                      type="button"
                      className="nw-ci-filter-btn"
                      data-active={gapsOnly ? "true" : "false"}
                      onClick={() => setGapsOnly(true)}
                    >
                      {copy.parity.filterGapsOnly}
                    </button>
                  </div>
                </div>

                {visibleParityRows.length === 0 ? (
                  <p className="nw-ci-sub">{copy.parity.noGaps}</p>
                ) : (
                  <div className="nw-ci-table-wrap">
                    <table className="nw-ci-table">
                      <thead>
                        <tr>
                          <th>{copy.parity.workColumn}</th>
                          <th>{copy.parity.typeColumn}</th>
                          <th>{copy.parity.zhCnColumn}</th>
                          <th>{copy.parity.zhTwColumn}</th>
                          <th>{copy.parity.enColumn}</th>
                          <th>{copy.parity.gapColumn}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleParityRows.map((row) => (
                          <tr key={row.workId}>
                            <td>
                              <strong>{row.primaryTitle}</strong>
                            </td>
                            <td>{copy.workTypes.labels[row.workType]}</td>
                            <td>
                              <span
                                className="nw-ci-state-chip"
                                data-state={row.locales["zh-CN"]}
                              >
                                {parityCellLabel(row.locales["zh-CN"])}
                              </span>
                            </td>
                            <td>
                              <span
                                className="nw-ci-state-chip"
                                data-state={row.locales["zh-TW"]}
                              >
                                {parityCellLabel(row.locales["zh-TW"])}
                              </span>
                            </td>
                            <td>
                              <span
                                className="nw-ci-state-chip"
                                data-state={row.locales.en}
                              >
                                {parityCellLabel(row.locales.en)}
                              </span>
                            </td>
                            <td>
                              {row.missingCount === 0
                                ? copy.parity.complete
                                : copy.parity.missingCount(row.missingCount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          ) : null}

          {activeTab === "preflight" ? (
            <EditorialPreflightPanel
              reports={analytics.readinessReports}
              selectedKey={selectedPreflightKey}
              onSelectKey={setSelectedPreflightKey}
            />
          ) : null}

          {activeTab === "series" ? (
            <section
              className="nw-ci-section"
              data-testid="insights-panel-series"
            >
              <h2>{copy.series.heading}</h2>
              <p className="nw-ci-sub">{copy.series.subheading}</p>
              {seriesDossiers.length === 0 ? (
                <p className="nw-ci-sub">{copy.series.empty}</p>
              ) : (
                <div className="nw-ci-stack">
                  {seriesDossiers.map((dossier) => (
                    <article key={dossier.seriesKey} className="nw-ci-card">
                      <div className="nw-ci-section-head">
                        <div>
                          <h3>
                            {dossier.seriesTitle} ({dossier.locale})
                          </h3>
                          <p className="nw-ci-sub">
                            {copy.series.chaptersCount(dossier.chapters.length)}{" "}
                            ·{" "}
                            {copy.series.publishedRatio(
                              dossier.publishedCount,
                              dossier.chapters.length,
                            )}{" "}
                            ·{" "}
                            {copy.series.totalReading(
                              dossier.totalReadingMinutes,
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="nw-ci-action-btn"
                          onClick={() => handleExportSeriesDossier(dossier)}
                        >
                          {copy.series.exportDossier}
                        </button>
                      </div>
                      <ol className="nw-ci-chapter-list">
                        {dossier.chapters.map((chapter) => (
                          <li
                            key={`${chapter.articleId}:${chapter.locale}`}
                            className="nw-ci-chapter-row"
                          >
                            <span className="nw-ci-chapter-num">
                              {String(chapter.orderIndex).padStart(2, "0")}
                            </span>
                            <span className="nw-ci-chapter-title">
                              {chapter.chapterTitle}
                            </span>
                            <span
                              className="nw-ci-state-chip"
                              data-state={chapter.status}
                            >
                              {chapter.status === "published"
                                ? copy.series.statusPublished
                                : copy.series.statusDraft}
                            </span>
                            <span className="nw-ci-chapter-meta">
                              {chapter.charCount} {copy.kpis.charsUnit}
                            </span>
                          </li>
                        ))}
                      </ol>
                      <p className="nw-ci-sub">{copy.series.prevNextHint}</p>
                    </article>
                  ))}
                </div>
              )}
            </section>
          ) : null}

          {activeTab === "syndication" ? (
            <section
              className="nw-ci-section"
              data-testid="insights-panel-syndication"
            >
              <h2>{copy.syndication.heading}</h2>
              <p className="nw-ci-sub">{copy.syndication.subheading}</p>

              {authorInfo ? (
                <div className="nw-ci-feed-list">
                  {[
                    { label: copy.syndication.atomUrlLabel, url: atomZhUrl },
                    { label: copy.syndication.rssUrlLabel, url: rssZhUrl },
                    { label: copy.syndication.enAtomUrlLabel, url: atomEnUrl },
                  ].map((item) => (
                    <div key={item.label} className="nw-ci-feed-row">
                      <span className="nw-ci-feed-label">{item.label}</span>
                      <code className="nw-ci-feed-code">{item.url}</code>
                      <button
                        type="button"
                        className="nw-ci-action-btn"
                        onClick={() => void handleCopy(item.url)}
                      >
                        {copy.syndication.copyAction}
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="nw-ci-sub">{copy.syndication.noUsernameHint}</p>
              )}

              <div className="nw-ci-export-row">
                {authorInfo ? (
                  <button
                    type="button"
                    className="nw-ci-action-btn"
                    onClick={handleExportOpml}
                  >
                    {copy.syndication.exportOpml}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="nw-ci-action-btn"
                  onClick={handleExportMarkdown}
                >
                  {copy.syndication.exportMarkdownReport}
                </button>
                <button
                  type="button"
                  className="nw-ci-action-btn"
                  onClick={handleExportCsv}
                >
                  {copy.syndication.exportCsvReport}
                </button>
                <button
                  type="button"
                  className="nw-ci-action-btn"
                  onClick={handleExportJson}
                >
                  {copy.syndication.exportJsonReport}
                </button>
              </div>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
