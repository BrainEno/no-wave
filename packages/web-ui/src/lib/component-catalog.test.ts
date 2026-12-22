import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  ALL_DESIGN_TOKENS,
  COMPONENT_CATALOG_ENTRIES,
  DEV_GALLERY_COPY,
  GALLERY_VIEWPORTS,
  extractCssCustomProperties,
  filterCatalogEntries,
} from "./component-catalog.ts";

test("every registered design token in component-catalog exists in globals.css", () => {
  const globalsPath = resolve(import.meta.dirname, "../styles/globals.css");
  const cssText = readFileSync(globalsPath, "utf8");
  const declared = extractCssCustomProperties(cssText);

  const missing: string[] = [];
  for (const token of ALL_DESIGN_TOKENS) {
    if (!declared.has(token.name)) {
      missing.push(token.name);
    }
  }
  assert.deepEqual(missing, [], `Unregistered tokens missing from globals.css: ${missing.join(", ")}`);
});

test("catalog entries have unique IDs, complete bilingual metadata, and non-empty states", () => {
  const seen = new Set<string>();
  for (const entry of COMPONENT_CATALOG_ENTRIES) {
    assert.equal(seen.has(entry.id), false, `Duplicate catalog id: ${entry.id}`);
    seen.add(entry.id);
    assert.ok(entry.title["zh-CN"].trim().length > 0);
    assert.ok(entry.title.en.trim().length > 0);
    assert.ok(entry.summary["zh-CN"].trim().length > 0);
    assert.ok(entry.summary.en.trim().length > 0);
    assert.ok(entry.a11yContract["zh-CN"].trim().length > 0);
    assert.ok(entry.a11yContract.en.trim().length > 0);
    assert.ok(entry.states.length > 0);
  }

  assert.equal(GALLERY_VIEWPORTS.length, 4);
  assert.ok(DEV_GALLERY_COPY["zh-CN"].heading.length > 0);
  assert.ok(DEV_GALLERY_COPY.en.heading.length > 0);
});

test("filterCatalogEntries filters cleanly by category and bilingual search query", () => {
  const moderationOnly = filterCatalogEntries(COMPONENT_CATALOG_ENTRIES, "moderation", "");
  assert.equal(moderationOnly.length, 3);
  assert.ok(moderationOnly.every((e) => e.category === "moderation"));

  const zhQuery = filterCatalogEntries(COMPONENT_CATALOG_ENTRIES, "all", "申诉");
  assert.equal(zhQuery.length, 2);
  assert.ok(zhQuery.some((e) => e.id === "moderation-decisions-panel"));

  const enQuery = filterCatalogEntries(COMPONENT_CATALOG_ENTRIES, "all", "recovery");
  assert.equal(enQuery.length, 1);
  assert.equal(enQuery[0].id, "authoring-recovery-banner");

  const none = filterCatalogEntries(COMPONENT_CATALOG_ENTRIES, "editorial", "moderation");
  assert.equal(none.length, 0);
});
