import assert from "node:assert/strict";
import test from "node:test";
import {
  CORE_V3_CONTRAST_SPECS,
  V3_PALETTE_HEX,
  auditV3PaletteContrast,
  contrastRatio,
  parseHexColor,
} from "./design-token-contrast.ts";

test("parseHexColor parses 3-digit and 6-digit hex values and rejects invalid inputs", () => {
  assert.deepEqual(parseHexColor("#fff"), { r: 255, g: 255, b: 255 });
  assert.deepEqual(parseHexColor("#141211"), { r: 20, g: 18, b: 17 });
  assert.throws(() => parseHexColor("not-a-color"), /Invalid hex color/);
});

test("contrastRatio matches WCAG reference bounds for black/white and light vermilion", () => {
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(contrastRatio("#ffffff", "#ffffff"), 1);

  // Confirms the globals.css design note: vermilion (#e2481b) on light paper (#f0ebe1)
  // is ~3.4:1 (AA_LARGE only), which is why small accent text uses --red (#8b1a10).
  const vermilionOnPaper = contrastRatio(
    V3_PALETTE_HEX.light["--or"],
    V3_PALETTE_HEX.light["--paper"],
  );
  assert.ok(vermilionOnPaper >= 3.0 && vermilionOnPaper < 4.5);

  const redOnPaper = contrastRatio(
    V3_PALETTE_HEX.light["--red"],
    V3_PALETTE_HEX.light["--paper"],
  );
  assert.ok(redOnPaper >= 4.5);
});

test("all core v3 light and dark palette token pairs pass their WCAG contrast targets", () => {
  const report = auditV3PaletteContrast(CORE_V3_CONTRAST_SPECS);
  assert.equal(report.totalPairs, CORE_V3_CONTRAST_SPECS.length);
  assert.equal(
    report.allPassed,
    true,
    `Failed contrast pairs: ${JSON.stringify(
      report.results
        .filter((r) => !r.passed)
        .map((r) => ({
          id: r.spec.id,
          ratio: r.ratio,
          required: r.requiredRatio,
        })),
    )}`,
  );
});
