/**
 * Documentation Health & Governance Gate (#482).
 *
 * Enforces deterministic documentation hygiene invariants:
 *   1. `README.md` and `README.zh-CN.md` stay concise (<= 250 lines) and act
 *      as focused entry points rather than duplicated runbooks.
 *   2. `docs/README.md` opens with a role-based reading path covering all
 *      three tracks (Owner / New Agent / Operations).
 *   3. Zero broken relative internal Markdown links across `README.md`,
 *      `README.zh-CN.md`, and active `docs/**\/*.md` files.
 *   4. Every active non-ADR document under `docs/` declares a `Status:` header.
 */

import fs from "node:fs";
import path from "node:path";

export type BrokenLinkFinding = Readonly<{
  sourceFile: string;
  line: number;
  target: string;
  resolvedPath: string;
}>;

export type ReadmeBudgetCheck = Readonly<{
  file: string;
  lineCount: number;
  maxLines: number;
  passed: boolean;
}>;

export type DocsHealthReport = Readonly<{
  repoRoot: string;
  checkedFiles: number;
  readmeChecks: readonly ReadmeBudgetCheck[];
  roleTracksPresent: Readonly<{
    owner: boolean;
    newAgent: boolean;
    operations: boolean;
    allPresent: boolean;
  }>;
  brokenLinks: readonly BrokenLinkFinding[];
  missingStatusHeaders: readonly string[];
  passed: boolean;
}>;

export const DEFAULT_MAX_README_LINES = 250;

const MARKDOWN_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

export function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push("");
      continue;
    }
    out.push(inFence ? "" : line);
  }

  return out.join("\n");
}

export function extractRelativeLinks(
  markdown: string,
): Array<{ line: number; target: string }> {
  const cleaned = stripFencedCodeBlocks(markdown);
  const lines = cleaned.split(/\r?\n/);
  const results: Array<{ line: number; target: string }> = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineText = lines[idx] ?? "";
    MARKDOWN_LINK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MARKDOWN_LINK_RE.exec(lineText)) !== null) {
      const rawTarget = (match[1] ?? "").trim();
      if (
        !rawTarget ||
        rawTarget.startsWith("#") ||
        rawTarget.startsWith("http://") ||
        rawTarget.startsWith("https://") ||
        rawTarget.startsWith("mailto:") ||
        rawTarget.startsWith("tel:") ||
        rawTarget.startsWith("data:")
      ) {
        continue;
      }
      const withoutAnchor = rawTarget.split("#")[0]?.split("?")[0] ?? "";
      if (!withoutAnchor) continue;
      results.push({ line: idx + 1, target: withoutAnchor });
    }
  }

  return results;
}

export function collectMarkdownFiles(
  rootDir: string,
  excludeDirNames: ReadonlySet<string> = new Set([
    "node_modules",
    ".git",
    "archive",
  ]),
): string[] {
  const files: string[] = [];

  function walk(dir: string) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (excludeDirNames.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        files.push(path.join(dir, entry.name));
      }
    }
  }

  walk(rootDir);
  files.sort();
  return files;
}

export function hasStatusHeader(markdown: string): boolean {
  const topLines = markdown.split(/\r?\n/).slice(0, 15);
  return topLines.some((line) =>
    /^Status:\s*(active|done|archived|superseded)/i.test(line.trim()),
  );
}

export function checkDocsRoleTracks(docsReadmeContent: string): Readonly<{
  owner: boolean;
  newAgent: boolean;
  operations: boolean;
  allPresent: boolean;
}> {
  const topWindow = docsReadmeContent.split(/\r?\n/).slice(0, 60).join("\n");
  const owner = /(Owner|项目负责人|Product Owner)/i.test(topWindow);
  const newAgent = /(New Agent|新接入|新 Agent|Contributor)/i.test(topWindow);
  const operations = /(Operations|运维|Ops)/i.test(topWindow);
  return Object.freeze({
    owner,
    newAgent,
    operations,
    allPresent: owner && newAgent && operations,
  });
}

export function auditDocsHealth(
  repoRoot: string,
  options: { maxReadmeLines?: number } = {},
): DocsHealthReport {
  const maxLines = options.maxReadmeLines ?? DEFAULT_MAX_README_LINES;
  const readmeFiles = ["README.md", "README.zh-CN.md"];
  const readmeChecks: ReadmeBudgetCheck[] = [];

  for (const rel of readmeFiles) {
    const abs = path.join(repoRoot, rel);
    const content = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
    const lineCount = content ? content.split(/\r?\n/).length : 0;
    readmeChecks.push(
      Object.freeze({
        file: rel,
        lineCount,
        maxLines,
        passed: lineCount > 0 && lineCount <= maxLines,
      }),
    );
  }

  const docsReadmeAbs = path.join(repoRoot, "docs", "README.md");
  const docsReadmeContent = fs.existsSync(docsReadmeAbs)
    ? fs.readFileSync(docsReadmeAbs, "utf8")
    : "";
  const roleTracksPresent = checkDocsRoleTracks(docsReadmeContent);

  const docsDir = path.join(repoRoot, "docs");
  const activeDocs = collectMarkdownFiles(docsDir);
  const allToCheck = [
    ...readmeFiles
      .map((r) => path.join(repoRoot, r))
      .filter((p) => fs.existsSync(p)),
    ...activeDocs,
  ];

  const brokenLinks: BrokenLinkFinding[] = [];
  const missingStatusHeaders: string[] = [];

  for (const absFile of allToCheck) {
    const relSource = path.relative(repoRoot, absFile);
    const content = fs.readFileSync(absFile, "utf8");

    // Check internal links
    for (const link of extractRelativeLinks(content)) {
      const resolved = path.resolve(path.dirname(absFile), link.target);
      if (!fs.existsSync(resolved)) {
        brokenLinks.push(
          Object.freeze({
            sourceFile: relSource,
            line: link.line,
            target: link.target,
            resolvedPath: path.relative(repoRoot, resolved),
          }),
        );
      }
    }

    // Check Status header on active docs (excluding READMEs and ADR records)
    const isUnderDocs = relSource.startsWith(`docs${path.sep}`);
    const isAdr = relSource.includes(`${path.sep}decisions${path.sep}`);
    const isDocsReadme = relSource === path.join("docs", "README.md");
    if (isUnderDocs && !isAdr && !isDocsReadme && !hasStatusHeader(content)) {
      missingStatusHeaders.push(relSource);
    }
  }

  const passed =
    readmeChecks.every((c) => c.passed) &&
    roleTracksPresent.allPresent &&
    brokenLinks.length === 0 &&
    missingStatusHeaders.length === 0;

  return Object.freeze({
    repoRoot,
    checkedFiles: allToCheck.length,
    readmeChecks: Object.freeze(readmeChecks),
    roleTracksPresent,
    brokenLinks: Object.freeze(brokenLinks),
    missingStatusHeaders: Object.freeze(missingStatusHeaders),
    passed,
  });
}

export function formatDocsHealthSummary(report: DocsHealthReport): string {
  const lines: string[] = [
    `Docs health audit (${report.checkedFiles} files): ${report.passed ? "PASS" : "FAIL"}`,
    ...report.readmeChecks.map(
      (r) =>
        `  - ${r.file}: ${r.lineCount}/${r.maxLines} lines (${r.passed ? "OK" : "OVER BUDGET"})`,
    ),
    `  - docs/README.md 3-track role path: owner=${report.roleTracksPresent.owner}, newAgent=${report.roleTracksPresent.newAgent}, operations=${report.roleTracksPresent.operations}`,
    `  - Broken internal links: ${report.brokenLinks.length}`,
    `  - Missing Status headers: ${report.missingStatusHeaders.length}`,
  ];

  for (const broken of report.brokenLinks.slice(0, 15)) {
    lines.push(
      `    * ${broken.sourceFile}:${broken.line} -> ${broken.target} (missing ${broken.resolvedPath})`,
    );
  }
  for (const missing of report.missingStatusHeaders.slice(0, 15)) {
    lines.push(`    * missing Status header: ${missing}`);
  }

  return lines.join("\n");
}
