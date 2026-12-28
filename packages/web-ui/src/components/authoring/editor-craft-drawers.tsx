import { useEffect, useRef, useState } from "react";
import {
  computeWritingGoalProgress,
  sanitizeWritingGoal,
  WRITING_GOAL_PRESETS,
} from "@/lib/editor-writing-goal.ts";
import { SHORTCUTS_SHEET_COPY, WRITING_GOAL_COPY } from "@/lib/creator-desk-copy.ts";

/**
 * Quiet, non-gamified per-draft word count goal drawer (#509).
 */
export function WritingGoalPanel({
  words,
  goal,
  onSetGoal,
  onClose,
}: {
  words: number;
  goal: number | null;
  onSetGoal(next: number | null): void;
  onClose(): void;
}) {
  const [customInput, setCustomInput] = useState(goal ? String(goal) : "");
  const [invalid, setInvalid] = useState(false);
  const progress = computeWritingGoalProgress(words, goal);
  const fillRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCustomInput(goal ? String(goal) : "");
    setInvalid(false);
  }, [goal]);

  useEffect(() => {
    if (fillRef.current && progress) {
      fillRef.current.style.setProperty("--nw-goal-pct", `${progress.percent}%`);
    }
  }, [progress]);

  function applyCustom() {
    const parsed = sanitizeWritingGoal(customInput);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onSetGoal(parsed);
  }

  return (
    <section
      className="nw-trust-panel nw-goal-panel"
      aria-label={WRITING_GOAL_COPY.ariaSection}
    >
      <div className="nw-trust-panel-head">
        <div>
          <h3 className="nw-trust-panel-title">{WRITING_GOAL_COPY.title}</h3>
          <p className="nw-trust-panel-sub">{WRITING_GOAL_COPY.subtitle}</p>
        </div>
        <button type="button" className="nw-whisper-btn" onClick={onClose}>
          {WRITING_GOAL_COPY.close}
        </button>
      </div>

      {progress ? (
        <div className="nw-goal-progress-wrap">
          <p className="nw-goal-summary">
            {WRITING_GOAL_COPY.progressSummary(
              progress.words,
              progress.goal,
              progress.percent,
              progress.remaining,
            )}
          </p>
          <div className="nw-goal-track" aria-hidden="true">
            <div
              ref={fillRef}
              className="nw-goal-fill"
              data-reached={progress.reached ? "true" : undefined}
            />
          </div>
        </div>
      ) : null}

      <div className="nw-goal-presets">
        {WRITING_GOAL_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className="nw-whisper-btn"
            aria-pressed={goal === preset}
            onClick={() => {
              setInvalid(false);
              setCustomInput(String(preset));
              onSetGoal(preset);
            }}
          >
            {WRITING_GOAL_COPY.presetLabel(preset)}
          </button>
        ))}
        {goal !== null ? (
          <button
            type="button"
            className="nw-whisper-btn"
            onClick={() => {
              setInvalid(false);
              setCustomInput("");
              onSetGoal(null);
            }}
          >
            {WRITING_GOAL_COPY.clear}
          </button>
        ) : null}
      </div>

      <div className="nw-goal-custom">
        <label className="nw-goal-custom-label">
          <span>{WRITING_GOAL_COPY.customLabel}</span>
          <input
            type="number"
            min={100}
            max={200000}
            step={100}
            value={customInput}
            placeholder={WRITING_GOAL_COPY.customPlaceholder}
            onChange={(event) => {
              setCustomInput(event.target.value);
              setInvalid(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyCustom();
              }
            }}
          />
        </label>
        <button type="button" className="nw-whisper-btn" onClick={applyCustom}>
          {WRITING_GOAL_COPY.apply}
        </button>
      </div>
      {invalid ? (
        <p className="nw-goal-error" role="alert">
          {WRITING_GOAL_COPY.invalidHint}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Accessible Keyboard & Markdown Shortcuts reference sheet (⌘/ or Ctrl+/) (#508).
 */
export function EditorShortcutsSheet({
  isMac,
  onClose,
}: {
  isMac: boolean;
  onClose(): void;
}) {
  const mod = isMac ? "⌘" : "Ctrl+";
  const shift = isMac ? "⇧" : "Shift+";

  return (
    <section
      className="nw-trust-panel nw-shortcuts-sheet"
      role="dialog"
      aria-label={SHORTCUTS_SHEET_COPY.ariaDialog}
    >
      <div className="nw-trust-panel-head">
        <div>
          <h3 className="nw-trust-panel-title">{SHORTCUTS_SHEET_COPY.title}</h3>
          <p className="nw-trust-panel-sub">{SHORTCUTS_SHEET_COPY.subtitle}</p>
        </div>
        <button type="button" className="nw-whisper-btn" onClick={onClose}>
          {SHORTCUTS_SHEET_COPY.close}
        </button>
      </div>

      <div className="nw-shortcuts-grid">
        <div className="nw-shortcuts-group">
          <h4>{SHORTCUTS_SHEET_COPY.deskGroup}</h4>
          <dl>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.save}</dt>
              <dd><kbd>{mod}S</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.focus}</dt>
              <dd><kbd>{mod}{shift}F</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.proof}</dt>
              <dd><kbd>{mod}{shift}P</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.help}</dt>
              <dd><kbd>{mod}/</kbd></dd>
            </div>
          </dl>
        </div>

        <div className="nw-shortcuts-group">
          <h4>{SHORTCUTS_SHEET_COPY.formatGroup}</h4>
          <dl>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.bold}</dt>
              <dd><kbd>{mod}B</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.italic}</dt>
              <dd><kbd>{mod}I</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.underline}</dt>
              <dd><kbd>{mod}U</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.undo}</dt>
              <dd><kbd>{mod}Z</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.redo}</dt>
              <dd><kbd>{mod}{shift}Z</kbd></dd>
            </div>
          </dl>
        </div>

        <div className="nw-shortcuts-group">
          <h4>{SHORTCUTS_SHEET_COPY.markdownGroup}</h4>
          <dl>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdH2}</dt>
              <dd><kbd>## </kbd> <kbd>### </kbd> <kbd>#### </kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdQuote}</dt>
              <dd><kbd>&gt; </kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdUl}</dt>
              <dd><kbd>- </kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdOl}</dt>
              <dd><kbd>1. </kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdCode}</dt>
              <dd><kbd>```</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdBold}</dt>
              <dd><kbd>**text**</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdItalic}</dt>
              <dd><kbd>*text*</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdInlineCode}</dt>
              <dd><kbd>`code`</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.mdStrike}</dt>
              <dd><kbd>~~text~~</kbd></dd>
            </div>
          </dl>
        </div>

        <div className="nw-shortcuts-group">
          <h4>{SHORTCUTS_SHEET_COPY.slashGroup}</h4>
          <dl>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.slashTrigger}</dt>
              <dd><kbd>/</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.slashFilter}</dt>
              <dd><kbd>/引文</kbd></dd>
            </div>
            <div>
              <dt>{SHORTCUTS_SHEET_COPY.rows.slashNav}</dt>
              <dd><kbd>↑↓</kbd> <kbd>Enter</kbd></dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}
