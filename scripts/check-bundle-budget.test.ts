import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  checkBundleBudget,
  DEFAULT_BUNDLE_BUDGET,
} from "./check-bundle-budget.ts";

test("checkBundleBudget passes when root only dynamically imports scroll plugins and chunks are within budget", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-bundle-ok-"));
  try {
    writeFileSync(
      join(dir, "root-ABC123.js"),
      "export function load(){return Promise.all([import('./gsap-1.js'),import('./ScrollSmoother-2.js'),import('./ScrollTrigger-3.js')]);}\n",
    );
    writeFileSync(
      join(dir, "entry.client-DEF456.js"),
      "export function hydrate(){return true;}\n",
    );
    writeFileSync(
      join(dir, "ScrollSmoother-XYZ789.js"),
      "export class ScrollSmoother {} export class ScrollTrigger {}\n",
    );

    const report = checkBundleBudget(dir);
    assert.equal(report.ok, true);
    assert.deepEqual(report.violations, []);
    assert.equal(report.root?.file, "root-ABC123.js");
    assert.equal(report.entryClient?.file, "entry.client-DEF456.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkBundleBudget fails when ScrollSmoother or ScrollTrigger is statically imported or inlined into root-*.js", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-bundle-leak-"));
  try {
    writeFileSync(
      join(dir, "root-LEAK.js"),
      'import { ScrollSmoother } from "./ScrollSmoother-XYZ.js"; const attr = "pin-spacer"; export { ScrollSmoother, attr };',
    );
    writeFileSync(join(dir, "entry.client-OK.js"), "export {};");

    const report = checkBundleBudget(dir);
    assert.equal(report.ok, false);
    assert.equal(report.violations.length, 2);
    assert.match(report.violations[0]!, /ScrollSmoother/);
    assert.match(report.violations[1]!, /pin-spacer/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkBundleBudget fails when root or entry.client exceeds gzip byte budget", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-bundle-over-"));
  try {
    // High-entropy string that will not compress below 64 bytes.
    const payload = Array.from(
      { length: 200 },
      (_, i) => `v${i}=${(i * 2654435761) >>> 0};`,
    ).join("");
    writeFileSync(join(dir, "root-BIG.js"), payload);
    writeFileSync(join(dir, "entry.client-BIG.js"), payload);

    const report = checkBundleBudget(dir, {
      ...DEFAULT_BUNDLE_BUDGET,
      maxRootGzipBytes: 64,
      maxEntryClientGzipBytes: 64,
    });
    assert.equal(report.ok, false);
    assert.equal(report.violations.length, 2);
    assert.match(report.violations[0]!, /Root chunk/);
    assert.match(report.violations[1]!, /Entry chunk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkBundleBudget reports missing root or entry.client chunks", () => {
  const dir = mkdtempSync(join(tmpdir(), "nw-bundle-empty-"));
  try {
    const report = checkBundleBudget(dir);
    assert.equal(report.ok, false);
    assert.equal(report.violations.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
