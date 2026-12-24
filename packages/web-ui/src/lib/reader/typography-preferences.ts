import type { Locale } from "../content.ts";

export type LineHeightPreset = "compact" | "editorial" | "relaxed";
export type MeasurePreset = "narrow" | "book" | "wide";
export type TypefacePreset = "serif" | "sans";
export type PaperTone = "default" | "sepia";

export interface TypographyPreferences {
  readonly lineHeight: LineHeightPreset;
  readonly measure: MeasurePreset;
  readonly typeface: TypefacePreset;
  readonly paperTone: PaperTone;
  readonly focusMode: boolean;
}

export const TYPOGRAPHY_STORAGE_KEY = "nw-reader-typography:v1";

export const LINE_HEIGHT_PRESETS: readonly LineHeightPreset[] = ["compact", "editorial", "relaxed"];
export const MEASURE_PRESETS: readonly MeasurePreset[] = ["narrow", "book", "wide"];
export const TYPEFACE_PRESETS: readonly TypefacePreset[] = ["serif", "sans"];
export const PAPER_TONES: readonly PaperTone[] = ["default", "sepia"];

export const DEFAULT_TYPOGRAPHY_PREFERENCES: TypographyPreferences = Object.freeze({
  lineHeight: "editorial",
  measure: "book",
  typeface: "serif",
  paperTone: "default",
  focusMode: false,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickFrom<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function parseTypographyPreferences(raw: unknown): TypographyPreferences {
  if (!isRecord(raw)) return { ...DEFAULT_TYPOGRAPHY_PREFERENCES };
  return {
    lineHeight: pickFrom(raw.lineHeight, LINE_HEIGHT_PRESETS, DEFAULT_TYPOGRAPHY_PREFERENCES.lineHeight),
    measure: pickFrom(raw.measure, MEASURE_PRESETS, DEFAULT_TYPOGRAPHY_PREFERENCES.measure),
    typeface: pickFrom(raw.typeface, TYPEFACE_PRESETS, DEFAULT_TYPOGRAPHY_PREFERENCES.typeface),
    paperTone: pickFrom(raw.paperTone, PAPER_TONES, DEFAULT_TYPOGRAPHY_PREFERENCES.paperTone),
    focusMode: typeof raw.focusMode === "boolean" ? raw.focusMode : false,
  };
}

export function serializeTypographyPreferences(prefs: TypographyPreferences): string {
  // Never persist transient focusMode across full page reloads so users are never
  // surprised by hidden navigation chrome on their next visit.
  return JSON.stringify({
    version: 1,
    lineHeight: prefs.lineHeight,
    measure: prefs.measure,
    typeface: prefs.typeface,
    paperTone: prefs.paperTone,
  });
}

export function readBrowserStorage(
  host: { readonly localStorage?: Storage } | null | undefined =
    typeof window !== "undefined" ? window : null,
): Pick<Storage, "getItem" | "setItem"> | null {
  if (!host) return null;
  try {
    return host.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadTypographyPreferences(
  storage: Pick<Storage, "getItem"> | null | undefined,
): TypographyPreferences {
  if (!storage) return { ...DEFAULT_TYPOGRAPHY_PREFERENCES };
  try {
    const raw = storage.getItem(TYPOGRAPHY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TYPOGRAPHY_PREFERENCES };
    return parseTypographyPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TYPOGRAPHY_PREFERENCES };
  }
}

export function saveTypographyPreferences(
  storage: Pick<Storage, "setItem"> | null | undefined,
  prefs: TypographyPreferences,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(TYPOGRAPHY_STORAGE_KEY, serializeTypographyPreferences(prefs));
    return true;
  } catch {
    return false;
  }
}

export function isDefaultTypographyPreferences(prefs: TypographyPreferences): boolean {
  return (
    prefs.lineHeight === DEFAULT_TYPOGRAPHY_PREFERENCES.lineHeight &&
    prefs.measure === DEFAULT_TYPOGRAPHY_PREFERENCES.measure &&
    prefs.typeface === DEFAULT_TYPOGRAPHY_PREFERENCES.typeface &&
    prefs.paperTone === DEFAULT_TYPOGRAPHY_PREFERENCES.paperTone &&
    !prefs.focusMode
  );
}

export interface TypographyCssVariables {
  readonly "--nw-rd-lh": string;
  readonly "--nw-rd-measure": string;
  readonly "--nw-rd-font": string;
}

const ZH_LINE_HEIGHT: Readonly<Record<LineHeightPreset, string>> = {
  compact: "1.78",
  editorial: "2.0",
  relaxed: "2.28",
};

const EN_LINE_HEIGHT: Readonly<Record<LineHeightPreset, string>> = {
  compact: "1.55",
  editorial: "1.75",
  relaxed: "2.0",
};

const MEASURE_VALUES: Readonly<Record<MeasurePreset, string>> = {
  narrow: "29em",
  book: "35em",
  wide: "42em",
};

export function typographyCssVariables(
  prefs: Pick<TypographyPreferences, "lineHeight" | "measure" | "typeface">,
  locale: Locale,
): TypographyCssVariables {
  const lhTable = locale === "en" ? EN_LINE_HEIGHT : ZH_LINE_HEIGHT;
  return {
    "--nw-rd-lh": lhTable[prefs.lineHeight],
    "--nw-rd-measure": MEASURE_VALUES[prefs.measure],
    "--nw-rd-font": prefs.typeface === "sans" ? "var(--f-body)" : "var(--f-zh)",
  };
}

export interface RemainingReadEstimate {
  readonly status: "reading" | "almost-done" | "finished";
  readonly minutes: number;
  readonly percent: number;
}

/**
 * Computes remaining reading time from total estimated minutes and scroll fraction [0, 1].
 */
export function estimateRemainingReading(
  totalMinutes: number,
  scrollFraction: number,
): RemainingReadEstimate {
  const safeTotal = Number.isFinite(totalMinutes) && totalMinutes > 0 ? totalMinutes : 1;
  const clamped = Number.isFinite(scrollFraction)
    ? Math.max(0, Math.min(1, scrollFraction))
    : 0;
  const percent = Math.round(clamped * 100);
  if (percent >= 98) {
    return { status: "finished", minutes: 0, percent: 100 };
  }
  const rawRemaining = safeTotal * (1 - clamped);
  if (rawRemaining < 0.75) {
    return { status: "almost-done", minutes: 1, percent };
  }
  return {
    status: "reading",
    minutes: Math.max(1, Math.ceil(rawRemaining)),
    percent,
  };
}
