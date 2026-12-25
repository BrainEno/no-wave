/**
 * Print-Ready CSS Paged Media Monograph Generator.
 *
 * Produces a self-contained HTML5 document tuned for literary book/chapbook
 * printing and browser Print-to-PDF export:
 * - `@page` recto/verso margin boxes with running titles and page counters
 * - Widow/orphan control, chapter page breaks, CJK hanging punctuation
 * - Strictly escaped HTML text with zero inline scripts or untrusted URLs
 */

import {
  buildContributorIndex,
  estimateEntryReadingMinutes,
  groupIssueSections,
  validateIsbn,
  validateIssn,
  type LiteraryIssueDraft,
} from "./issue-curation.ts";
import { escapeXml } from "./epub-builder.ts";

export type PrintPageSize = "A5" | "B5" | "A4" | "letter" | "trade-6x9";

export interface PrintMonographOptions {
  readonly pageSize?: PrintPageSize;
  readonly includeTableOfContents?: boolean;
  readonly includeColophon?: boolean;
  readonly includeDropCaps?: boolean;
}

export interface PrintMonographResult {
  readonly filename: string;
  readonly html: string;
  readonly estimatedPages: number;
}

const PAGE_SIZE_CSS: Record<PrintPageSize, string> = {
  A5: "148mm 210mm",
  B5: "176mm 250mm",
  A4: "210mm 297mm",
  letter: "8.5in 11in",
  "trade-6x9": "6in 9in",
};

const WORDS_PER_PAGE: Record<PrintPageSize, number> = {
  A5: 320,
  B5: 420,
  A4: 520,
  letter: 500,
  "trade-6x9": 380,
};

function buildPrintCss(
  issue: LiteraryIssueDraft,
  pageSize: PrintPageSize,
  includeDropCaps: boolean,
): string {
  const safeRunningTitle = issue.title
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n]/g, " ");

  return [
    `@page { size: ${PAGE_SIZE_CSS[pageSize]}; margin: 22mm 18mm 24mm 20mm; }`,
    `@page :first { @top-center { content: none; } @bottom-center { content: none; } }`,
    `@page :left { margin-left: 16mm; margin-right: 22mm; @top-left { content: "${safeRunningTitle}"; font-size: 8.5pt; color: #5d564d; } @bottom-left { content: counter(page); font-size: 8.5pt; } }`,
    `@page :right { margin-left: 22mm; margin-right: 16mm; @top-right { content: "${escapeXml(issue.publisherName)}"; font-size: 8.5pt; color: #5d564d; } @bottom-right { content: counter(page); font-size: 8.5pt; } }`,
    "body { font-family: \"Noto Serif SC\", \"Instrument Serif\", Georgia, serif; font-size: 10.5pt; line-height: 1.82; color: #141211; background: #fff; margin: 0 auto; max-width: 68ch; padding: 2rem 1.5rem; hanging-punctuation: allow-end; }",
    "h1, h2, h3 { break-after: avoid; page-break-after: avoid; font-weight: 600; }",
    "p { margin: 0 0 0.85em; text-align: justify; orphans: 3; widows: 3; }",
    ".sheet-break { break-before: page; page-break-before: always; }",
    ".title-page { min-height: 70vh; display: flex; flex-direction: column; justify-content: center; text-align: center; }",
    ".kicker { font-family: sans-serif; font-size: 8pt; letter-spacing: 0.2em; text-transform: uppercase; color: #8b1a10; }",
    ".monograph-title { font-size: 24pt; margin: 0.4em 0 0.25em; line-height: 1.2; }",
    ".monograph-subtitle { font-size: 12pt; color: #5d564d; margin-bottom: 2em; }",
    ".toc-list { list-style: none; padding: 0; }",
    ".toc-list li { display: flex; justify-content: space-between; gap: 1em; border-bottom: 1px dotted #c7bfb3; padding: 0.35em 0; }",
    ".chapter-head { margin-bottom: 1.6em; border-bottom: 1px solid #d5cec2; padding-bottom: 0.8em; }",
    ".byline { font-size: 9.5pt; color: #5d564d; }",
    ".standfirst { font-size: 10.5pt; color: #403a34; border-left: 2pt solid #8b1a10; padding-left: 0.9em; margin: 1em 0 1.4em; }",
    ".epigraph { font-style: italic; color: #5d564d; margin: 1em 0 1.4em 1.5em; }",
    ".poetry p { text-align: left; white-space: pre-line; }",
    ".endnotes { margin-top: 2em; padding-top: 0.8em; border-top: 0.75pt solid #c7bfb3; font-size: 9pt; }",
    includeDropCaps
      ? ".prose-body p:first-of-type::first-letter { float: left; font-size: 2.8em; line-height: 0.9; padding-right: 0.14em; color: #8b1a10; }"
      : "",
    "@media print { body { max-width: none; padding: 0; } }",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Generates a print-ready monograph HTML document and estimates total pages.
 */
export function buildPrintMonographHtml(
  issue: LiteraryIssueDraft,
  options: PrintMonographOptions = {},
): PrintMonographResult {
  const pageSize: PrintPageSize = options.pageSize ?? "A5";
  const includeToc = options.includeTableOfContents ?? true;
  const includeColophon = options.includeColophon ?? true;
  const includeDropCaps = options.includeDropCaps ?? true;
  const zh = issue.locale === "zh-CN";

  const sections = groupIssueSections(issue.entries);
  const roster = buildContributorIndex(issue);
  const totalWords = issue.entries.reduce(
    (sum, entry) => sum + Math.max(0, entry.wordCount),
    0,
  );
  const frontBackMatterPages = 2 + (includeToc ? 1 : 0) + (includeColophon ? 1 : 0);
  const estimatedPages =
    frontBackMatterPages +
    Math.max(1, Math.ceil(totalWords / WORDS_PER_PAGE[pageSize]));

  const titlePageHtml = [
    '<section class="title-page">',
    `  <p class="kicker">VOL. ${issue.volumeNumber} · NO. ${issue.issueNumber} · ${escapeXml(issue.publicationDate)}</p>`,
    `  <h1 class="monograph-title">${escapeXml(issue.title)}</h1>`,
    issue.subtitle
      ? `  <p class="monograph-subtitle">${escapeXml(issue.subtitle)}</p>`
      : "",
    `  <p class="byline">${escapeXml(issue.publisherName)}</p>`,
    "</section>",
  ]
    .filter(Boolean)
    .join("\n");

  const tocHtml = includeToc
    ? [
        '<section class="sheet-break">',
        `  <h2>${zh ? "目录" : "Table of Contents"}</h2>`,
        ...sections.map((group) => {
          const items = group.entries
            .map((entry) => {
              const byline = entry.contributors
                .map((c) => escapeXml(c.displayName))
                .join(" / ");
              return `    <li><span><a href="#entry-${escapeXml(entry.id)}">${escapeXml(entry.title)}</a></span><span class="byline">${byline}</span></li>`;
            })
            .join("\n");
          return [
            `  <h3>${escapeXml(group.section.toUpperCase())}</h3>`,
            '  <ol class="toc-list">',
            items,
            "  </ol>",
          ].join("\n");
        }),
        "</section>",
      ].join("\n")
    : "";

  const prefaceHtml = issue.editorialNote?.trim()
    ? [
        '<section class="sheet-break">',
        `  <h2>${zh ? "卷首语" : "Editorial Preface"}</h2>`,
        ...issue.editorialNote
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => `  <p>${escapeXml(p)}</p>`),
        "</section>",
      ].join("\n")
    : "";

  const chaptersHtml = issue.entries
    .map((entry, idx) => {
      const byline = entry.contributors
        .map((c) => escapeXml(c.displayName))
        .join(" / ");
      const mins = estimateEntryReadingMinutes(entry);
      const bodyClass = entry.section === "poetry" ? "poetry" : "prose-body";
      const paragraphs = entry.paragraphs
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `    <p>${escapeXml(p)}</p>`)
        .join("\n");
      const endnotes =
        entry.footnotes && entry.footnotes.length > 0
          ? [
              '  <aside class="endnotes">',
              `    <h3>${zh ? "注释" : "Notes"}</h3>`,
              "    <ol>",
              ...entry.footnotes.map(
                (fn) => `      <li>${escapeXml(fn.text)}</li>`,
              ),
              "    </ol>",
              "  </aside>",
            ].join("\n")
          : "";
      return [
        `<article id="entry-${escapeXml(entry.id)}" class="sheet-break">`,
        '  <header class="chapter-head">',
        `    <p class="kicker">${escapeXml(entry.section.toUpperCase())} · ${String(idx + 1).padStart(2, "0")}</p>`,
        `    <h2>${escapeXml(entry.title)}</h2>`,
        `    <p class="byline">${byline} · ${entry.wordCount} ${zh ? "字" : "words"} · ~${mins} min</p>`,
        "  </header>",
        entry.standfirst
          ? `  <p class="standfirst">${escapeXml(entry.standfirst)}</p>`
          : "",
        entry.epigraph
          ? `  <blockquote class="epigraph"><p>${escapeXml(entry.epigraph.quote)}</p></blockquote>`
          : "",
        `  <div class="${bodyClass}">`,
        paragraphs,
        "  </div>",
        endnotes,
        "</article>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const colophonHtml = includeColophon
    ? [
        '<section class="sheet-break">',
        `  <h2>${zh ? "版权页" : "Colophon"}</h2>`,
        `  <p>${escapeXml(issue.title)} — Vol. ${issue.volumeNumber}, No. ${issue.issueNumber} (${escapeXml(issue.publicationDate)})</p>`,
        issue.issn
          ? `  <p>ISSN: ${escapeXml(validateIssn(issue.issn).normalized)}</p>`
          : "",
        issue.isbn
          ? `  <p>ISBN: ${escapeXml(validateIsbn(issue.isbn).normalized)}</p>`
          : "",
        issue.colophonNote ? `  <p>${escapeXml(issue.colophonNote)}</p>` : "",
        roster.length > 0
          ? [
              `  <h3>${zh ? "作者与编者" : "Contributors"}</h3>`,
              "  <ul>",
              ...roster.map(
                (r) =>
                  `    <li><strong>${escapeXml(r.contributor.displayName)}</strong> (${escapeXml(r.roles.join(", "))})</li>`,
              ),
              "  </ul>",
            ].join("\n")
          : "",
        "</section>",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const html = [
    "<!DOCTYPE html>",
    `<html lang="${escapeXml(issue.locale)}">`,
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${escapeXml(issue.title)} — ${escapeXml(issue.publisherName)}</title>`,
    "  <style>",
    buildPrintCss(issue, pageSize, includeDropCaps),
    "  </style>",
    "</head>",
    "<body>",
    titlePageHtml,
    tocHtml,
    prefaceHtml,
    chaptersHtml,
    colophonHtml,
    "</body>",
    "</html>",
    "",
  ]
    .filter(Boolean)
    .join("\n");

  const safeSlug = issue.slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  return {
    filename: `nowave-monograph-v${issue.volumeNumber}-n${issue.issueNumber}-${safeSlug || "issue"}.html`,
    html,
    estimatedPages,
  };
}
