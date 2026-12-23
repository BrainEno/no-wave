import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Supply-chain guard for GitHub Actions workflows (issue #445).
 *
 * Every external `uses:` reference in `.github/workflows/*.yml` must be pinned
 * to an immutable 40-character lowercase hexadecimal commit SHA and carry a
 * readable `# vX` (or `# <version>`) comment so Dependabot and human reviewers
 * can verify both immutability and intent.
 */

const WORKFLOWS_DIR = fileURLToPath(
  new URL("../.github/workflows", import.meta.url),
);
const USES_LINE = /^\s*(?:-\s*)?uses:\s*(.+?)\s*$/;
const PINNED_REF = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}\s+#\s+\S+/;
const LOCAL_ACTION = /^\.\//;

export function findUnpinnedWorkflowUses(workflowsDir: string): string[] {
  const violations: string[] = [];
  const files = readdirSync(workflowsDir)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort();

  for (const file of files) {
    const lines = readFileSync(join(workflowsDir, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/^\s*#/.test(line)) return;
      const match = line.match(USES_LINE);
      if (!match) return;
      const spec = match[1]!;
      if (LOCAL_ACTION.test(spec)) return;
      if (!PINNED_REF.test(spec)) {
        violations.push(`${file}:${index + 1}: unpinned action "${spec}"`);
      }
    });
  }
  return violations;
}

test("all GitHub Actions workflows pin external actions to 40-char commit SHAs with version comments", () => {
  const violations = findUnpinnedWorkflowUses(WORKFLOWS_DIR);
  assert.deepEqual(
    violations,
    [],
    `Found unpinned GitHub Actions references:\n${violations.join("\n")}`,
  );
});

test("dependabot is configured to maintain github-actions pins", () => {
  const dependabotPath = fileURLToPath(
    new URL("../.github/dependabot.yml", import.meta.url),
  );
  const content = readFileSync(dependabotPath, "utf8");
  assert.match(content, /package-ecosystem:\s*["']?github-actions["']?/);
});
