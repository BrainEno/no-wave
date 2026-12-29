import { useMemo, useState } from "react";
import { getProseDiagnosticsCopy } from "../../lib/authoring-craft/prose-diagnostics-copy.ts";
import {
  analyzeProseCraft,
  exportProseDiagnosticsMarkdown,
} from "../../lib/authoring-craft/prose-diagnostics.ts";
import { getSnapshotBranchCopy } from "../../lib/authoring-craft/snapshot-branch-copy.ts";
import {
  cherryPickParagraphHunks,
  commitSnapshot,
  computeManuscriptDiff,
  createBranch,
  deleteBranch,
  deleteSnapshot,
  exportBranchArchiveJson,
  loadBranchWorkspace,
  saveBranchWorkspace,
  switchActiveBranch,
  togglePinSnapshot,
  type BranchWorkspace,
} from "../../lib/authoring-craft/snapshot-branch-engine.ts";
import {
  computeFingerprint,
  countLiteraryUnits,
  type CraftLocale,
} from "../../lib/authoring-craft/storage.ts";
import {
  auditStoryboard,
  compileScenesToManuscript,
  createSceneCard,
  loadStoryboard,
  parseManuscriptIntoScenes,
  removeSceneCard,
  reorderScenes,
  saveStoryboard,
  updateSceneCard,
  type SceneCard,
  type SceneStatus,
} from "../../lib/authoring-craft/storyboard-engine.ts";
import {
  getAuthoringCraftStudioCopy,
  type CraftStudioTab,
} from "../../lib/authoring-craft/studio-copy.ts";
import {
  getSubmissionCompilerCopy,
  type SubmissionFormat,
  type SubmissionStatus,
} from "../../lib/authoring-craft/submission-compiler-copy.ts";
import {
  addSubmissionEntry,
  auditSubmissionPreflight,
  compileSubmissionBundle,
  computeSubmissionStats,
  deleteSubmissionEntry,
  detectSimultaneousConflicts,
  exportSubmissionLogCsv,
  loadSubmissionLog,
  saveSubmissionLog,
  updateSubmissionEntry,
  type SubmissionLogEntry,
  type SubmissionProfile,
} from "../../lib/authoring-craft/submission-compiler.ts";

export interface AuthoringCraftStudioProps {
  readonly initialLocale?: CraftLocale;
}

const SCENE_STATUSES: readonly SceneStatus[] = ["outline", "drafting", "revising", "polished"];
const SUBMISSION_FORMATS: readonly SubmissionFormat[] = [
  "cjk_journal_html",
  "shunn_html",
  "clean_markdown",
];
const SUBMISSION_STATUSES: readonly SubmissionStatus[] = [
  "drafting",
  "submitted",
  "under_review",
  "shortlisted",
  "accepted",
  "rejected",
  "withdrawn",
];

function triggerClientDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(href);
}

export function AuthoringCraftStudio({
  initialLocale = "zh-CN",
}: AuthoringCraftStudioProps) {
  const [locale, setLocale] = useState<CraftLocale>(initialLocale);
  const copy = useMemo(() => getAuthoringCraftStudioCopy(locale), [locale]);
  const diagCopy = useMemo(() => getProseDiagnosticsCopy(locale), [locale]);
  const branchCopy = useMemo(() => getSnapshotBranchCopy(locale), [locale]);
  const subCopy = useMemo(() => getSubmissionCompilerCopy(locale), [locale]);

  const [activeTab, setActiveTab] = useState<CraftStudioTab>("storyboard");
  const [workKey, setWorkKey] = useState<string>("winter-harbor");
  const [manuscript, setManuscript] = useState<string>(() => copy.sampleManuscript);
  const [statusMessage, setStatusMessage] = useState<string>("");

  // Module 1: Storyboard state
  const [scenes, setScenes] = useState<readonly SceneCard[]>(() =>
    parseManuscriptIntoScenes(copy.sampleManuscript),
  );

  // Module 2: Prose Diagnostics options
  const [echoWindow, setEchoWindow] = useState<number>(45);
  const [ignoredTermsRaw, setIgnoredTermsRaw] = useState<string>("");

  // Module 3: Branch & Snapshot state
  const [branchWorkspace, setBranchWorkspace] = useState<BranchWorkspace>(() =>
    loadBranchWorkspace("winter-harbor", copy.sampleManuscript, initialLocale),
  );
  const [newBranchName, setNewBranchName] = useState<string>("");
  const [snapshotLabel, setSnapshotLabel] = useState<string>("");
  const [compareBaseId, setCompareBaseId] = useState<string>("");
  const [compareTargetId, setCompareTargetId] = useState<string>("__live__");
  const [selectedHunkIds, setSelectedHunkIds] = useState<readonly string[]>([]);

  // Module 4: Submission profile & journal tracker state
  const [profile, setProfile] = useState<SubmissionProfile>(() => ({
    title: copy.sampleTitle,
    subtitle: "",
    authorLegalName: copy.sampleAuthor,
    penName: copy.sampleAuthor,
    email: copy.sampleEmail,
    location: "",
    genre: "",
    rightsStatement: subCopy.rightsPresets[0] ?? "",
    coverNote: "",
    bio: "",
    anonymousReview: false,
    minWords: null,
    maxWords: null,
  }));
  const [outputFormat, setOutputFormat] = useState<SubmissionFormat>("cjk_journal_html");
  const [submissionLog, setSubmissionLog] = useState<SubmissionLogEntry[]>(() =>
    loadSubmissionLog(),
  );
  const [newJournalName, setNewJournalName] = useState<string>("");
  const [newSimultaneous, setNewSimultaneous] = useState<boolean>(true);
  const [newLogNotes, setNewLogNotes] = useState<string>("");

  // Reload persisted storyboard and branch workspace when workKey changes
  const handleWorkKeyChange = (nextKey: string) => {
    setWorkKey(nextKey);
    const savedBoard = loadStoryboard(nextKey);
    if (savedBoard && savedBoard.scenes.length > 0) {
      setScenes(savedBoard.scenes);
    }
    const loadedWs = loadBranchWorkspace(nextKey, manuscript, locale);
    setBranchWorkspace(loadedWs);
  };

  const metrics = useMemo(() => countLiteraryUnits(manuscript), [manuscript]);
  const fingerprint = useMemo(() => computeFingerprint(manuscript), [manuscript]);

  const storyboardReport = useMemo(() => auditStoryboard(scenes), [scenes]);

  const ignoredTerms = useMemo(
    () =>
      ignoredTermsRaw
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [ignoredTermsRaw],
  );

  const diagnosticsReport = useMemo(
    () =>
      analyzeProseCraft(manuscript, {
        locale,
        echoWindowWords: echoWindow,
        ignoredTerms,
      }),
    [manuscript, locale, echoWindow, ignoredTerms],
  );

  const activeBranch = useMemo(
    () =>
      branchWorkspace.branches.find((b) => b.id === branchWorkspace.activeBranchId) ??
      branchWorkspace.branches[0]!,
    [branchWorkspace],
  );

  const allSnapshots = useMemo(
    () =>
      branchWorkspace.branches.flatMap((b) =>
        b.snapshots.map((s) => ({ branchName: b.name, snapshot: s })),
      ),
    [branchWorkspace],
  );

  const resolvedBaseText = useMemo(() => {
    if (compareBaseId === "__live__") return manuscript;
    const found = allSnapshots.find((item) => item.snapshot.id === compareBaseId);
    if (found) return found.snapshot.content;
    return activeBranch.snapshots[0]?.content ?? "";
  }, [compareBaseId, allSnapshots, activeBranch, manuscript]);

  const resolvedTargetText = useMemo(() => {
    if (compareTargetId === "__live__") return manuscript;
    const found = allSnapshots.find((item) => item.snapshot.id === compareTargetId);
    return found ? found.snapshot.content : manuscript;
  }, [compareTargetId, allSnapshots, manuscript]);

  const diffResult = useMemo(
    () => computeManuscriptDiff(resolvedBaseText, resolvedTargetText),
    [resolvedBaseText, resolvedTargetText],
  );

  const preflight = useMemo(
    () => auditSubmissionPreflight(manuscript, profile, locale),
    [manuscript, profile, locale],
  );

  const simultaneousConflicts = useMemo(
    () => detectSimultaneousConflicts(submissionLog, workKey, locale),
    [submissionLog, workKey, locale],
  );

  const submissionStats = useMemo(
    () => computeSubmissionStats(submissionLog),
    [submissionLog],
  );

  const persistScenes = (next: readonly SceneCard[]) => {
    setScenes(next);
    saveStoryboard({
      version: 1,
      workKey,
      title: profile.title || workKey,
      scenes: next,
      updatedAtIso: new Date().toISOString(),
    });
  };

  const handleParseScenes = () => {
    const parsed = parseManuscriptIntoScenes(manuscript);
    persistScenes(parsed);
  };

  const handleAddScene = () => {
    const next = [...scenes, createSceneCard({ title: `Scene ${scenes.length + 1}` })];
    persistScenes(next);
  };

  const handleMoveScene = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= scenes.length) return;
    persistScenes(reorderScenes(scenes, idx, target));
  };

  const handleUpdateSceneField = (sceneId: string, patch: Partial<SceneCard>) => {
    persistScenes(updateSceneCard(scenes, sceneId, patch));
  };

  const handleRemoveScene = (sceneId: string) => {
    persistScenes(removeSceneCard(scenes, sceneId));
  };

  const handleExportOutline = () => {
    const compiled = compileScenesToManuscript(scenes, {
      includeSceneHeadings: true,
      includeMetadataComments: true,
    });
    triggerClientDownload(`${workKey}-storyboard.md`, compiled, "text/markdown;charset=utf-8");
  };

  const handleExportDiagnostics = () => {
    const md = exportProseDiagnosticsMarkdown(diagnosticsReport, locale);
    triggerClientDownload(`${workKey}-prose-diagnostics.md`, md, "text/markdown;charset=utf-8");
  };

  const handleCommitSnapshot = () => {
    const res = commitSnapshot(branchWorkspace, {
      branchId: activeBranch.id,
      content: manuscript,
      label: snapshotLabel,
      locale,
    });
    setBranchWorkspace(res.workspace);
    saveBranchWorkspace(res.workspace);
    setSnapshotLabel("");
    setStatusMessage(
      res.created ? branchCopy.snapshotCreatedNote : branchCopy.duplicateSkippedNote,
    );
  };

  const handleForkBranch = () => {
    if (!newBranchName.trim()) return;
    const { workspace: nextWs, branch } = createBranch(branchWorkspace, {
      name: newBranchName,
      sourceBranchId: activeBranch.id,
      seedContent: manuscript,
      locale,
    });
    setBranchWorkspace(nextWs);
    saveBranchWorkspace(nextWs);
    setNewBranchName("");
    setStatusMessage(branchCopy.branchForkedNote(branch.name));
  };

  const handleDeleteActiveBranch = () => {
    const nextWs = deleteBranch(branchWorkspace, activeBranch.id);
    setBranchWorkspace(nextWs);
    saveBranchWorkspace(nextWs);
  };

  const handleToggleHunk = (hunkId: string) => {
    setSelectedHunkIds((prev) =>
      prev.includes(hunkId) ? prev.filter((id) => id !== hunkId) : [...prev, hunkId],
    );
  };

  const handleCherryPick = () => {
    if (selectedHunkIds.length === 0) return;
    const merged = cherryPickParagraphHunks(diffResult, selectedHunkIds);
    setManuscript(merged);
    setStatusMessage(branchCopy.cherryPickAppliedNote(selectedHunkIds.length));
    setSelectedHunkIds([]);
  };

  const handleDownloadSubmission = () => {
    const bundle = compileSubmissionBundle(manuscript, profile, outputFormat, locale);
    triggerClientDownload(bundle.filename, bundle.content, bundle.mimeType);
  };

  const handleCopySubmission = async () => {
    const bundle = compileSubmissionBundle(manuscript, profile, outputFormat, locale);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(bundle.content);
      setStatusMessage(copy.submissions.copiedNotice);
    }
  };

  const handleAddSubmissionLog = () => {
    if (!newJournalName.trim()) return;
    const { entries: nextLog } = addSubmissionEntry(submissionLog, {
      workKey,
      workTitle: profile.title || workKey,
      journalName: newJournalName,
      submittedAt: new Date().toISOString().slice(0, 10),
      status: "submitted",
      simultaneousAllowed: newSimultaneous,
      exclusivityDays: newSimultaneous ? null : 90,
      responseAt: null,
      notes: newLogNotes,
      fingerprintAtSubmission: fingerprint,
    });
    setSubmissionLog(nextLog);
    saveSubmissionLog(nextLog);
    setNewJournalName("");
    setNewLogNotes("");
  };

  const handleStatusChange = (entryId: string, nextStatus: SubmissionStatus) => {
    const responseAt =
      nextStatus === "accepted" || nextStatus === "rejected" || nextStatus === "withdrawn"
        ? new Date().toISOString().slice(0, 10)
        : null;
    const nextLog = updateSubmissionEntry(submissionLog, entryId, {
      status: nextStatus,
      responseAt,
    });
    setSubmissionLog(nextLog);
    saveSubmissionLog(nextLog);
  };

  const handleDeleteLogEntry = (entryId: string) => {
    const nextLog = deleteSubmissionEntry(submissionLog, entryId);
    setSubmissionLog(nextLog);
    saveSubmissionLog(nextLog);
  };

  const handleExportLogCsv = () => {
    const csv = exportSubmissionLogCsv(submissionLog);
    triggerClientDownload("no-wave-submissions-log.csv", csv, "text/csv;charset=utf-8");
  };

  return (
    <section className="nw-craft-studio" aria-label={copy.heading}>
      <header className="nw-craft-header">
        <div>
          <p className="nw-craft-eyebrow">{copy.eyebrow}</p>
          <h1 className="nw-craft-title">{copy.heading}</h1>
          <p className="nw-craft-lead">{copy.lead}</p>
        </div>
        <div className="nw-craft-header-actions">
          <button
            type="button"
            className="nw-craft-btn"
            onClick={() => setLocale((prev) => (prev === "zh-CN" ? "en" : "zh-CN"))}
          >
            {copy.localeToggleLabel}
          </button>
          <button
            type="button"
            className="nw-craft-btn"
            onClick={() => {
              setManuscript(copy.sampleManuscript);
              setScenes(parseManuscriptIntoScenes(copy.sampleManuscript));
            }}
          >
            {copy.loadSampleButton}
          </button>
          <button
            type="button"
            className="nw-craft-btn"
            onClick={() => setManuscript("")}
          >
            {copy.clearManuscriptButton}
          </button>
        </div>
      </header>

      {statusMessage ? (
        <div className="nw-craft-status-banner" role="status">
          {statusMessage}
        </div>
      ) : null}

      <div className="nw-craft-buffer-card">
        <div className="nw-craft-buffer-top">
          <label className="nw-craft-field">
            <span className="nw-craft-label">{copy.workKeyLabel}</span>
            <input
              type="text"
              className="nw-craft-input"
              value={workKey}
              onChange={(e) => handleWorkKeyChange(e.target.value)}
            />
          </label>
          <div className="nw-craft-stats-bar">
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.wordsStatLabel}</span>
              <span className="nw-craft-stat-value">{metrics.totalUnits}</span>
            </div>
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.paragraphsStatLabel}</span>
              <span className="nw-craft-stat-value">{metrics.paragraphs}</span>
            </div>
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.readingTimeStatLabel}</span>
              <span className="nw-craft-stat-value">
                {metrics.estimatedMinutes} {copy.minutesSuffix}
              </span>
            </div>
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.fingerprintStatLabel}</span>
              <span className="nw-craft-stat-value">{fingerprint.slice(0, 8)}</span>
            </div>
          </div>
        </div>

        <label className="nw-craft-field">
          <span className="nw-craft-label">{copy.manuscriptLabel}</span>
          <textarea
            className="nw-craft-textarea"
            value={manuscript}
            placeholder={copy.manuscriptPlaceholder}
            onChange={(e) => setManuscript(e.target.value)}
          />
        </label>
      </div>

      <div className="nw-craft-tabs" role="tablist" aria-label={copy.heading}>
        {(Object.keys(copy.tabs) as CraftStudioTab[]).map((tabKey) => {
          const tab = copy.tabs[tabKey];
          return (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={activeTab === tabKey}
              className="nw-craft-tab"
              onClick={() => setActiveTab(tabKey)}
            >
              <span className="nw-craft-tab-title">{tab.label}</span>
              <span className="nw-craft-tab-hint">{tab.hint}</span>
            </button>
          );
        })}
      </div>

      {activeTab === "storyboard" ? (
        <div className="nw-craft-panel" role="tabpanel">
          <div className="nw-craft-section-head">
            <h2 className="nw-craft-section-title">{copy.storyboard.scenesHeading}</h2>
            <div className="nw-craft-header-actions">
              <button type="button" className="nw-craft-btn" onClick={handleParseScenes}>
                {copy.storyboard.syncFromManuscript}
              </button>
              <button type="button" className="nw-craft-btn" onClick={handleAddScene}>
                {copy.storyboard.addScene}
              </button>
              <button
                type="button"
                className="nw-craft-btn nw-craft-btn--primary"
                onClick={handleExportOutline}
              >
                {copy.storyboard.exportOutline}
              </button>
            </div>
          </div>

          <div className="nw-craft-grid-2">
            <ul className="nw-craft-list">
              {scenes.length === 0 ? (
                <li className="nw-craft-muted">{copy.storyboard.emptyScenes}</li>
              ) : (
                scenes.map((scene, idx) => (
                  <li key={scene.id} className="nw-craft-card">
                    <div className="nw-craft-section-head">
                      <span className="nw-craft-badge">
                        #{idx + 1} · {scene.chapter}
                      </span>
                      <div className="nw-craft-header-actions">
                        <button
                          type="button"
                          className="nw-craft-btn nw-craft-btn--sm"
                          onClick={() => handleMoveScene(idx, -1)}
                        >
                          {copy.storyboard.moveUp}
                        </button>
                        <button
                          type="button"
                          className="nw-craft-btn nw-craft-btn--sm"
                          onClick={() => handleMoveScene(idx, 1)}
                        >
                          {copy.storyboard.moveDown}
                        </button>
                        <button
                          type="button"
                          className="nw-craft-btn nw-craft-btn--sm nw-craft-btn--danger"
                          onClick={() => handleRemoveScene(scene.id)}
                        >
                          {copy.storyboard.removeScene}
                        </button>
                      </div>
                    </div>

                    <div className="nw-craft-field-row">
                      <label className="nw-craft-field">
                        <span className="nw-craft-label">{copy.storyboard.titleLabel}</span>
                        <input
                          type="text"
                          className="nw-craft-input"
                          value={scene.title}
                          onChange={(e) =>
                            handleUpdateSceneField(scene.id, { title: e.target.value })
                          }
                        />
                      </label>
                      <label className="nw-craft-field">
                        <span className="nw-craft-label">{copy.storyboard.povLabel}</span>
                        <input
                          type="text"
                          className="nw-craft-input"
                          value={scene.pov}
                          onChange={(e) =>
                            handleUpdateSceneField(scene.id, { pov: e.target.value })
                          }
                        />
                      </label>
                    </div>

                    <div className="nw-craft-field-row">
                      <label className="nw-craft-field">
                        <span className="nw-craft-label">{copy.storyboard.tensionLabel}</span>
                        <input
                          type="number"
                          min={1}
                          max={5}
                          className="nw-craft-input"
                          value={scene.tension}
                          onChange={(e) =>
                            handleUpdateSceneField(scene.id, {
                              tension: Number(e.target.value) || 3,
                            })
                          }
                        />
                      </label>
                      <label className="nw-craft-field">
                        <span className="nw-craft-label">{copy.storyboard.statusLabel}</span>
                        <select
                          className="nw-craft-select"
                          value={scene.status}
                          onChange={(e) =>
                            handleUpdateSceneField(scene.id, {
                              status: e.target.value as SceneStatus,
                            })
                          }
                        >
                          {SCENE_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="nw-craft-field-row">
                      <label className="nw-craft-field">
                        <span className="nw-craft-label">{copy.storyboard.setupsLabel}</span>
                        <input
                          type="text"
                          className="nw-craft-input"
                          value={scene.plantedThreads.join(", ")}
                          onChange={(e) =>
                            handleUpdateSceneField(scene.id, {
                              plantedThreads: e.target.value
                                .split(/[,，]+/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                            })
                          }
                        />
                      </label>
                      <label className="nw-craft-field">
                        <span className="nw-craft-label">{copy.storyboard.payoffsLabel}</span>
                        <input
                          type="text"
                          className="nw-craft-input"
                          value={scene.resolvedThreads.join(", ")}
                          onChange={(e) =>
                            handleUpdateSceneField(scene.id, {
                              resolvedThreads: e.target.value
                                .split(/[,，]+/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                            })
                          }
                        />
                      </label>
                    </div>
                  </li>
                ))
              )}
            </ul>

            <div className="nw-craft-card">
              <h3 className="nw-craft-section-title">{copy.storyboard.auditHeading}</h3>
              {storyboardReport.findings.length === 0 ? (
                <p className="nw-craft-muted">{copy.storyboard.noAuditIssues}</p>
              ) : (
                <ul className="nw-craft-list">
                  {storyboardReport.findings.map((finding, fIdx) => (
                    <li
                      key={`${finding.kind}-${fIdx}`}
                      className={`nw-craft-card ${
                        finding.severity === "warn" ? "nw-craft-card--warn" : ""
                      }`}
                    >
                      <span className="nw-craft-badge">{finding.kind}</span>
                      <span>{finding.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {activeTab === "diagnostics" ? (
        <div className="nw-craft-panel" role="tabpanel">
          <div className="nw-craft-section-head">
            <h2 className="nw-craft-section-title">{diagCopy.reportTitle}</h2>
            <button
              type="button"
              className="nw-craft-btn nw-craft-btn--primary"
              onClick={handleExportDiagnostics}
            >
              {copy.diagnostics.exportReport}
            </button>
          </div>

          <div className="nw-craft-field-row">
            <label className="nw-craft-field">
              <span className="nw-craft-label">{copy.diagnostics.echoWindowLabel}</span>
              <input
                type="number"
                min={10}
                max={200}
                className="nw-craft-input"
                value={echoWindow}
                onChange={(e) => setEchoWindow(Math.max(10, Number(e.target.value) || 45))}
              />
            </label>
            <label className="nw-craft-field">
              <span className="nw-craft-label">{copy.diagnostics.ignoredTermsLabel}</span>
              <input
                type="text"
                className="nw-craft-input"
                value={ignoredTermsRaw}
                placeholder={copy.diagnostics.ignoredTermsPlaceholder}
                onChange={(e) => setIgnoredTermsRaw(e.target.value)}
              />
            </label>
          </div>

          <div className="nw-craft-stats-bar">
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.diagnostics.overallScoreLabel}</span>
              <span className="nw-craft-stat-value">{diagnosticsReport.overallScore} / 100</span>
              <progress
                className="nw-craft-progress"
                value={diagnosticsReport.overallScore}
                max={100}
              />
            </div>
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.diagnostics.rhythmLabel}</span>
              <span className="nw-craft-stat-value">{diagnosticsReport.rhythmScore}</span>
              <progress
                className="nw-craft-progress"
                value={diagnosticsReport.rhythmScore}
                max={100}
              />
            </div>
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.diagnostics.freshnessLabel}</span>
              <span className="nw-craft-stat-value">{diagnosticsReport.freshnessScore}</span>
              <progress
                className="nw-craft-progress"
                value={diagnosticsReport.freshnessScore}
                max={100}
              />
            </div>
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.diagnostics.economyLabel}</span>
              <span className="nw-craft-stat-value">{diagnosticsReport.economyScore}</span>
              <progress
                className="nw-craft-progress"
                value={diagnosticsReport.economyScore}
                max={100}
              />
            </div>
            <div className="nw-craft-stat">
              <span className="nw-craft-stat-label">{copy.diagnostics.dialogueLabel}</span>
              <span className="nw-craft-stat-value">
                {Math.round(diagnosticsReport.dialogueRatio * 100)}%
              </span>
              <progress
                className="nw-craft-progress"
                value={Math.round(diagnosticsReport.dialogueRatio * 100)}
                max={100}
              />
            </div>
          </div>

          <div className="nw-craft-grid-2">
            <div className="nw-craft-card">
              <h3 className="nw-craft-section-title">{copy.diagnostics.findingsHeading}</h3>
              {diagnosticsReport.findings.length === 0 ? (
                <p className="nw-craft-muted">{copy.diagnostics.emptyFindings}</p>
              ) : (
                <ul className="nw-craft-list">
                  {diagnosticsReport.findings.map((finding) => (
                    <li
                      key={finding.id}
                      className={`nw-craft-card ${
                        finding.severity === "high"
                          ? "nw-craft-card--error"
                          : finding.severity === "medium"
                            ? "nw-craft-card--warn"
                            : ""
                      }`}
                    >
                      <div className="nw-craft-section-head">
                        <span className="nw-craft-badge">
                          {diagCopy.categoryLabels[finding.category]} · P
                          {finding.paragraphIndex + 1}
                        </span>
                        <span
                          className={`nw-craft-badge ${
                            finding.severity === "high" ? "nw-craft-badge--high" : ""
                          }`}
                        >
                          {diagCopy.severityLabels[finding.severity]}
                        </span>
                      </div>
                      <p>{finding.message}</p>
                      <blockquote className="nw-craft-excerpt">{finding.excerpt}</blockquote>
                      <p className="nw-craft-muted">{finding.advice}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="nw-craft-card">
              <h3 className="nw-craft-section-title">{copy.diagnostics.echoesHeading}</h3>
              {diagnosticsReport.echoes.length === 0 ? (
                <p className="nw-craft-muted">{copy.diagnostics.emptyEchoes}</p>
              ) : (
                <ul className="nw-craft-list">
                  {diagnosticsReport.echoes.map((echo) => (
                    <li key={echo.id} className="nw-craft-card">
                      <div className="nw-craft-section-head">
                        <strong>{echo.term}</strong>
                        <span className="nw-craft-badge">
                          P{echo.firstParagraph + 1} - P{echo.secondParagraph + 1} (d=
                          {echo.distanceWords})
                        </span>
                      </div>
                      <p className="nw-craft-excerpt">{echo.excerpt}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {activeTab === "branches" ? (
        <div className="nw-craft-panel" role="tabpanel">
          <div className="nw-craft-field-row">
            <label className="nw-craft-field">
              <span className="nw-craft-label">{copy.branches.activeBranchLabel}</span>
              <select
                className="nw-craft-select"
                value={activeBranch.id}
                onChange={(e) => {
                  const nextWs = switchActiveBranch(branchWorkspace, e.target.value);
                  setBranchWorkspace(nextWs);
                  saveBranchWorkspace(nextWs);
                }}
              >
                {branchWorkspace.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.snapshots.length})
                  </option>
                ))}
              </select>
            </label>
            <label className="nw-craft-field">
              <span className="nw-craft-label">{copy.branches.forkBranchButton}</span>
              <input
                type="text"
                className="nw-craft-input"
                value={newBranchName}
                placeholder={copy.branches.newBranchPlaceholder}
                onChange={(e) => setNewBranchName(e.target.value)}
              />
            </label>
            <button type="button" className="nw-craft-btn" onClick={handleForkBranch}>
              {copy.branches.forkBranchButton}
            </button>
            <button
              type="button"
              className="nw-craft-btn nw-craft-btn--danger"
              onClick={handleDeleteActiveBranch}
              disabled={activeBranch.id === "branch-main"}
            >
              {copy.branches.deleteBranchButton}
            </button>
          </div>

          <div className="nw-craft-field-row">
            <label className="nw-craft-field">
              <span className="nw-craft-label">{copy.branches.commitSnapshotButton}</span>
              <input
                type="text"
                className="nw-craft-input"
                value={snapshotLabel}
                placeholder={copy.branches.snapshotLabelPlaceholder}
                onChange={(e) => setSnapshotLabel(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="nw-craft-btn nw-craft-btn--primary"
              onClick={handleCommitSnapshot}
            >
              {copy.branches.commitSnapshotButton}
            </button>
            <button
              type="button"
              className="nw-craft-btn"
              onClick={() =>
                triggerClientDownload(
                  `${workKey}-branches.json`,
                  exportBranchArchiveJson(branchWorkspace),
                  "application/json;charset=utf-8",
                )
              }
            >
              {copy.branches.exportArchiveButton}
            </button>
          </div>

          <div className="nw-craft-grid-2">
            <div className="nw-craft-card">
              <h3 className="nw-craft-section-title">{copy.branches.snapshotsHeading}</h3>
              <ul className="nw-craft-list">
                {[...activeBranch.snapshots].reverse().map((snap) => (
                  <li key={snap.id} className="nw-craft-card">
                    <div className="nw-craft-section-head">
                      <strong>{snap.label}</strong>
                      <span className="nw-craft-badge">
                        {snap.wordCount} · {snap.fingerprint.slice(0, 6)}
                      </span>
                    </div>
                    <div className="nw-craft-header-actions">
                      <button
                        type="button"
                        className="nw-craft-btn nw-craft-btn--sm"
                        onClick={() => setManuscript(snap.content)}
                      >
                        {copy.branches.restoreSnapshotButton}
                      </button>
                      <button
                        type="button"
                        className="nw-craft-btn nw-craft-btn--sm"
                        onClick={() => {
                          const nextWs = togglePinSnapshot(
                            branchWorkspace,
                            activeBranch.id,
                            snap.id,
                          );
                          setBranchWorkspace(nextWs);
                          saveBranchWorkspace(nextWs);
                        }}
                      >
                        {snap.pinned ? copy.branches.unpinButton : copy.branches.pinButton}
                      </button>
                      <button
                        type="button"
                        className="nw-craft-btn nw-craft-btn--sm nw-craft-btn--danger"
                        disabled={activeBranch.snapshots.length <= 1}
                        onClick={() => {
                          const nextWs = deleteSnapshot(
                            branchWorkspace,
                            activeBranch.id,
                            snap.id,
                          );
                          setBranchWorkspace(nextWs);
                          saveBranchWorkspace(nextWs);
                        }}
                      >
                        {copy.branches.deleteSnapshotButton}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="nw-craft-card">
              <div className="nw-craft-section-head">
                <h3 className="nw-craft-section-title">{copy.branches.diffHeading}</h3>
                <button
                  type="button"
                  className="nw-craft-btn nw-craft-btn--primary nw-craft-btn--sm"
                  disabled={selectedHunkIds.length === 0}
                  onClick={handleCherryPick}
                >
                  {copy.branches.cherryPickButton} ({selectedHunkIds.length})
                </button>
              </div>

              <div className="nw-craft-field-row">
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.branches.compareBaseLabel}</span>
                  <select
                    className="nw-craft-select"
                    value={compareBaseId}
                    onChange={(e) => setCompareBaseId(e.target.value)}
                  >
                    <option value="__live__">{copy.branches.currentBufferOption}</option>
                    {allSnapshots.map((item) => (
                      <option key={item.snapshot.id} value={item.snapshot.id}>
                        {item.branchName} / {item.snapshot.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.branches.compareTargetLabel}</span>
                  <select
                    className="nw-craft-select"
                    value={compareTargetId}
                    onChange={(e) => setCompareTargetId(e.target.value)}
                  >
                    <option value="__live__">{copy.branches.currentBufferOption}</option>
                    {allSnapshots.map((item) => (
                      <option key={item.snapshot.id} value={item.snapshot.id}>
                        {item.branchName} / {item.snapshot.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {diffResult.modifiedParagraphs === 0 &&
              diffResult.addedParagraphs === 0 &&
              diffResult.removedParagraphs === 0 ? (
                <p className="nw-craft-muted">{copy.branches.noChanges}</p>
              ) : (
                <ul className="nw-craft-list">
                  {diffResult.hunks
                    .filter((h) => h.kind !== "equal")
                    .map((hunk) => (
                      <li key={hunk.id} className="nw-craft-diff-hunk">
                        <div className="nw-craft-section-head">
                          <span className="nw-craft-badge">
                            {hunk.kind} ({hunk.wordDelta >= 0 ? `+${hunk.wordDelta}` : hunk.wordDelta})
                          </span>
                          <label className="nw-craft-checkbox-row">
                            <input
                              type="checkbox"
                              checked={selectedHunkIds.includes(hunk.id)}
                              onChange={() => handleToggleHunk(hunk.id)}
                            />
                            <span>{copy.branches.selectForCherryPick}</span>
                          </label>
                        </div>
                        <p>
                          {hunk.inlineSpans.map((span, sIdx) => (
                            <span
                              key={`${hunk.id}-${sIdx}`}
                              className={
                                span.kind === "added"
                                  ? "nw-craft-diff-span--added"
                                  : span.kind === "removed"
                                    ? "nw-craft-diff-span--removed"
                                    : undefined
                              }
                            >
                              {span.text}
                            </span>
                          ))}
                        </p>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {activeTab === "submissions" ? (
        <div className="nw-craft-panel" role="tabpanel">
          <div className="nw-craft-grid-2">
            <div className="nw-craft-card">
              <h3 className="nw-craft-section-title">{copy.submissions.profileHeading}</h3>
              <div className="nw-craft-field-row">
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.submissions.titleLabel}</span>
                  <input
                    type="text"
                    className="nw-craft-input"
                    value={profile.title}
                    onChange={(e) => setProfile({ ...profile, title: e.target.value })}
                  />
                </label>
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.submissions.subtitleLabel}</span>
                  <input
                    type="text"
                    className="nw-craft-input"
                    value={profile.subtitle ?? ""}
                    onChange={(e) => setProfile({ ...profile, subtitle: e.target.value })}
                  />
                </label>
              </div>
              <div className="nw-craft-field-row">
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.submissions.authorLegalNameLabel}</span>
                  <input
                    type="text"
                    className="nw-craft-input"
                    value={profile.authorLegalName}
                    onChange={(e) =>
                      setProfile({ ...profile, authorLegalName: e.target.value })
                    }
                  />
                </label>
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.submissions.emailLabel}</span>
                  <input
                    type="email"
                    className="nw-craft-input"
                    value={profile.email}
                    onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                  />
                </label>
              </div>
              <div className="nw-craft-field-row">
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.submissions.minWordsLabel}</span>
                  <input
                    type="number"
                    className="nw-craft-input"
                    value={profile.minWords ?? ""}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        minWords: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                  />
                </label>
                <label className="nw-craft-field">
                  <span className="nw-craft-label">{copy.submissions.maxWordsLabel}</span>
                  <input
                    type="number"
                    className="nw-craft-input"
                    value={profile.maxWords ?? ""}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        maxWords: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                  />
                </label>
              </div>
              <label className="nw-craft-field">
                <span className="nw-craft-label">{copy.submissions.rightsLabel}</span>
                <input
                  type="text"
                  className="nw-craft-input"
                  value={profile.rightsStatement}
                  onChange={(e) =>
                    setProfile({ ...profile, rightsStatement: e.target.value })
                  }
                />
              </label>
              <label className="nw-craft-checkbox-row">
                <input
                  type="checkbox"
                  checked={Boolean(profile.anonymousReview)}
                  onChange={(e) =>
                    setProfile({ ...profile, anonymousReview: e.target.checked })
                  }
                />
                <span>{copy.submissions.blindReviewLabel}</span>
              </label>
            </div>

            <div className="nw-craft-card">
              <h3 className="nw-craft-section-title">{copy.submissions.preflightHeading}</h3>
              <div
                className={`nw-craft-card ${
                  preflight.ready ? "nw-craft-card--ok" : "nw-craft-card--error"
                }`}
              >
                <strong>
                  {preflight.ready
                    ? copy.submissions.preflightReady
                    : copy.submissions.preflightBlocked}
                </strong>
                <span className="nw-craft-badge">
                  {preflight.score} / 100 · {preflight.exactWordCount}
                </span>
              </div>
              {preflight.issues.length > 0 ? (
                <ul className="nw-craft-list">
                  {preflight.issues.map((issue) => (
                    <li key={issue.id} className="nw-craft-card">
                      <span
                        className={`nw-craft-badge ${
                          issue.severity === "error" ? "nw-craft-badge--error" : ""
                        }`}
                      >
                        {issue.severity}
                      </span>
                      <span>{issue.message}</span>
                    </li>
                  ))}
                </ul>
              ) : null}

              <h3 className="nw-craft-section-title">{copy.submissions.compileHeading}</h3>
              <label className="nw-craft-field">
                <span className="nw-craft-label">{copy.submissions.formatLabel}</span>
                <select
                  className="nw-craft-select"
                  value={outputFormat}
                  onChange={(e) => setOutputFormat(e.target.value as SubmissionFormat)}
                >
                  {SUBMISSION_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {subCopy.formatLabels[fmt]}
                    </option>
                  ))}
                </select>
              </label>
              <div className="nw-craft-header-actions">
                <button
                  type="button"
                  className="nw-craft-btn nw-craft-btn--primary"
                  onClick={handleDownloadSubmission}
                >
                  {copy.submissions.downloadButton}
                </button>
                <button
                  type="button"
                  className="nw-craft-btn"
                  onClick={() => {
                    void handleCopySubmission();
                  }}
                >
                  {copy.submissions.copyBundleButton}
                </button>
              </div>
            </div>
          </div>

          <div className="nw-craft-card">
            <div className="nw-craft-section-head">
              <h3 className="nw-craft-section-title">{copy.submissions.trackerHeading}</h3>
              <button type="button" className="nw-craft-btn" onClick={handleExportLogCsv}>
                {copy.submissions.exportCsvButton}
              </button>
            </div>

            <div className="nw-craft-stats-bar">
              <div className="nw-craft-stat">
                <span className="nw-craft-stat-label">{copy.submissions.statsTotalLabel}</span>
                <span className="nw-craft-stat-value">{submissionStats.total}</span>
              </div>
              <div className="nw-craft-stat">
                <span className="nw-craft-stat-label">{copy.submissions.statsActiveLabel}</span>
                <span className="nw-craft-stat-value">{submissionStats.active}</span>
              </div>
              <div className="nw-craft-stat">
                <span className="nw-craft-stat-label">{copy.submissions.statsAcceptedLabel}</span>
                <span className="nw-craft-stat-value">{submissionStats.accepted}</span>
              </div>
              <div className="nw-craft-stat">
                <span className="nw-craft-stat-label">{copy.submissions.statsAvgDaysLabel}</span>
                <span className="nw-craft-stat-value">
                  {submissionStats.avgResponseDays ?? "-"}
                </span>
              </div>
            </div>

            {simultaneousConflicts.length > 0 ? (
              <ul className="nw-craft-list">
                {simultaneousConflicts.map((c) => (
                  <li key={`${c.entryIdA}-${c.entryIdB}`} className="nw-craft-card nw-craft-card--error">
                    <strong>{c.message}</strong>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="nw-craft-field-row">
              <label className="nw-craft-field">
                <span className="nw-craft-label">{copy.submissions.journalNameLabel}</span>
                <input
                  type="text"
                  className="nw-craft-input"
                  value={newJournalName}
                  placeholder={copy.submissions.journalNamePlaceholder}
                  onChange={(e) => setNewJournalName(e.target.value)}
                />
              </label>
              <label className="nw-craft-field">
                <span className="nw-craft-label">{copy.submissions.notesPlaceholder}</span>
                <input
                  type="text"
                  className="nw-craft-input"
                  value={newLogNotes}
                  onChange={(e) => setNewLogNotes(e.target.value)}
                />
              </label>
              <label className="nw-craft-checkbox-row">
                <input
                  type="checkbox"
                  checked={newSimultaneous}
                  onChange={(e) => setNewSimultaneous(e.target.checked)}
                />
                <span>{copy.submissions.simultaneousLabel}</span>
              </label>
              <button
                type="button"
                className="nw-craft-btn nw-craft-btn--primary"
                onClick={handleAddSubmissionLog}
              >
                {copy.submissions.addLogButton}
              </button>
            </div>

            {submissionLog.length === 0 ? (
              <p className="nw-craft-muted">{copy.submissions.emptyLog}</p>
            ) : (
              <ul className="nw-craft-list">
                {submissionLog.map((entry) => (
                  <li key={entry.id} className="nw-craft-card">
                    <div className="nw-craft-section-head">
                      <strong>
                        {entry.journalName} · {entry.workTitle}
                      </strong>
                      <div className="nw-craft-header-actions">
                        <select
                          className="nw-craft-select"
                          value={entry.status}
                          onChange={(e) =>
                            handleStatusChange(entry.id, e.target.value as SubmissionStatus)
                          }
                        >
                          {SUBMISSION_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {subCopy.statusLabels[st]}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="nw-craft-btn nw-craft-btn--sm nw-craft-btn--danger"
                          onClick={() => handleDeleteLogEntry(entry.id)}
                        >
                          {copy.submissions.removeLogButton}
                        </button>
                      </div>
                    </div>
                    <p className="nw-craft-muted">
                      {entry.submittedAt}
                      {entry.notes ? ` · ${entry.notes}` : ""}
                    </p>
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
