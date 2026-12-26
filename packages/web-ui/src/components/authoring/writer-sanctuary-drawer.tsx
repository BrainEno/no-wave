import { SANCTUARY_COPY } from '@/lib/creator-desk-copy.ts';
import {
  FONT_VOICE_OPTIONS,
  PAPER_MEASURE_OPTIONS,
  PAPER_TONE_OPTIONS,
  TYPE_SCALE_OPTIONS,
  type WriterDeskPrefs,
} from '@/lib/writer-desk-prefs.ts';
import type { OutlineHeading } from '@/lib/writing-outline.ts';
import {
  DAILY_GOAL_PRESETS,
  rhythmProgressPercent,
  type WritingRhythmState,
} from '@/lib/writing-rhythm.ts';

export interface WriterSanctuaryDrawerProps {
  readonly prefs: WriterDeskPrefs;
  readonly onPrefsChange: (next: WriterDeskPrefs) => void;
  readonly rhythm: WritingRhythmState;
  readonly onGoalChange: (goal: number) => void;
  readonly outline: readonly OutlineHeading[];
  readonly onJumpToHeading: (headingIndex: number) => void;
  readonly onClose: () => void;
}

/**
 * Quiet, tactile Sanctuary & Outline drawer: lets writers tailor paper tone
 * (宣纸 / 素白 / 暖灯 / 夜读), typeface voice, type scale, measure, optional
 * daily writing rhythm, and jump across chapters in long manuscripts.
 */
export function WriterSanctuaryDrawer({
  prefs,
  onPrefsChange,
  rhythm,
  onGoalChange,
  outline,
  onJumpToHeading,
  onClose,
}: WriterSanctuaryDrawerProps) {
  const percent = rhythmProgressPercent(rhythm);

  return (
    <section className="nw-trust-panel nw-sanctuary-drawer" aria-label={SANCTUARY_COPY.ariaSection}>
      <div className="nw-trust-panel-head">
        <div>
          <h3>{SANCTUARY_COPY.title}</h3>
          <p className="nw-m">{SANCTUARY_COPY.subtitle}</p>
        </div>
        <button type="button" className="nw-whisper-btn" onClick={onClose}>
          {SANCTUARY_COPY.closeDrawer}
        </button>
      </div>

      <div className="nw-sanctuary-grid">
        <div className="nw-sanctuary-col">
          <div className="nw-sanctuary-group">
            <span className="nw-sanctuary-label">{SANCTUARY_COPY.paperToneLabel}</span>
            <div className="nw-sanctuary-pills">
              {PAPER_TONE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="nw-sanctuary-pill"
                  data-tone-preview={opt.value}
                  aria-pressed={prefs.paperTone === opt.value}
                  title={opt.hint}
                  onClick={() => onPrefsChange({ ...prefs, paperTone: opt.value })}
                >
                  <i className="nw-tone-swatch" aria-hidden="true" />
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="nw-sanctuary-group">
            <span className="nw-sanctuary-label">{SANCTUARY_COPY.fontVoiceLabel}</span>
            <div className="nw-sanctuary-pills">
              {FONT_VOICE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="nw-sanctuary-pill"
                  aria-pressed={prefs.fontVoice === opt.value}
                  title={opt.hint}
                  onClick={() => onPrefsChange({ ...prefs, fontVoice: opt.value })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="nw-sanctuary-group">
            <span className="nw-sanctuary-label">{SANCTUARY_COPY.typeScaleLabel}</span>
            <div className="nw-sanctuary-pills">
              {TYPE_SCALE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="nw-sanctuary-pill"
                  aria-pressed={prefs.typeScale === opt.value}
                  title={opt.hint}
                  onClick={() => onPrefsChange({ ...prefs, typeScale: opt.value })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="nw-sanctuary-group">
            <span className="nw-sanctuary-label">{SANCTUARY_COPY.measureLabel}</span>
            <div className="nw-sanctuary-pills">
              {PAPER_MEASURE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="nw-sanctuary-pill"
                  aria-pressed={prefs.measure === opt.value}
                  title={opt.hint}
                  onClick={() => onPrefsChange({ ...prefs, measure: opt.value })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="nw-sanctuary-col">
          <div className="nw-sanctuary-card">
            <h4>{SANCTUARY_COPY.rhythmHeading}</h4>
            <p className="nw-m">{SANCTUARY_COPY.rhythmSubtitle}</p>
            <p className="nw-sanctuary-rhythm-stat">
              {SANCTUARY_COPY.rhythmSummary(rhythm.wordsWrittenToday, rhythm.dailyGoal)}
            </p>
            {percent !== null ? (
              <div
                className="nw-rhythm-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-label={SANCTUARY_COPY.rhythmHeading}
              >
                <span style={{ width: `${percent}%` }} />
              </div>
            ) : null}
            <div className="nw-sanctuary-pills">
              {DAILY_GOAL_PRESETS.map((goal) => (
                <button
                  key={goal}
                  type="button"
                  className="nw-sanctuary-pill"
                  aria-pressed={rhythm.dailyGoal === goal}
                  onClick={() => onGoalChange(goal)}
                >
                  {goal === 0
                    ? SANCTUARY_COPY.rhythmGoalOff
                    : SANCTUARY_COPY.rhythmGoalOption(goal)}
                </button>
              ))}
            </div>
          </div>

          <div className="nw-sanctuary-card">
            <h4>
              {SANCTUARY_COPY.outlineHeading}
              {outline.length > 0 ? <span className="nw-desk-count">{outline.length}</span> : null}
            </h4>
            {outline.length === 0 ? (
              <p className="nw-m">{SANCTUARY_COPY.outlineEmpty}</p>
            ) : (
              <ol className="nw-outline-list">
                {outline.map((item) => (
                  <li key={`${item.headingIndex}-${item.text}`} data-level={item.level}>
                    <button
                      type="button"
                      className="nw-outline-btn"
                      onClick={() => onJumpToHeading(item.headingIndex)}
                    >
                      <span>{item.text}</span>
                      <small>{SANCTUARY_COPY.outlineSectionWords(item.sectionWords)}</small>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
