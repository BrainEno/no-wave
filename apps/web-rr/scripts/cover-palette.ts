/**
 * Single centralized color-token table for the deterministic cover generator (issue #481).
 *
 * Canonical brand tokens (`--red`, `--on-image`) are read directly from
 * `packages/web-ui/src/styles/globals.css` at load time so cover art cannot
 * drift silently from the site's design system. Print-specific pigment shades
 * (matte vermilion, deep carbon ink, highlight tint, and shadow tones) are
 * recorded once in `COVER_SHADE_SPECS` with explicit provenance to their parent
 * CSS tokens to preserve deterministic cover reproducibility.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_GLOBALS_CSS_PATH = fileURLToPath(
  new URL("../../../packages/web-ui/src/styles/globals.css", import.meta.url),
);

export type Palette = "ember" | "oxblood" | "bone" | "night";

export type PaletteDefinition = {
  /** 第 0 色为底色；第 4 色（cream）用于画框线。 */
  colors: readonly string[];
  /** 各色作为色块出现的权重，与 colors 一一对应。 */
  weights: readonly number[];
};

export type CoverColorTable = Readonly<{
  /** Direct from `globals.css` `--red` (seal / oxblood red). */
  oxblood: string;
  /** Direct from `globals.css` `--on-image` (warm bone paper on dark media). */
  bonePaper: string;
  /** Print vermilion calibrated from `globals.css` `--or` (`#e2481b`) for matte cover fields. */
  vermilion: string;
  /** Deep carbon ink calibrated from `globals.css` `--ink` (`#141211`) for high-contrast cover ink. */
  deepInk: string;
  /** Warm peach highlight tint derived from `globals.css` `--or` mixed toward `--on-image`. */
  warmHighlight: string;
  /** Burnt vermilion shadow derived from `globals.css` `--or` darkened toward `--red`. */
  burntVermilion: string;
  /** Deep oxblood shadow derived from `globals.css` `--red` darkened for depth. */
  deepOxblood: string;
  /** Stone paper shadow derived from `globals.css` `--paper-2` (`#e7e0d2`) darkened for bone covers. */
  stoneShadow: string;
  /** Ember umber shadow derived from `globals.css` `--ink` + `--red` for night covers. */
  emberUmber: string;
}>;

/**
 * Calibrated print shades paired with their parent token in `globals.css`.
 * Centralized here (never scattered across palette definitions) to preserve
 * reproducible cover output while maintaining clear design-token provenance.
 */
export const COVER_SHADE_SPECS = Object.freeze({
  vermilion: { hex: "#D8541F", sourceToken: "--or" },
  deepInk: { hex: "#0F0D0C", sourceToken: "--ink" },
  warmHighlight: { hex: "#E9A98F", sourceToken: "--or" },
  burntVermilion: { hex: "#B13A12", sourceToken: "--or" },
  deepOxblood: { hex: "#5A0E08", sourceToken: "--red" },
  stoneShadow: { hex: "#CFC6B6", sourceToken: "--paper-2" },
  emberUmber: { hex: "#2A1410", sourceToken: "--ink" },
} as const);

/** Extracts `:root { ... }` custom-property hex declarations from `globals.css`. */
export function readCssRootHexTokens(
  globalsCssPath: string = DEFAULT_GLOBALS_CSS_PATH,
): Readonly<Record<string, string>> {
  const css = readFileSync(globalsCssPath, "utf8");
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootMatch) {
    throw new Error(`Could not locate :root token block in ${globalsCssPath}`);
  }
  const block = rootMatch[1]!;
  const tokens: Record<string, string> = {};
  const declPattern = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\b/g;
  for (const match of block.matchAll(declPattern)) {
    tokens[match[1]!] = match[2]!.toUpperCase();
  }
  return Object.freeze(tokens);
}

function requireToken(
  tokens: Readonly<Record<string, string>>,
  name: string,
  globalsCssPath: string,
): string {
  const value = tokens[name];
  if (!value) {
    throw new Error(`Missing required CSS color token ${name} in ${globalsCssPath}`);
  }
  return value;
}

/** Resolves the cover color table by combining live `globals.css` tokens with calibrated print shades. */
export function resolveCoverColorTable(
  globalsCssPath: string = DEFAULT_GLOBALS_CSS_PATH,
): CoverColorTable {
  const rootTokens = readCssRootHexTokens(globalsCssPath);
  // Verify every referenced parent token still exists in globals.css.
  for (const spec of Object.values(COVER_SHADE_SPECS)) {
    requireToken(rootTokens, spec.sourceToken, globalsCssPath);
  }
  return Object.freeze({
    oxblood: requireToken(rootTokens, "--red", globalsCssPath),
    bonePaper: requireToken(rootTokens, "--on-image", globalsCssPath),
    vermilion: COVER_SHADE_SPECS.vermilion.hex,
    deepInk: COVER_SHADE_SPECS.deepInk.hex,
    warmHighlight: COVER_SHADE_SPECS.warmHighlight.hex,
    burntVermilion: COVER_SHADE_SPECS.burntVermilion.hex,
    deepOxblood: COVER_SHADE_SPECS.deepOxblood.hex,
    stoneShadow: COVER_SHADE_SPECS.stoneShadow.hex,
    emberUmber: COVER_SHADE_SPECS.emberUmber.hex,
  });
}

export const COVER_COLORS: CoverColorTable = resolveCoverColorTable();

export function buildCoverPalettes(
  c: CoverColorTable = COVER_COLORS,
): Readonly<Record<Palette, PaletteDefinition>> {
  return Object.freeze({
    ember: {
      colors: [c.vermilion, c.deepInk, c.oxblood, c.warmHighlight, c.bonePaper, c.burntVermilion],
      weights: [0.28, 0.22, 0.18, 0.12, 0.08, 0.12],
    },
    oxblood: {
      colors: [c.oxblood, c.deepInk, c.vermilion, c.bonePaper, c.warmHighlight, c.deepOxblood],
      weights: [0.3, 0.25, 0.15, 0.08, 0.1, 0.12],
    },
    bone: {
      colors: [c.bonePaper, c.deepInk, c.vermilion, c.warmHighlight, c.oxblood, c.stoneShadow],
      weights: [0.3, 0.2, 0.2, 0.1, 0.08, 0.12],
    },
    night: {
      colors: [c.deepInk, c.vermilion, c.warmHighlight, c.oxblood, c.bonePaper, c.emberUmber],
      weights: [0.35, 0.2, 0.12, 0.12, 0.06, 0.15],
    },
  });
}

export const COVER_PALETTES: Readonly<Record<Palette, PaletteDefinition>> = buildCoverPalettes();
