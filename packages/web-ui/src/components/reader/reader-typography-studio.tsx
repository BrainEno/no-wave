import { useEffect, useId, useState } from "react";
import type { Locale } from "@/lib/content.ts";
import { readerStudioCopy } from "@/lib/reader/reader-studio-copy.ts";
import {
  DEFAULT_TYPOGRAPHY_PREFERENCES,
  LINE_HEIGHT_PRESETS,
  MEASURE_PRESETS,
  PAPER_TONES,
  TYPEFACE_PRESETS,
  estimateRemainingReading,
  isDefaultTypographyPreferences,
  loadTypographyPreferences,
  readBrowserStorage,
  saveTypographyPreferences,
  typographyCssVariables,
  type TypographyPreferences,
} from "@/lib/reader/typography-preferences.ts";

export interface ReaderTypographyStudioProps {
  readonly locale: Locale;
  readonly totalMinutes: number;
}

export function ReaderTypographyStudio({ locale, totalMinutes }: ReaderTypographyStudioProps) {
  const copy = readerStudioCopy(locale).typography;
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<TypographyPreferences>(DEFAULT_TYPOGRAPHY_PREFERENCES);
  const [hydrated, setHydrated] = useState(false);
  const [scrollFraction, setScrollFraction] = useState(0);
  const [statusMessage, setStatusMessage] = useState("");

  useEffect(() => {
    setPrefs(loadTypographyPreferences(readBrowserStorage()));
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    saveTypographyPreferences(readBrowserStorage(), prefs);

    const vars = typographyCssVariables(prefs, locale);
    const root = document.documentElement;
    const readerMain = document.querySelector<HTMLElement>(".nw-reader");
    const hasCustomLayout =
      prefs.lineHeight !== DEFAULT_TYPOGRAPHY_PREFERENCES.lineHeight ||
      prefs.measure !== DEFAULT_TYPOGRAPHY_PREFERENCES.measure ||
      prefs.typeface !== DEFAULT_TYPOGRAPHY_PREFERENCES.typeface;

    if (readerMain) {
      if (hasCustomLayout) {
        readerMain.style.setProperty("--nw-rd-lh", vars["--nw-rd-lh"]);
        readerMain.style.setProperty("--nw-rd-measure", vars["--nw-rd-measure"]);
        readerMain.style.setProperty("--nw-rd-font", vars["--nw-rd-font"]);
        readerMain.setAttribute("data-reader-typography", "custom");
      } else {
        readerMain.style.removeProperty("--nw-rd-lh");
        readerMain.style.removeProperty("--nw-rd-measure");
        readerMain.style.removeProperty("--nw-rd-font");
        readerMain.removeAttribute("data-reader-typography");
      }
    }

    if (prefs.paperTone === "sepia") {
      root.setAttribute("data-reader-tone", "sepia");
    } else {
      root.removeAttribute("data-reader-tone");
    }

    if (prefs.focusMode) {
      root.setAttribute("data-reader-focus", "true");
    } else {
      root.removeAttribute("data-reader-focus");
    }
  }, [hydrated, locale, prefs]);

  useEffect(() => {
    return () => {
      const root = document.documentElement;
      root.removeAttribute("data-reader-tone");
      root.removeAttribute("data-reader-focus");
      const readerMain = document.querySelector<HTMLElement>(".nw-reader");
      if (readerMain) {
        readerMain.style.removeProperty("--nw-rd-lh");
        readerMain.style.removeProperty("--nw-rd-measure");
        readerMain.style.removeProperty("--nw-rd-font");
        readerMain.removeAttribute("data-reader-typography");
      }
    };
  }, []);

  useEffect(() => {
    if (!prefs.focusMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPrefs((current) => ({ ...current, focusMode: false }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [prefs.focusMode]);

  useEffect(() => {
    let raf = 0;
    const measureScroll = () => {
      raf = 0;
      const article = document.getElementById("nw-article");
      if (!article) return;
      const rect = article.getBoundingClientRect();
      const viewport = window.innerHeight || 800;
      const scrollable = Math.max(1, rect.height - viewport * 0.5);
      const passed = Math.max(0, -rect.top + viewport * 0.15);
      setScrollFraction(Math.max(0, Math.min(1, passed / scrollable)));
    };
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(measureScroll);
    };
    measureScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const remaining = estimateRemainingReading(totalMinutes, scrollFraction);
  const remainingText = remaining.status === "finished"
    ? copy.finished
    : remaining.status === "almost-done"
    ? copy.almostDone
    : copy.remaining(remaining.minutes);

  const isDefault = isDefaultTypographyPreferences(prefs);

  function updatePref<K extends keyof TypographyPreferences>(key: K, value: TypographyPreferences[K]) {
    setStatusMessage("");
    setPrefs((current) => ({ ...current, [key]: value }));
  }

  function resetDefaults() {
    setPrefs({ ...DEFAULT_TYPOGRAPHY_PREFERENCES });
    setStatusMessage(copy.resetDone);
  }

  return (
    <div className="nw-typo-studio" data-reader-studio="typography">
      <div className="nw-typo-bar">
        <button
          type="button"
          className="nw-typo-trigger"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <span>{copy.toggleLabel}</span>
        </button>
        <button
          type="button"
          className="nw-typo-focus-btn"
          aria-pressed={prefs.focusMode}
          onClick={() => updatePref("focusMode", !prefs.focusMode)}
        >
          {prefs.focusMode ? copy.focusActive : copy.focusLabel}
        </button>
        <span className="nw-m nw-typo-remaining" aria-live="off">
          {remainingText}
        </span>
      </div>

      {prefs.focusMode ? (
        <button
          type="button"
          className="nw-typo-focus-exit"
          onClick={() => updatePref("focusMode", false)}
        >
          {copy.focusExit}
        </button>
      ) : null}

      {open ? (
        <section
          id={panelId}
          className="nw-typo-panel"
          aria-label={copy.panelTitle}
        >
          <div className="nw-typo-panel-head">
            <div>
              <h2 className="nw-typo-title">{copy.panelTitle}</h2>
              <p className="nw-m nw-typo-lead">{copy.panelLead}</p>
            </div>
            <button
              type="button"
              className="nw-typo-reset"
              disabled={isDefault}
              onClick={resetDefaults}
            >
              {copy.resetLabel}
            </button>
          </div>

          <div className="nw-typo-grid">
            <div className="nw-typo-group" role="group" aria-label={copy.lineHeightLabel}>
              <span className="nw-typo-label">{copy.lineHeightLabel}</span>
              <div className="nw-typo-choices">
                {LINE_HEIGHT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="nw-typo-chip"
                    aria-pressed={prefs.lineHeight === preset}
                    onClick={() => updatePref("lineHeight", preset)}
                  >
                    {copy.lineHeights[preset]}
                  </button>
                ))}
              </div>
            </div>

            <div className="nw-typo-group" role="group" aria-label={copy.measureLabel}>
              <span className="nw-typo-label">{copy.measureLabel}</span>
              <div className="nw-typo-choices">
                {MEASURE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="nw-typo-chip"
                    aria-pressed={prefs.measure === preset}
                    onClick={() => updatePref("measure", preset)}
                  >
                    {copy.measures[preset]}
                  </button>
                ))}
              </div>
            </div>

            <div className="nw-typo-group" role="group" aria-label={copy.typefaceLabel}>
              <span className="nw-typo-label">{copy.typefaceLabel}</span>
              <div className="nw-typo-choices">
                {TYPEFACE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="nw-typo-chip"
                    aria-pressed={prefs.typeface === preset}
                    onClick={() => updatePref("typeface", preset)}
                  >
                    {copy.typefaces[preset]}
                  </button>
                ))}
              </div>
            </div>

            <div className="nw-typo-group" role="group" aria-label={copy.paperToneLabel}>
              <span className="nw-typo-label">{copy.paperToneLabel}</span>
              <div className="nw-typo-choices">
                {PAPER_TONES.map((tone) => (
                  <button
                    key={tone}
                    type="button"
                    className="nw-typo-chip"
                    aria-pressed={prefs.paperTone === tone}
                    onClick={() => updatePref("paperTone", tone)}
                  >
                    {copy.paperTones[tone]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <p className="nw-m nw-typo-hint">{copy.focusShortcutHint}</p>
          {statusMessage ? (
            <p className="nw-m nw-typo-status" role="status">
              {statusMessage}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
