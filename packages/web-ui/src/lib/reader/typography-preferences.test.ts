import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_TYPOGRAPHY_PREFERENCES,
  TYPOGRAPHY_STORAGE_KEY,
  estimateRemainingReading,
  isDefaultTypographyPreferences,
  loadTypographyPreferences,
  parseTypographyPreferences,
  readBrowserStorage,
  saveTypographyPreferences,
  serializeTypographyPreferences,
  typographyCssVariables,
} from "./typography-preferences.ts";

function createMemoryStorage(): Pick<Storage, "getItem" | "setItem"> & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("typography-preferences", () => {
  it("parses valid preferences and falls back to defaults for unknown or malformed values", () => {
    assert.deepEqual(parseTypographyPreferences(null), DEFAULT_TYPOGRAPHY_PREFERENCES);
    assert.deepEqual(parseTypographyPreferences("bad"), DEFAULT_TYPOGRAPHY_PREFERENCES);
    assert.deepEqual(
      parseTypographyPreferences({
        lineHeight: "relaxed",
        measure: "narrow",
        typeface: "sans",
        paperTone: "sepia",
        focusMode: true,
      }),
      {
        lineHeight: "relaxed",
        measure: "narrow",
        typeface: "sans",
        paperTone: "sepia",
        focusMode: true,
      },
    );
    assert.deepEqual(
      parseTypographyPreferences({
        lineHeight: "huge",
        measure: 999,
        typeface: "comic",
        paperTone: "neon",
        focusMode: "yes",
      }),
      DEFAULT_TYPOGRAPHY_PREFERENCES,
    );
  });

  it("never persists transient focusMode when serializing to storage", () => {
    const serialized = serializeTypographyPreferences({
      lineHeight: "compact",
      measure: "wide",
      typeface: "sans",
      paperTone: "sepia",
      focusMode: true,
    });
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    assert.equal(parsed.focusMode, undefined);
    assert.equal(parsed.lineHeight, "compact");
    assert.equal(parsed.paperTone, "sepia");
  });

  it("round-trips through storage and handles throwing storage safely", () => {
    const storage = createMemoryStorage();
    assert.equal(
      saveTypographyPreferences(storage, {
        lineHeight: "relaxed",
        measure: "narrow",
        typeface: "serif",
        paperTone: "sepia",
        focusMode: true,
      }),
      true,
    );
    assert.ok(storage.store.has(TYPOGRAPHY_STORAGE_KEY));

    const loaded = loadTypographyPreferences(storage);
    assert.deepEqual(loaded, {
      lineHeight: "relaxed",
      measure: "narrow",
      typeface: "serif",
      paperTone: "sepia",
      focusMode: false,
    });

    const brokenStorage = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      },
    };
    assert.deepEqual(loadTypographyPreferences(brokenStorage), DEFAULT_TYPOGRAPHY_PREFERENCES);
    assert.equal(saveTypographyPreferences(brokenStorage, DEFAULT_TYPOGRAPHY_PREFERENCES), false);

    const deniedHost = Object.defineProperty({}, "localStorage", {
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    }) as { readonly localStorage?: Storage };
    const safeStorage = readBrowserStorage(deniedHost);
    assert.equal(safeStorage, null);
    assert.deepEqual(loadTypographyPreferences(safeStorage), DEFAULT_TYPOGRAPHY_PREFERENCES);
    assert.equal(saveTypographyPreferences(safeStorage, DEFAULT_TYPOGRAPHY_PREFERENCES), false);
  });

  it("detects default preferences accurately", () => {
    assert.equal(isDefaultTypographyPreferences(DEFAULT_TYPOGRAPHY_PREFERENCES), true);
    assert.equal(
      isDefaultTypographyPreferences({ ...DEFAULT_TYPOGRAPHY_PREFERENCES, paperTone: "sepia" }),
      false,
    );
    assert.equal(
      isDefaultTypographyPreferences({ ...DEFAULT_TYPOGRAPHY_PREFERENCES, focusMode: true }),
      false,
    );
  });

  it("maps presets to locale-appropriate CSS custom properties", () => {
    assert.deepEqual(
      typographyCssVariables({ lineHeight: "editorial", measure: "book", typeface: "serif" }, "zh-CN"),
      {
        "--nw-rd-lh": "2.0",
        "--nw-rd-measure": "35em",
        "--nw-rd-font": "var(--f-zh)",
      },
    );
    assert.deepEqual(
      typographyCssVariables({ lineHeight: "relaxed", measure: "wide", typeface: "sans" }, "en"),
      {
        "--nw-rd-lh": "2.0",
        "--nw-rd-measure": "42em",
        "--nw-rd-font": "var(--f-body)",
      },
    );
  });

  it("estimates remaining reading time across start, middle, almost-done, and finished scroll states", () => {
    assert.deepEqual(estimateRemainingReading(10, 0), { status: "reading", minutes: 10, percent: 0 });
    assert.deepEqual(estimateRemainingReading(10, 0.5), { status: "reading", minutes: 5, percent: 50 });
    assert.deepEqual(estimateRemainingReading(10, 0.95), { status: "almost-done", minutes: 1, percent: 95 });
    assert.deepEqual(estimateRemainingReading(10, 0.99), { status: "finished", minutes: 0, percent: 100 });
    assert.deepEqual(estimateRemainingReading(Number.NaN, -5), { status: "reading", minutes: 1, percent: 0 });
  });
});
