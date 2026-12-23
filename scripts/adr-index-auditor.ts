/**
 * ADR Index & Numbering Uniqueness Auditor (#482).
 *
 * Audits `docs/architecture/decisions/` to guarantee:
 *   1. Every ADR file follows `NNNN-kebab-slug.md` naming.
 *   2. Zero duplicate ADR numbers (preserving permanent citation uniqueness).
 *   3. Every ADR file on disk is linked from `docs/architecture/decisions/README.md`.
 *   4. Zero dangling ADR links in `docs/architecture/decisions/README.md`.
 */

import fs from "node:fs";
import path from "node:path";

export type AdrAuditReport = Readonly<{
  decisionsDir: string;
  totalAdrs: number;
  duplicateNumbers: readonly string[];
  unindexedFiles: readonly string[];
  danglingIndexLinks: readonly string[];
  invalidFilenames: readonly string[];
  passed: boolean;
}>;

const ADR_FILENAME_RE = /^(\d{4})-[a-z0-9][a-z0-9-]*\.md$/;
const ADR_LINK_RE = /\[[^\]]+\]\(\.?\/?(\d{4}-[^)\s#]+\.md)(?:#[^)\s]*)?\)/g;

export function extractFirstHeading(markdown: string): string {
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("# ")) {
      return trimmed.slice(2).trim();
    }
  }
  return "";
}

export function extractIndexedAdrFilenames(readmeContent: string): Set<string> {
  const indexed = new Set<string>();
  ADR_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ADR_LINK_RE.exec(readmeContent)) !== null) {
    if (match[1]) {
      indexed.add(match[1]);
    }
  }
  return indexed;
}

export function auditAdrDirectory(decisionsDir: string): AdrAuditReport {
  const entries = fs.existsSync(decisionsDir)
    ? fs.readdirSync(decisionsDir, { withFileTypes: true })
    : [];

  const mdFiles = entries
    .filter(
      (e) => e.isFile() && e.name.endsWith(".md") && e.name !== "README.md",
    )
    .map((e) => e.name)
    .sort();

  const invalidFilenames: string[] = [];
  const numberCounts = new Map<string, number>();
  const validFiles = new Set<string>();

  for (const filename of mdFiles) {
    const match = filename.match(ADR_FILENAME_RE);
    if (!match) {
      invalidFilenames.push(filename);
      continue;
    }
    const num = match[1]!;
    numberCounts.set(num, (numberCounts.get(num) ?? 0) + 1);
    validFiles.add(filename);
  }

  const duplicateNumbers = Array.from(numberCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([num]) => num)
    .sort();

  const readmePath = path.join(decisionsDir, "README.md");
  const readmeContent = fs.existsSync(readmePath)
    ? fs.readFileSync(readmePath, "utf8")
    : "";
  const indexed = extractIndexedAdrFilenames(readmeContent);

  const unindexedFiles = Array.from(validFiles)
    .filter((file) => !indexed.has(file))
    .sort();

  const danglingIndexLinks = Array.from(indexed)
    .filter((file) => !validFiles.has(file))
    .sort();

  const passed =
    invalidFilenames.length === 0 &&
    duplicateNumbers.length === 0 &&
    unindexedFiles.length === 0 &&
    danglingIndexLinks.length === 0;

  return Object.freeze({
    decisionsDir,
    totalAdrs: validFiles.size,
    duplicateNumbers: Object.freeze(duplicateNumbers),
    unindexedFiles: Object.freeze(unindexedFiles),
    danglingIndexLinks: Object.freeze(danglingIndexLinks),
    invalidFilenames: Object.freeze(invalidFilenames),
    passed,
  });
}

export function formatAdrAuditSummary(report: AdrAuditReport): string {
  return [
    `ADR audit (${report.totalAdrs} ADRs): ${report.passed ? "PASS" : "FAIL"}`,
    `  - duplicateNumbers: ${report.duplicateNumbers.join(", ") || "none"}`,
    `  - invalidFilenames: ${report.invalidFilenames.join(", ") || "none"}`,
    `  - unindexedFiles: ${report.unindexedFiles.join(", ") || "none"}`,
    `  - danglingIndexLinks: ${report.danglingIndexLinks.join(", ") || "none"}`,
  ].join("\n");
}
