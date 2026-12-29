import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { Locale } from "@/lib/content.ts";
import { analyzeLiveCraftDiagnostics } from "@/lib/editorial/live-craft-diagnostics.ts";
import {
  ALL_TYPOGRAPHY_RULES,
  DEFAULT_TYPOGRAPHY_RULES,
  polishWithSelectedRules,
  type QuoteStyle,
  type TypographyRuleId,
} from "@/lib/editorial/typography-polisher.ts";
import { getCraftStudioCopy } from "@/lib/editorial/craft-studio-copy.ts";
import {
  createSprintState,
  deriveSprintMetrics,
  finishSprintEarly,
  pauseSprint,
  resetSprint,
  resumeSprint,
  SPRINT_PRESET_MINUTES,
  startSprint,
  tickSprint,
  type WritingSprintState,
} from "@/lib/creator/writing-sprint-machine.ts";
import {
  appendWritingSession,
  buildWritingHeatmap,
  computeWritingStreaks,
  deleteWritingSession,
  exportWritingJournalCsv,
  exportWritingJournalJson,
  mergeWritingJournalRecords,
  parseWritingJournalBackup,
  readWritingJournal,
  writeWritingJournal,
  type WritingSessionRecord,
} from "@/lib/creator/writing-session-journal.ts";
import { getWritingJournalCopy } from "@/lib/creator/writing-journal-copy.ts";

export type CraftStudioTab = "diagnostics" | "typography" | "sprint";

export interface CraftStudioDrawerProps {
  readonly locale: Locale;
  readonly activeTab: CraftStudioTab;
  readonly onTabChange: (tab: CraftStudioTab) => void;
  readonly manuscriptText: string;
  readonly liveWords: number;
  readonly isPoetry: boolean;
  readonly draftId: string | null;
  readonly draftTitle: string;
  readonly disabled: boolean;
  readonly onApplyTypography: (
    enabledRules: ReadonlySet<TypographyRuleId>,
    quoteStyle: QuoteStyle,
  ) => number;
  readonly onClose: () => void;
}

function downloadTextBlob(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 4000);
}

/**
 * Unified 3-tab Writer Craft Studio drawer mounted inside ArticleEditor:
 * 1. Live Stylometry & Rhythm Diagnostics
 * 2. Token-Aware CJK/EN Typography Polisher with diff preview
 * 3. Quiet Writing Sprint Timer & 12-Week Local Session Heatmap Journal
 */
export function CraftStudioDrawer({
  locale,
  activeTab,
  onTabChange,
  manuscriptText,
  liveWords,
  isPoetry,
  draftId,
  draftTitle,
  disabled,
  onApplyTypography,
  onClose,
}: CraftStudioDrawerProps) {
  const copy = getCraftStudioCopy(locale);
  const journalCopy = getWritingJournalCopy(locale);

  // Typography rule toggles
  const [enabledRules, setEnabledRules] = useState<
    ReadonlySet<TypographyRuleId>
  >(
    () =>
      new Set(ALL_TYPOGRAPHY_RULES.filter((r) => DEFAULT_TYPOGRAPHY_RULES[r])),
  );
  const [quoteStyle, setQuoteStyle] = useState<QuoteStyle>("curly");
  const [typoNotice, setTypoNotice] = useState("");

  // Sprint state & journal records
  const [sprint, setSprint] = useState<WritingSprintState>(() =>
    createSprintState(25, liveWords),
  );
  const [journalRecords, setJournalRecords] = useState<
    readonly WritingSessionRecord[]
  >(() => readWritingJournal());
  const [journalMessage, setJournalMessage] = useState("");
  const [journalError, setJournalError] = useState("");
  const loggedSprintStartRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sprintBarRef = useRef<HTMLDivElement | null>(null);

  // Keep sprint clock ticking when running
  useEffect(() => {
    if (sprint.status !== "running") return;
    const timer = window.setInterval(() => {
      setSprint((prev) => tickSprint(prev, liveWords, Date.now()));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sprint.status, liveWords]);

  // Keep live word count reflected in running sprint
  useEffect(() => {
    if (sprint.status === "running") {
      setSprint((prev) =>
        prev.currentWords === liveWords
          ? prev
          : { ...prev, currentWords: liveWords },
      );
    }
  }, [liveWords, sprint.status]);

  // Persist completed sprint once automatically
  useEffect(() => {
    if (
      sprint.status !== "completed" ||
      sprint.startedAt === null ||
      loggedSprintStartRef.current === sprint.startedAt
    ) {
      return;
    }
    loggedSprintStartRef.current = sprint.startedAt;
    const now = Date.now();
    const metrics = deriveSprintMetrics(sprint);
    const durationMinutes = Number(
      Math.max(0.5, sprint.elapsedSeconds / 60).toFixed(1),
    );
    const record: WritingSessionRecord = {
      id: `sprint-${sprint.startedAt}-${Math.random().toString(36).slice(2, 7)}`,
      startedAt: sprint.startedAt,
      endedAt: now,
      durationMinutes,
      targetMinutes: sprint.targetMinutes,
      completedTarget: sprint.elapsedSeconds >= sprint.totalSeconds,
      netWords: metrics.netWords,
      draftId,
      draftTitle: draftTitle.trim() || journalCopy.untitledDraft,
    };
    const result = appendWritingSession(record);
    setJournalRecords(result.records);
    if (result.ok) {
      setJournalError("");
      setJournalMessage(
        journalCopy.completedBanner(
          metrics.netWords,
          Math.round(durationMinutes),
        ),
      );
    } else {
      setJournalError(journalCopy.storageError);
    }
  }, [sprint, draftId, draftTitle, journalCopy]);

  const sprintMetrics = useMemo(() => deriveSprintMetrics(sprint), [sprint]);

  useEffect(() => {
    if (sprintBarRef.current) {
      sprintBarRef.current.style.setProperty(
        "--nw-sprint-pct",
        `${sprintMetrics.progressPercent}%`,
      );
    }
  }, [sprintMetrics.progressPercent]);

  const diagnostics = useMemo(
    () => analyzeLiveCraftDiagnostics(manuscriptText, { isPoetry }),
    [manuscriptText, isPoetry],
  );

  const typoReport = useMemo(
    () =>
      polishWithSelectedRules(
        manuscriptText,
        enabledRules,
        quoteStyle,
        isPoetry,
      ),
    [manuscriptText, enabledRules, quoteStyle, isPoetry],
  );

  const heatmap = useMemo(
    () => buildWritingHeatmap(journalRecords),
    [journalRecords],
  );
  const streaks = useMemo(
    () => computeWritingStreaks(journalRecords),
    [journalRecords],
  );

  function toggleRule(ruleId: TypographyRuleId) {
    setTypoNotice("");
    setEnabledRules((prev) => {
      const next = new Set(prev);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return next;
    });
  }

  function handleApplyTypography() {
    const applied = onApplyTypography(enabledRules, quoteStyle);
    setTypoNotice(copy.typography.appliedStatus(applied));
  }

  function handleImportJournal(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void file.text().then((raw) => {
      const parsed = parseWritingJournalBackup(raw);
      if (!parsed.ok) {
        setJournalError(journalCopy.importError);
        setJournalMessage("");
        return;
      }
      const merged = mergeWritingJournalRecords(journalRecords, parsed.records);
      const written = writeWritingJournal(merged);
      setJournalRecords(written.records);
      if (written.ok) {
        setJournalError("");
        setJournalMessage(journalCopy.importSuccess(parsed.records.length));
      } else {
        setJournalError(journalCopy.storageError);
      }
    });
  }

  return (
    <section
      className="nw-trust-panel nw-craft-studio"
      aria-label={copy.panelAriaLabel}
    >
      <div className="nw-trust-panel-head">
        <div>
          <h3 className="nw-trust-panel-title">{copy.title}</h3>
          <p className="nw-trust-panel-sub">{copy.subtitle}</p>
        </div>
        <button type="button" className="nw-whisper-btn" onClick={onClose}>
          {copy.closeLabel}
        </button>
      </div>

      <div className="nw-craft-tabs" role="tablist" aria-label={copy.title}>
        {(["diagnostics", "typography", "sprint"] as const).map((tabId) => (
          <button
            key={tabId}
            type="button"
            role="tab"
            aria-selected={activeTab === tabId}
            className="nw-craft-tab"
            data-active={activeTab === tabId ? "true" : undefined}
            onClick={() => onTabChange(tabId)}
          >
            {copy.tabs[tabId]}
            {tabId === "typography" && typoReport.totalChanges > 0 ? (
              <span className="nw-craft-badge">{typoReport.totalChanges}</span>
            ) : null}
          </button>
        ))}
      </div>

      {activeTab === "diagnostics" ? (
        <div className="nw-craft-pane" role="tabpanel">
          {diagnostics.stylometry.effectiveUnits < 5 ? (
            <p className="nw-craft-empty">{copy.diagnostics.empty}</p>
          ) : (
            <>
              <div className="nw-craft-score-grid">
                <div className="nw-craft-score-card nw-craft-score-primary">
                  <span className="nw-craft-metric-label">
                    {copy.diagnostics.overallScore}
                  </span>
                  <strong className="nw-craft-metric-val">
                    {diagnostics.scores.overall}
                  </strong>
                </div>
                <div className="nw-craft-score-card">
                  <span className="nw-craft-metric-label">
                    {copy.diagnostics.rhythmScore}
                  </span>
                  <strong className="nw-craft-metric-val">
                    {diagnostics.scores.rhythm}
                  </strong>
                </div>
                <div className="nw-craft-score-card">
                  <span className="nw-craft-metric-label">
                    {copy.diagnostics.concisenessScore}
                  </span>
                  <strong className="nw-craft-metric-val">
                    {diagnostics.scores.conciseness}
                  </strong>
                </div>
                <div className="nw-craft-score-card">
                  <span className="nw-craft-metric-label">
                    {copy.diagnostics.structureScore}
                  </span>
                  <strong className="nw-craft-metric-val">
                    {diagnostics.scores.structure}
                  </strong>
                </div>
                <div className="nw-craft-score-card">
                  <span className="nw-craft-metric-label">
                    {copy.diagnostics.typographyScore}
                  </span>
                  <strong className="nw-craft-metric-val">
                    {diagnostics.scores.typography}
                  </strong>
                </div>
              </div>

              <div className="nw-craft-block">
                <h4 className="nw-craft-subhead">
                  {copy.diagnostics.rhythmHeading}
                </h4>
                <div className="nw-rhythm-bars">
                  {diagnostics.rhythmBuckets.map((bucket) => (
                    <div key={bucket.id} className="nw-rhythm-row">
                      <span className="nw-rhythm-label">
                        {copy.diagnostics.buckets[bucket.id]}
                      </span>
                      <span className="nw-rhythm-count">
                        {bucket.count} ({Math.round(bucket.share * 100)}%)
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="nw-craft-block">
                <h4 className="nw-craft-subhead">
                  {copy.diagnostics.fillersHeading}
                </h4>
                {diagnostics.fillerHotspots.length === 0 ? (
                  <p className="nw-craft-note">
                    {copy.diagnostics.fillersNone}
                  </p>
                ) : (
                  <ul className="nw-filler-chips">
                    {diagnostics.fillerHotspots.map((item) => (
                      <li key={item.term} className="nw-filler-chip">
                        <strong>{item.term}</strong>
                        <span>
                          {copy.diagnostics.fillerDensity(
                            item.count,
                            item.perThousandUnits,
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="nw-craft-block">
                <h4 className="nw-craft-subhead">
                  {copy.diagnostics.suggestionsHeading}
                </h4>
                {diagnostics.suggestions.length === 0 ? (
                  <p className="nw-craft-note">
                    {copy.diagnostics.suggestionsNone}
                  </p>
                ) : (
                  <ul className="nw-craft-suggestions">
                    {diagnostics.suggestions.map((item) => (
                      <li
                        key={item.id}
                        className="nw-craft-suggestion"
                        data-severity={item.severity}
                      >
                        <span>{copy.diagnostics.formatSuggestion(item)}</span>
                        {item.kind === "typography-polish" ? (
                          <button
                            type="button"
                            className="nw-whisper-btn"
                            onClick={() => onTabChange("typography")}
                          >
                            {copy.diagnostics.openPolisherCta}
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === "typography" ? (
        <div className="nw-craft-pane" role="tabpanel">
          <div className="nw-typo-header">
            <h4 className="nw-craft-subhead">{copy.typography.heading}</h4>
            <p className="nw-craft-note">{copy.typography.subtitle}</p>
          </div>

          <div className="nw-typo-controls">
            <div className="nw-typo-quotes">
              <span className="nw-craft-metric-label">
                {copy.typography.quoteStyleLabel}
              </span>
              {(["curly", "corner"] as const).map((styleId) => (
                <button
                  key={styleId}
                  type="button"
                  className="nw-whisper-btn"
                  aria-pressed={quoteStyle === styleId}
                  onClick={() => {
                    setQuoteStyle(styleId);
                    setTypoNotice("");
                  }}
                >
                  {copy.typography.quoteStyles[styleId]}
                </button>
              ))}
            </div>

            <div className="nw-typo-rule-grid">
              {ALL_TYPOGRAPHY_RULES.map((ruleId) => {
                const checked = enabledRules.has(ruleId);
                const count = typoReport.ruleCounts[ruleId];
                return (
                  <label key={ruleId} className="nw-typo-rule-item">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleRule(ruleId)}
                    />
                    <span>{copy.typography.rules[ruleId]}</span>
                    {count > 0 ? (
                      <em className="nw-typo-rule-count">{count}</em>
                    ) : null}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="nw-typo-actions">
            <p className="nw-craft-note">
              {typoReport.totalChanges > 0
                ? copy.typography.summaryFound(
                    typoReport.totalChanges,
                    typoReport.protectedSpansCount,
                  )
                : copy.typography.summaryClean}
            </p>
            <button
              type="button"
              className="nw-btn"
              disabled={disabled || typoReport.totalChanges === 0}
              onClick={handleApplyTypography}
            >
              {copy.typography.applyAllLabel(typoReport.totalChanges)}
            </button>
          </div>

          {typoNotice ? (
            <p className="nw-craft-status" role="status" aria-live="polite">
              {typoNotice}
            </p>
          ) : (
            <p className="nw-craft-note">{copy.typography.undoHint}</p>
          )}

          {typoReport.changes.length > 0 ? (
            <div className="nw-craft-block">
              <h4 className="nw-craft-subhead">
                {copy.typography.previewHeading}
              </h4>
              <ul className="nw-typo-preview-list">
                {typoReport.changes.slice(0, 24).map((item) => (
                  <li key={item.id} className="nw-typo-preview-row">
                    <span className="nw-typo-para-badge">
                      {copy.typography.paragraphBadge(item.paragraphIndex)}
                    </span>
                    <code className="nw-typo-before">{item.before || "␣"}</code>
                    <span aria-hidden="true">→</span>
                    <code className="nw-typo-after">{item.after || "∅"}</code>
                    <span className="nw-typo-ctx">{item.context}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {activeTab === "sprint" ? (
        <div className="nw-craft-pane" role="tabpanel">
          <div className="nw-sprint-box">
            <div className="nw-sprint-top">
              <div>
                <h4 className="nw-craft-subhead">
                  {journalCopy.sprintHeading}
                </h4>
                <p className="nw-craft-note">{journalCopy.sprintSubtitle}</p>
              </div>
              <div className="nw-sprint-clock" aria-live="off">
                {sprintMetrics.formattedRemaining}
              </div>
            </div>

            <div className="nw-sprint-track" aria-hidden="true">
              <div ref={sprintBarRef} className="nw-sprint-fill" />
            </div>

            <div className="nw-sprint-meta">
              <span>{journalCopy.netWordsLabel(sprintMetrics.netWords)}</span>
              {sprintMetrics.wordsPerMinute > 0 ? (
                <span>
                  {journalCopy.paceLabel(sprintMetrics.wordsPerMinute)}
                </span>
              ) : null}
            </div>

            <div className="nw-sprint-controls">
              {sprint.status === "idle" || sprint.status === "completed" ? (
                <>
                  <div className="nw-sprint-presets">
                    {SPRINT_PRESET_MINUTES.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        className="nw-whisper-btn"
                        aria-pressed={sprint.targetMinutes === mins}
                        onClick={() => setSprint(resetSprint(mins, liveWords))}
                      >
                        {journalCopy.presetMinutes(mins)}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="nw-btn"
                    onClick={() => {
                      setJournalMessage("");
                      setJournalError("");
                      setSprint((prev) =>
                        startSprint(prev, liveWords, Date.now()),
                      );
                    }}
                  >
                    {journalCopy.startLabel}
                  </button>
                </>
              ) : (
                <>
                  {sprint.status === "running" ? (
                    <button
                      type="button"
                      className="nw-whisper-btn"
                      onClick={() =>
                        setSprint((prev) =>
                          pauseSprint(prev, liveWords, Date.now()),
                        )
                      }
                    >
                      {journalCopy.pauseLabel}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="nw-btn"
                      onClick={() =>
                        setSprint((prev) =>
                          resumeSprint(prev, liveWords, Date.now()),
                        )
                      }
                    >
                      {journalCopy.resumeLabel}
                    </button>
                  )}
                  <button
                    type="button"
                    className="nw-whisper-btn"
                    onClick={() =>
                      setSprint((prev) =>
                        finishSprintEarly(prev, liveWords, Date.now()),
                      )
                    }
                  >
                    {journalCopy.finishAndLogLabel}
                  </button>
                  <button
                    type="button"
                    className="nw-whisper-btn"
                    onClick={() =>
                      setSprint((prev) =>
                        resetSprint(prev.targetMinutes, liveWords),
                      )
                    }
                  >
                    {journalCopy.resetLabel}
                  </button>
                </>
              )}
            </div>

            {journalMessage ? (
              <p className="nw-craft-status" role="status" aria-live="polite">
                {journalMessage}
              </p>
            ) : null}
            {journalError ? (
              <p className="nw-craft-error" role="alert">
                {journalError}
              </p>
            ) : null}
          </div>

          <div className="nw-craft-score-grid">
            <div className="nw-craft-score-card">
              <span className="nw-craft-metric-label">
                {journalCopy.stats.currentStreak}
              </span>
              <strong className="nw-craft-metric-val">
                {streaks.currentStreakDays}
                {journalCopy.stats.dayUnit}
              </strong>
            </div>
            <div className="nw-craft-score-card">
              <span className="nw-craft-metric-label">
                {journalCopy.stats.longestStreak}
              </span>
              <strong className="nw-craft-metric-val">
                {streaks.longestStreakDays}
                {journalCopy.stats.dayUnit}
              </strong>
            </div>
            <div className="nw-craft-score-card">
              <span className="nw-craft-metric-label">
                {journalCopy.stats.totalWords}
              </span>
              <strong className="nw-craft-metric-val">
                {streaks.totalWords}
              </strong>
            </div>
            <div className="nw-craft-score-card">
              <span className="nw-craft-metric-label">
                {journalCopy.stats.activeLast30}
              </span>
              <strong className="nw-craft-metric-val">
                {streaks.activeDaysLast30}
                {journalCopy.stats.dayUnit}
              </strong>
            </div>
            <div className="nw-craft-score-card">
              <span className="nw-craft-metric-label">
                {journalCopy.stats.peakHour}
              </span>
              <strong className="nw-craft-metric-val">
                {streaks.peakHour !== null
                  ? journalCopy.stats.hourFormat(streaks.peakHour)
                  : journalCopy.stats.noPeakYet}
              </strong>
            </div>
          </div>

          <div className="nw-craft-block">
            <h4 className="nw-craft-subhead">{journalCopy.heatmapHeading}</h4>
            <div
              className="nw-heatmap-grid"
              role="img"
              aria-label={journalCopy.heatmapHeading}
            >
              {heatmap.map((cell) => (
                <span
                  key={cell.dateKey}
                  className="nw-heatmap-cell"
                  data-level={String(cell.level)}
                  title={journalCopy.heatmapCellTitle(
                    cell.dateKey,
                    cell.words,
                    cell.minutes,
                  )}
                />
              ))}
            </div>
          </div>

          <div className="nw-craft-block">
            <div className="nw-journal-bar">
              <h4 className="nw-craft-subhead">{journalCopy.recentHeading}</h4>
              <div className="nw-journal-io">
                <button
                  type="button"
                  className="nw-whisper-btn"
                  disabled={journalRecords.length === 0}
                  onClick={() =>
                    downloadTextBlob(
                      exportWritingJournalJson(journalRecords),
                      "no-wave-writing-journal.json",
                      "application/json;charset=utf-8",
                    )
                  }
                >
                  {journalCopy.exportJsonLabel}
                </button>
                <button
                  type="button"
                  className="nw-whisper-btn"
                  disabled={journalRecords.length === 0}
                  onClick={() =>
                    downloadTextBlob(
                      exportWritingJournalCsv(journalRecords),
                      "no-wave-writing-journal.csv",
                      "text/csv;charset=utf-8",
                    )
                  }
                >
                  {journalCopy.exportCsvLabel}
                </button>
                <button
                  type="button"
                  className="nw-whisper-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {journalCopy.importJsonLabel}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="nw-sr-only"
                  onChange={handleImportJournal}
                />
              </div>
            </div>

            {journalRecords.length === 0 ? (
              <p className="nw-craft-note">{journalCopy.recentEmpty}</p>
            ) : (
              <ul className="nw-journal-list">
                {journalRecords.slice(0, 8).map((item) => (
                  <li key={item.id} className="nw-journal-row">
                    <span className="nw-journal-row-title">
                      {item.draftTitle}
                    </span>
                    <span className="nw-journal-row-meta">
                      +{item.netWords} · {item.durationMinutes}m
                    </span>
                    <button
                      type="button"
                      className="nw-whisper-btn"
                      onClick={() => {
                        const res = deleteWritingSession(item.id);
                        setJournalRecords(res.records);
                      }}
                    >
                      {journalCopy.deleteSessionLabel}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
