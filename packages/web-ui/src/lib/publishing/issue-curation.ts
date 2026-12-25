/**
 * Literary Issue & Anthology Curation Engine.
 *
 * Models curated literary issues, chapbooks, and bilingual monographs with
 * section taxonomy, ISBN-10 / ISBN-13 / ISSN checksum validation, bilingual
 * parity audits, contributor indexing, JSON-LD PublicationIssue metadata,
 * BibTeX bibliography records, and Markdown colophon/TOC generation.
 */

import type { Locale } from "../content.ts";

export type LiterarySectionKind =
  | "preface"
  | "essay"
  | "fiction"
  | "poetry"
  | "criticism"
  | "translation"
  | "dossier"
  | "interview";

export interface IssueContributor {
  readonly username: string;
  readonly displayName: string;
  readonly role: "author" | "translator" | "editor" | "illustrator";
  readonly bio?: string;
}

export interface IssueEntryInput {
  readonly id: string;
  readonly workId?: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly standfirst?: string;
  readonly locale: Locale;
  readonly section: LiterarySectionKind;
  readonly contributors: readonly IssueContributor[];
  readonly publishedAt?: string;
  readonly wordCount: number;
  readonly readingMinutes?: number;
  readonly tags?: readonly string[];
  readonly paragraphs: readonly string[];
  readonly footnotes?: readonly { readonly id: string; readonly text: string }[];
  readonly epigraph?: { readonly quote: string; readonly attribution?: string };
}

export interface LiteraryIssueDraft {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly volumeNumber: number;
  readonly issueNumber: number;
  readonly publicationDate: string; // YYYY-MM-DD
  readonly locale: Locale;
  readonly publisherName: string;
  readonly siteOrigin: string;
  readonly issn?: string;
  readonly isbn?: string;
  readonly license?: string;
  readonly editorialNote?: string;
  readonly colophonNote?: string;
  readonly editors: readonly IssueContributor[];
  readonly entries: readonly IssueEntryInput[];
}

export interface IdentifierValidationResult {
  readonly kind: "isbn-10" | "isbn-13" | "issn" | "unknown";
  readonly normalized: string;
  readonly valid: boolean;
  readonly reason?: string;
}

export interface IssueAuditFinding {
  readonly code:
    | "EMPTY_ISSUE"
    | "DUPLICATE_ENTRY_ID"
    | "DUPLICATE_SLUG"
    | "INVALID_VOLUME_OR_ISSUE"
    | "INVALID_PUBLICATION_DATE"
    | "INVALID_ISBN"
    | "INVALID_ISSN"
    | "MISSING_EDITORIAL_NOTE"
    | "MISSING_CONTRIBUTOR"
    | "LOCALE_MISMATCH"
    | "EMPTY_BODY"
    | "SECTION_IMBALANCE";
  readonly severity: "error" | "warning" | "info";
  readonly entryId?: string;
  readonly detail: string;
}

export interface IssueSectionGroup {
  readonly section: LiterarySectionKind;
  readonly entries: readonly IssueEntryInput[];
  readonly totalWords: number;
  readonly totalMinutes: number;
  readonly shareRatio: number;
}

export interface IssueAuditReport {
  readonly readyToPublish: boolean;
  readonly readinessScore: number; // 0..100
  readonly entryCount: number;
  readonly totalWords: number;
  readonly totalReadingMinutes: number;
  readonly contributorCount: number;
  readonly sections: readonly IssueSectionGroup[];
  readonly bilingualCoverage: {
    readonly zhCount: number;
    readonly enCount: number;
    readonly pairedWorkCount: number;
  };
  readonly findings: readonly IssueAuditFinding[];
}

const SECTION_ORDER: readonly LiterarySectionKind[] = [
  "preface",
  "essay",
  "fiction",
  "poetry",
  "criticism",
  "translation",
  "interview",
  "dossier",
];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Validates ISBN-10 or ISBN-13 with exact check-digit verification. */
export function validateIsbn(raw: string): IdentifierValidationResult {
  const cleaned = raw.replace(/[\s-]+/g, "").toUpperCase();
  if (/^\d{9}[\dX]$/.test(cleaned)) {
    let sum = 0;
    for (let i = 0; i < 10; i += 1) {
      const ch = cleaned[i]!;
      const value = ch === "X" ? 10 : Number(ch);
      sum += value * (10 - i);
    }
    const valid = sum % 11 === 0;
    return {
      kind: "isbn-10",
      normalized: cleaned,
      valid,
      reason: valid ? undefined : "ISBN-10 modulo-11 check digit mismatch.",
    };
  }
  if (/^(978|979)\d{10}$/.test(cleaned)) {
    let sum = 0;
    for (let i = 0; i < 12; i += 1) {
      const digit = Number(cleaned[i]!);
      sum += i % 2 === 0 ? digit : digit * 3;
    }
    const expectedCheck = (10 - (sum % 10)) % 10;
    const actualCheck = Number(cleaned[12]!);
    const valid = expectedCheck === actualCheck;
    return {
      kind: "isbn-13",
      normalized: cleaned,
      valid,
      reason: valid ? undefined : "ISBN-13 modulo-10 check digit mismatch.",
    };
  }
  return {
    kind: "unknown",
    normalized: cleaned,
    valid: false,
    reason: "Expected a 10-digit ISBN-10 or 13-digit 978/979 ISBN-13.",
  };
}

/** Validates an 8-character ISSN (`NNNN-NNNC`) with modulo-11 checksum. */
export function validateIssn(raw: string): IdentifierValidationResult {
  const cleaned = raw.replace(/[\s-]+/g, "").toUpperCase();
  if (!/^\d{7}[\dX]$/.test(cleaned)) {
    return {
      kind: "issn",
      normalized: cleaned,
      valid: false,
      reason: "ISSN must contain 7 digits followed by a digit or X.",
    };
  }
  let sum = 0;
  for (let i = 0; i < 8; i += 1) {
    const ch = cleaned[i]!;
    const value = ch === "X" ? 10 : Number(ch);
    sum += value * (8 - i);
  }
  const valid = sum % 11 === 0;
  const formatted = `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
  return {
    kind: "issn",
    normalized: formatted,
    valid,
    reason: valid ? undefined : "ISSN modulo-11 check digit mismatch.",
  };
}

/** Estimates reading minutes using CJK (~420 chars/min) or Latin (~220 words/min) speed. */
export function estimateEntryReadingMinutes(entry: IssueEntryInput): number {
  if (
    typeof entry.readingMinutes === "number" &&
    Number.isFinite(entry.readingMinutes) &&
    entry.readingMinutes > 0
  ) {
    return Math.ceil(entry.readingMinutes);
  }
  const words = Math.max(0, Math.floor(entry.wordCount));
  if (words === 0) return 1;
  const rate = entry.locale === "zh-CN" ? 420 : 220;
  return Math.max(1, Math.ceil(words / rate));
}

/** Groups entries into canonical editorial section order with aggregate metrics. */
export function groupIssueSections(
  entries: readonly IssueEntryInput[],
): IssueSectionGroup[] {
  const map = new Map<LiterarySectionKind, IssueEntryInput[]>();
  let grandTotalWords = 0;
  for (const entry of entries) {
    grandTotalWords += Math.max(0, entry.wordCount);
    const list = map.get(entry.section);
    if (list) {
      list.push(entry);
    } else {
      map.set(entry.section, [entry]);
    }
  }
  const groups: IssueSectionGroup[] = [];
  for (const section of SECTION_ORDER) {
    const list = map.get(section);
    if (!list || list.length === 0) continue;
    const totalWords = list.reduce(
      (acc, item) => acc + Math.max(0, item.wordCount),
      0,
    );
    const totalMinutes = list.reduce(
      (acc, item) => acc + estimateEntryReadingMinutes(item),
      0,
    );
    groups.push({
      section,
      entries: list,
      totalWords,
      totalMinutes,
      shareRatio:
        grandTotalWords > 0
          ? Number((totalWords / grandTotalWords).toFixed(4))
          : 0,
    });
  }
  return groups;
}

/** Builds a deduplicated, sorted contributor roster across editors and entries. */
export function buildContributorIndex(
  issue: LiteraryIssueDraft,
): readonly {
  readonly contributor: IssueContributor;
  readonly entryIds: readonly string[];
  readonly roles: readonly IssueContributor["role"][];
}[] {
  const roster = new Map<
    string,
    {
      contributor: IssueContributor;
      entryIds: Set<string>;
      roles: Set<IssueContributor["role"]>;
    }
  >();

  const register = (c: IssueContributor, entryId?: string) => {
    const key = c.username.trim().toLowerCase();
    if (!key) return;
    const existing = roster.get(key);
    if (existing) {
      existing.roles.add(c.role);
      if (entryId) existing.entryIds.add(entryId);
      if (!existing.contributor.bio && c.bio) {
        existing.contributor = { ...existing.contributor, bio: c.bio };
      }
    } else {
      roster.set(key, {
        contributor: c,
        entryIds: entryId ? new Set([entryId]) : new Set(),
        roles: new Set([c.role]),
      });
    }
  };

  for (const editor of issue.editors) {
    register(editor);
  }
  for (const entry of issue.entries) {
    for (const c of entry.contributors) {
      register(c, entry.id);
    }
  }

  return [...roster.values()]
    .map((item) => ({
      contributor: item.contributor,
      entryIds: [...item.entryIds],
      roles: [...item.roles],
    }))
    .sort((a, b) =>
      a.contributor.displayName.localeCompare(b.contributor.displayName),
    );
}

/** Moves an entry from `fromIndex` to `toIndex` immutably, clamping bounds. */
export function reorderIssueEntries(
  entries: readonly IssueEntryInput[],
  fromIndex: number,
  toIndex: number,
): IssueEntryInput[] {
  if (entries.length <= 1) return [...entries];
  if (fromIndex < 0 || fromIndex >= entries.length) return [...entries];
  const clampedTo = Math.max(0, Math.min(entries.length - 1, toIndex));
  if (fromIndex === clampedTo) return [...entries];
  const next = [...entries];
  const [moved] = next.splice(fromIndex, 1);
  if (moved) {
    next.splice(clampedTo, 0, moved);
  }
  return next;
}

/** Runs a comprehensive pre-publication editorial and structural audit on an issue. */
export function auditLiteraryIssue(issue: LiteraryIssueDraft): IssueAuditReport {
  const findings: IssueAuditFinding[] = [];

  if (
    !Number.isInteger(issue.volumeNumber) ||
    issue.volumeNumber < 1 ||
    !Number.isInteger(issue.issueNumber) ||
    issue.issueNumber < 1
  ) {
    findings.push({
      code: "INVALID_VOLUME_OR_ISSUE",
      severity: "error",
      detail: "Volume and issue numbers must be positive integers.",
    });
  }

  if (
    !ISO_DATE_RE.test(issue.publicationDate) ||
    Number.isNaN(Date.parse(`${issue.publicationDate}T00:00:00Z`))
  ) {
    findings.push({
      code: "INVALID_PUBLICATION_DATE",
      severity: "error",
      detail: `Publication date "${issue.publicationDate}" is not a valid YYYY-MM-DD date.`,
    });
  }

  if (issue.isbn && issue.isbn.trim().length > 0) {
    const check = validateIsbn(issue.isbn);
    if (!check.valid) {
      findings.push({
        code: "INVALID_ISBN",
        severity: "error",
        detail: check.reason ?? "Invalid ISBN.",
      });
    }
  }

  if (issue.issn && issue.issn.trim().length > 0) {
    const check = validateIssn(issue.issn);
    if (!check.valid) {
      findings.push({
        code: "INVALID_ISSN",
        severity: "error",
        detail: check.reason ?? "Invalid ISSN.",
      });
    }
  }

  if (!issue.editorialNote || issue.editorialNote.trim().length < 20) {
    findings.push({
      code: "MISSING_EDITORIAL_NOTE",
      severity: "warning",
      detail:
        "Editorial preface is missing or shorter than 20 characters; a curatorial note anchors the issue.",
    });
  }

  if (issue.entries.length === 0) {
    findings.push({
      code: "EMPTY_ISSUE",
      severity: "error",
      detail: "Issue contains zero curated entries.",
    });
  }

  const seenIds = new Set<string>();
  const seenSlugs = new Set<string>();
  const workLocales = new Map<string, Set<Locale>>();
  let zhCount = 0;
  let enCount = 0;
  let totalWords = 0;
  let totalReadingMinutes = 0;

  for (const entry of issue.entries) {
    totalWords += Math.max(0, entry.wordCount);
    totalReadingMinutes += estimateEntryReadingMinutes(entry);
    if (entry.locale === "zh-CN") zhCount += 1;
    else enCount += 1;

    if (entry.workId) {
      const set = workLocales.get(entry.workId) ?? new Set<Locale>();
      set.add(entry.locale);
      workLocales.set(entry.workId, set);
    }

    if (seenIds.has(entry.id)) {
      findings.push({
        code: "DUPLICATE_ENTRY_ID",
        severity: "error",
        entryId: entry.id,
        detail: `Duplicate entry ID "${entry.id}".`,
      });
    }
    seenIds.add(entry.id);

    const slugKey = `${entry.locale}:${entry.slug}`;
    if (seenSlugs.has(slugKey)) {
      findings.push({
        code: "DUPLICATE_SLUG",
        severity: "error",
        entryId: entry.id,
        detail: `Duplicate slug "${entry.slug}" in locale ${entry.locale}.`,
      });
    }
    seenSlugs.add(slugKey);

    if (entry.contributors.length === 0) {
      findings.push({
        code: "MISSING_CONTRIBUTOR",
        severity: "error",
        entryId: entry.id,
        detail: `Entry "${entry.title}" has no attributed contributor.`,
      });
    }

    const nonEmptyParagraphs = entry.paragraphs.filter(
      (p) => p.trim().length > 0,
    );
    if (nonEmptyParagraphs.length === 0) {
      findings.push({
        code: "EMPTY_BODY",
        severity: "error",
        entryId: entry.id,
        detail: `Entry "${entry.title}" has no body paragraphs.`,
      });
    }

    if (entry.locale !== issue.locale && !entry.workId) {
      findings.push({
        code: "LOCALE_MISMATCH",
        severity: "info",
        entryId: entry.id,
        detail: `Entry "${entry.title}" (${entry.locale}) differs from issue primary locale (${issue.locale}) without a bilingual workId link.`,
      });
    }
  }

  const sections = groupIssueSections(issue.entries);
  if (sections.length >= 2) {
    const dominant = sections.find((s) => s.shareRatio > 0.85);
    if (dominant) {
      findings.push({
        code: "SECTION_IMBALANCE",
        severity: "warning",
        detail: `Section "${dominant.section}" accounts for ${Math.round(dominant.shareRatio * 100)}% of total words; consider balancing the issue.`,
      });
    }
  }

  let pairedWorkCount = 0;
  for (const locales of workLocales.values()) {
    if (locales.has("zh-CN") && locales.has("en")) {
      pairedWorkCount += 1;
    }
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const rawScore = 100 - errorCount * 25 - warningCount * 8;
  const readinessScore = Math.max(0, Math.min(100, rawScore));

  return {
    readyToPublish: errorCount === 0,
    readinessScore,
    entryCount: issue.entries.length,
    totalWords,
    totalReadingMinutes,
    contributorCount: buildContributorIndex(issue).length,
    sections,
    bilingualCoverage: {
      zhCount,
      enCount,
      pairedWorkCount,
    },
    findings,
  };
}

function sanitizeOrigin(origin: string): string {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "https://nowave.example";
    }
    return parsed.origin;
  } catch {
    return "https://nowave.example";
  }
}

/** Builds a schema.org PublicationIssue JSON-LD document for search engines & archives. */
export function buildIssueJsonLd(
  issue: LiteraryIssueDraft,
): Record<string, unknown> {
  const origin = sanitizeOrigin(issue.siteOrigin);
  const issueUrl = `${origin}/issues/${encodeURIComponent(issue.slug)}`;

  return {
    "@context": "https://schema.org",
    "@type": "PublicationIssue",
    "@id": issueUrl,
    url: issueUrl,
    name: issue.title,
    alternativeHeadline: issue.subtitle,
    issueNumber: issue.issueNumber,
    datePublished: issue.publicationDate,
    inLanguage: issue.locale,
    isPartOf: {
      "@type": "PublicationVolume",
      volumeNumber: issue.volumeNumber,
      isPartOf: {
        "@type": "Periodical",
        name: issue.publisherName,
        ...(issue.issn ? { issn: validateIssn(issue.issn).normalized } : {}),
      },
    },
    ...(issue.isbn ? { isbn: validateIsbn(issue.isbn).normalized } : {}),
    publisher: {
      "@type": "Organization",
      name: issue.publisherName,
    },
    editor: issue.editors.map((e) => ({
      "@type": "Person",
      name: e.displayName,
    })),
    hasPart: issue.entries.map((entry, idx) => {
      const prefix = entry.locale === "en" ? "/en/articles/" : "/articles/";
      return {
        "@type": "Article",
        position: idx + 1,
        headline: entry.title,
        inLanguage: entry.locale,
        url: `${origin}${prefix}${encodeURIComponent(entry.slug)}`,
        wordCount: entry.wordCount,
        author: entry.contributors.map((c) => ({
          "@type": "Person",
          name: c.displayName,
        })),
      };
    }),
  };
}

function escapeBibTexValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, " ")
    .trim();
}

/** Exports the issue and every included piece as a BibTeX `@proceedings` / `@incollection` bundle. */
export function exportIssueBibTeX(issue: LiteraryIssueDraft): string {
  const year = issue.publicationDate.slice(0, 4);
  const safeSlugKey =
    issue.slug.replace(/[^a-zA-Z0-9_-]/g, "") || `issue${issue.issueNumber}`;
  const bookKey = `nowave_v${issue.volumeNumber}_n${issue.issueNumber}_${safeSlugKey}`;
  const editorsStr = issue.editors
    .map((e) => escapeBibTexValue(e.displayName))
    .join(" and ");

  const blocks: string[] = [];
  const bookFields: string[] = [
    `  title = {${escapeBibTexValue(issue.title)}}`,
    `  publisher = {${escapeBibTexValue(issue.publisherName)}}`,
    `  volume = {${issue.volumeNumber}}`,
    `  number = {${issue.issueNumber}}`,
    `  year = {${escapeBibTexValue(year)}}`,
  ];
  if (editorsStr) {
    bookFields.push(`  editor = {${editorsStr}}`);
  }
  if (issue.issn) {
    bookFields.push(
      `  issn = {${escapeBibTexValue(validateIssn(issue.issn).normalized)}}`,
    );
  }
  if (issue.isbn) {
    bookFields.push(
      `  isbn = {${escapeBibTexValue(validateIsbn(issue.isbn).normalized)}}`,
    );
  }
  blocks.push(`@book{${bookKey},\n${bookFields.join(",\n")}\n}`);

  const origin = sanitizeOrigin(issue.siteOrigin);
  issue.entries.forEach((entry, index) => {
    const entryKey = `${bookKey}_${index + 1}`;
    const authorsStr = entry.contributors
      .map((c) => escapeBibTexValue(c.displayName))
      .join(" and ");
    const prefix = entry.locale === "en" ? "/en/articles/" : "/articles/";
    const url = `${origin}${prefix}${encodeURIComponent(entry.slug)}`;
    const fields = [
      `  author = {${authorsStr || "Anonymous"}}`,
      `  title = {${escapeBibTexValue(entry.title)}}`,
      `  booktitle = {${escapeBibTexValue(issue.title)}}`,
      `  volume = {${issue.volumeNumber}}`,
      `  number = {${issue.issueNumber}}`,
      `  year = {${escapeBibTexValue(year)}}`,
      `  url = {${escapeBibTexValue(url)}}`,
      `  crossref = {${bookKey}}`,
    ];
    blocks.push(`@incollection{${entryKey},\n${fields.join(",\n")}\n}`);
  });

  return `${blocks.join("\n\n")}\n`;
}

/** Exports a clean Markdown Table of Contents & Colophon dossier for editorial handoff. */
export function exportIssueColophonMarkdown(issue: LiteraryIssueDraft): string {
  const report = auditLiteraryIssue(issue);
  const zh = issue.locale === "zh-CN";
  const lines: string[] = [];

  lines.push(`# ${issue.title}`);
  if (issue.subtitle) {
    lines.push(`_${issue.subtitle}_`);
  }
  lines.push("");
  lines.push(
    zh
      ? `- 卷期：第 ${issue.volumeNumber} 卷 · 第 ${issue.issueNumber} 期`
      : `- Volume & Issue: Vol. ${issue.volumeNumber}, No. ${issue.issueNumber}`,
  );
  lines.push(
    zh
      ? `- 出版日期：${issue.publicationDate}`
      : `- Publication Date: ${issue.publicationDate}`,
  );
  lines.push(
    zh
      ? `- 出版机构：${issue.publisherName}`
      : `- Publisher: ${issue.publisherName}`,
  );
  if (issue.issn) {
    lines.push(`- ISSN: ${validateIssn(issue.issn).normalized}`);
  }
  if (issue.isbn) {
    lines.push(`- ISBN: ${validateIsbn(issue.isbn).normalized}`);
  }
  lines.push(
    zh
      ? `- 篇目与体量：${report.entryCount} 篇 · ${report.totalWords} 字 · 约 ${report.totalReadingMinutes} 分钟`
      : `- Scope: ${report.entryCount} pieces · ${report.totalWords} words · ~${report.totalReadingMinutes} min`,
  );

  if (issue.editorialNote?.trim()) {
    lines.push("");
    lines.push(zh ? "## 卷首语" : "## Editorial Preface");
    lines.push("");
    lines.push(issue.editorialNote.trim());
  }

  lines.push("");
  lines.push(zh ? "## 目录" : "## Table of Contents");
  lines.push("");

  for (const group of report.sections) {
    lines.push(`### ${group.section.toUpperCase()}`);
    lines.push("");
    group.entries.forEach((entry, idx) => {
      const byline = entry.contributors.map((c) => c.displayName).join(" / ");
      const mins = estimateEntryReadingMinutes(entry);
      lines.push(
        `${idx + 1}. **${entry.title}** — ${byline} (${entry.wordCount} ${zh ? "字" : "words"}, ${mins} min)`,
      );
    });
    lines.push("");
  }

  if (issue.colophonNote?.trim()) {
    lines.push(zh ? "## 版权页" : "## Colophon");
    lines.push("");
    lines.push(issue.colophonNote.trim());
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
