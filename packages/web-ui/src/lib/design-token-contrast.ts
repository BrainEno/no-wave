/**
 * WCAG 2.1 color contrast & v3 "铅字与朱印" palette auditor (#361 & #284).
 *
 * Computes relative luminance and contrast ratios for light and dark themes
 * declared in `packages/web-ui/src/styles/globals.css`, verifying that body
 * copy, muted metadata, and small accent labels meet AA contrast floors.
 */

export type RgbColor = Readonly<{
  r: number;
  g: number;
  b: number;
}>;

export type ThemeMode = "light" | "dark";

export type ContrastTargetLevel = "AA_NORMAL" | "AA_LARGE" | "AAA_NORMAL";

export type PaletteContrastSpec = Readonly<{
  id: string;
  theme: ThemeMode;
  foregroundToken: string;
  foregroundHex: string;
  backgroundToken: string;
  backgroundHex: string;
  level: ContrastTargetLevel;
  usage: string;
}>;

export type PaletteContrastResult = Readonly<{
  spec: PaletteContrastSpec;
  ratio: number;
  requiredRatio: number;
  passed: boolean;
}>;

export type PaletteAuditReport = Readonly<{
  totalPairs: number;
  passedPairs: number;
  failedPairs: number;
  allPassed: boolean;
  results: readonly PaletteContrastResult[];
}>;

export const CONTRAST_THRESHOLDS: Readonly<Record<ContrastTargetLevel, number>> =
  Object.freeze({
    AA_LARGE: 3.0,
    AA_NORMAL: 4.5,
    AAA_NORMAL: 7.0,
  });

/**
 * Exact hex values from `packages/web-ui/src/styles/globals.css` v3 palette.
 */
export const V3_PALETTE_HEX = Object.freeze({
  light: Object.freeze({
    "--paper": "#f0ebe1",
    "--paper-2": "#e7e0d2",
    "--ink": "#141211",
    "--or": "#e2481b",
    "--red": "#8b1a10",
    "--t2": "#5d564d",
    "--accent-text": "#8b1a10",
    "--on-image": "#f2eee6",
    "--rail": "#141211",
  }),
  dark: Object.freeze({
    "--paper": "#121010",
    "--paper-2": "#1c1917",
    "--ink": "#efe9de",
    "--or": "#e2481b",
    "--red": "#f27457",
    "--t2": "#b0a89b",
    "--accent-text": "#e2481b",
    "--on-image": "#f2eee6",
    "--rail": "#141211",
  }),
});

export const CORE_V3_CONTRAST_SPECS: readonly PaletteContrastSpec[] =
  Object.freeze([
    {
      id: "light-body-on-paper",
      theme: "light",
      foregroundToken: "--ink",
      foregroundHex: V3_PALETTE_HEX.light["--ink"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.light["--paper"],
      level: "AAA_NORMAL",
      usage: "Primary Chinese/English body text on light paper",
    },
    {
      id: "light-body-on-paper-2",
      theme: "light",
      foregroundToken: "--ink",
      foregroundHex: V3_PALETTE_HEX.light["--ink"],
      backgroundToken: "--paper-2",
      backgroundHex: V3_PALETTE_HEX.light["--paper-2"],
      level: "AAA_NORMAL",
      usage: "Card and panel body text on secondary paper",
    },
    {
      id: "light-muted-on-paper",
      theme: "light",
      foregroundToken: "--t2",
      foregroundHex: V3_PALETTE_HEX.light["--t2"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.light["--paper"],
      level: "AA_NORMAL",
      usage: "Metadata, timestamps, and secondary captions on light paper",
    },
    {
      id: "light-accent-text-on-paper",
      theme: "light",
      foregroundToken: "--accent-text",
      foregroundHex: V3_PALETTE_HEX.light["--accent-text"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.light["--paper"],
      level: "AA_NORMAL",
      usage: "Small accent links/errors on light paper (uses --red, not --or)",
    },
    {
      id: "light-vermilion-large-on-paper",
      theme: "light",
      foregroundToken: "--or",
      foregroundHex: V3_PALETTE_HEX.light["--or"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.light["--paper"],
      level: "AA_LARGE",
      usage: "Large display highlights and seal accents on light paper",
    },
    {
      id: "dark-body-on-paper",
      theme: "dark",
      foregroundToken: "--ink",
      foregroundHex: V3_PALETTE_HEX.dark["--ink"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.dark["--paper"],
      level: "AAA_NORMAL",
      usage: "Primary body text on dark paper",
    },
    {
      id: "dark-muted-on-paper",
      theme: "dark",
      foregroundToken: "--t2",
      foregroundHex: V3_PALETTE_HEX.dark["--t2"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.dark["--paper"],
      level: "AA_NORMAL",
      usage: "Secondary metadata on dark paper",
    },
    {
      id: "dark-accent-text-on-paper",
      theme: "dark",
      foregroundToken: "--accent-text",
      foregroundHex: V3_PALETTE_HEX.dark["--accent-text"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.dark["--paper"],
      level: "AA_NORMAL",
      usage: "Small accent text on dark paper (switches back to --or)",
    },
    {
      id: "dark-error-on-paper",
      theme: "dark",
      foregroundToken: "--red",
      foregroundHex: V3_PALETTE_HEX.dark["--red"],
      backgroundToken: "--paper",
      backgroundHex: V3_PALETTE_HEX.dark["--paper"],
      level: "AA_NORMAL",
      usage: "Error notices and validation alerts on dark paper",
    },
    {
      id: "dark-error-on-paper-2",
      theme: "dark",
      foregroundToken: "--red",
      foregroundHex: V3_PALETTE_HEX.dark["--red"],
      backgroundToken: "--paper-2",
      backgroundHex: V3_PALETTE_HEX.dark["--paper-2"],
      level: "AA_NORMAL",
      usage: "Error notices on dark surface panels",
    },
    {
      id: "rail-text-on-rail",
      theme: "dark",
      foregroundToken: "--on-image",
      foregroundHex: V3_PALETTE_HEX.dark["--on-image"],
      backgroundToken: "--rail",
      backgroundHex: V3_PALETTE_HEX.dark["--rail"],
      level: "AAA_NORMAL",
      usage: "Fixed vertical navigation rail label",
    },
  ]);

export function parseHexColor(hex: string): RgbColor {
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return Object.freeze({
      r: Number.parseInt(cleaned[0]! + cleaned[0]!, 16),
      g: Number.parseInt(cleaned[1]! + cleaned[1]!, 16),
      b: Number.parseInt(cleaned[2]! + cleaned[2]!, 16),
    });
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return Object.freeze({
      r: Number.parseInt(cleaned.slice(0, 2), 16),
      g: Number.parseInt(cleaned.slice(2, 4), 16),
      b: Number.parseInt(cleaned.slice(4, 6), 16),
    });
  }
  throw new Error(`Invalid hex color: "${hex}"`);
}

function linearizeChannel(channel8Bit: number): number {
  const srgb = channel8Bit / 255;
  return srgb <= 0.03928
    ? srgb / 12.92
    : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(rgb: RgbColor): number {
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  );
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(parseHexColor(hexA));
  const lumB = relativeLuminance(parseHexColor(hexB));
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  const raw = (lighter + 0.05) / (darker + 0.05);
  return Math.round(raw * 100) / 100;
}

export function evaluateContrastSpec(
  spec: PaletteContrastSpec,
): PaletteContrastResult {
  const ratio = contrastRatio(spec.foregroundHex, spec.backgroundHex);
  const requiredRatio = CONTRAST_THRESHOLDS[spec.level];
  return Object.freeze({
    spec,
    ratio,
    requiredRatio,
    passed: ratio >= requiredRatio,
  });
}

export function auditV3PaletteContrast(
  specs: readonly PaletteContrastSpec[] = CORE_V3_CONTRAST_SPECS,
): PaletteAuditReport {
  const results = specs.map(evaluateContrastSpec);
  const passedPairs = results.filter((r) => r.passed).length;

  return Object.freeze({
    totalPairs: results.length,
    passedPairs,
    failedPairs: results.length - passedPairs,
    allPassed: passedPairs === results.length,
    results: Object.freeze(results),
  });
}
