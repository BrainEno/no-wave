import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  auditDocsHealth,
  checkDocsRoleTracks,
  extractRelativeLinks,
  formatDocsHealthSummary,
  hasStatusHeader,
} from "./check-docs-health.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

test("extractRelativeLinks ignores external URLs, anchors, and fenced code blocks", () => {
  const sample = [
    "See [local](docs/README.md#top) and [ext](https://example.com).",
    "```md",
    "[fake](does-not-exist.md)",
    "```",
    "Also [mail](mailto:hi@example.com) and [guide](./guide.md?raw=1).",
  ].join("\n");

  const links = extractRelativeLinks(sample);
  assert.deepEqual(links, [
    { line: 1, target: "docs/README.md" },
    { line: 5, target: "./guide.md" },
  ]);
});

test("hasStatusHeader and checkDocsRoleTracks validate document governance rules", () => {
  assert.equal(hasStatusHeader("# Title\n\nStatus: active\n\nBody"), true);
  assert.equal(hasStatusHeader("# Title\n\nNo status header here"), false);

  const goodTracks = checkDocsRoleTracks(
    "# Docs\n\n## Role-Based Reading Path\n- Owner\n- New Agent\n- Operations\n",
  );
  assert.equal(goodTracks.allPresent, true);

  const missingOps = checkDocsRoleTracks("# Docs\n- Owner\n- New Agent\n");
  assert.equal(missingOps.allPresent, false);
  assert.equal(missingOps.operations, false);
});

test("auditDocsHealth detects broken links and oversized README in a temp fixture", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-docs-health-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "README.md"),
      `${"# No Wave\n".repeat(260)}[broken](docs/missing.md)\n`,
    );
    fs.writeFileSync(path.join(tmpDir, "README.zh-CN.md"), "# 无浪潮\n");
    fs.writeFileSync(
      path.join(tmpDir, "docs", "README.md"),
      "# Docs\n- Owner\n- New Agent\n- Operations\n",
    );

    const report = auditDocsHealth(tmpDir);
    assert.equal(report.passed, false);
    assert.equal(report.readmeChecks[0]?.passed, false);
    assert.equal(report.brokenLinks.length, 1);
    assert.match(formatDocsHealthSummary(report), /OVER BUDGET/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("live repository passes docs health gate (#482)", () => {
  const report = auditDocsHealth(REPO_ROOT);
  assert.equal(report.passed, true, formatDocsHealthSummary(report));
});
