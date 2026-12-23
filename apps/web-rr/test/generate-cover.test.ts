import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  COVER_COLORS,
  COVER_PALETTES,
  readCssRootHexTokens,
  resolveCoverColorTable,
} from "../scripts/cover-palette.ts";
import { PALETTES } from "../scripts/generate-cover.ts";

const GENERATE_COVER_PATH = fileURLToPath(
  new URL("../scripts/generate-cover.ts", import.meta.url),
);
const GLOBALS_CSS_PATH = fileURLToPath(
  new URL("../../../packages/web-ui/src/styles/globals.css", import.meta.url),
);

test("generate-cover.ts contains zero scattered hex color literals", () => {
  const source = readFileSync(GENERATE_COVER_PATH, "utf8");
  const matches = source.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
  assert.deepEqual(matches, []);
});

test("cover palette brand colors stay synced with globals.css tokens", () => {
  const tokens = readCssRootHexTokens(GLOBALS_CSS_PATH);
  assert.equal(COVER_COLORS.oxblood, tokens["--red"]);
  assert.equal(COVER_COLORS.bonePaper, tokens["--on-image"]);
});

test("every palette preserves exact deterministic color order and normalized weights", () => {
  assert.deepEqual(PALETTES, COVER_PALETTES);
  assert.deepEqual(PALETTES.ember.colors, [
    "#D8541F",
    "#0F0D0C",
    "#8B1A10",
    "#E9A98F",
    "#F2EEE6",
    "#B13A12",
  ]);
  assert.deepEqual(PALETTES.oxblood.colors, [
    "#8B1A10",
    "#0F0D0C",
    "#D8541F",
    "#F2EEE6",
    "#E9A98F",
    "#5A0E08",
  ]);
  assert.deepEqual(PALETTES.bone.colors, [
    "#F2EEE6",
    "#0F0D0C",
    "#D8541F",
    "#E9A98F",
    "#8B1A10",
    "#CFC6B6",
  ]);
  assert.deepEqual(PALETTES.night.colors, [
    "#0F0D0C",
    "#D8541F",
    "#E9A98F",
    "#8B1A10",
    "#F2EEE6",
    "#2A1410",
  ]);

  for (const [name, def] of Object.entries(PALETTES)) {
    assert.equal(def.colors.length, def.weights.length, `${name} color/weight count mismatch`);
    const total = def.weights.reduce((sum, w) => sum + w, 0);
    assert.ok(Math.abs(total - 1) < 1e-9, `${name} weights must sum to 1 (got ${total})`);
  }
});

test("resolveCoverColorTable fails fast when required tokens are missing from CSS", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-cover-css-"));
  try {
    const missingTokenCss = join(dir, "globals.css");
    writeFileSync(missingTokenCss, ":root { --paper: #f0ebe1; }\n");
    assert.throws(() => resolveCoverColorTable(missingTokenCss), /Missing required CSS color token/);

    const noRootCss = join(dir, "no-root.css");
    writeFileSync(noRootCss, "body { color: black; }\n");
    assert.throws(() => resolveCoverColorTable(noRootCss), /Could not locate :root token block/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
