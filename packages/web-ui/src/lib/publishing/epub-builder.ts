/**
 * Standards-compliant EPUB 3.3 Package & OCF Binary Archive Builder.
 *
 * Produces a deterministic, spec-conformant `.epub` archive containing:
 * - `mimetype` (first entry, uncompressed STORE, zero extra field, exact bytes `application/epub+zip`)
 * - `META-INF/container.xml`
 * - `OEBPS/content.opf` (EPUB 3.3 package document with Dublin Core metadata & spine)
 * - `OEBPS/nav.xhtml` (EPUB 3 navigation document with `epub:type="toc"`)
 * - `OEBPS/toc.ncx` (DAISY NCX 2005-1 fallback for older e-readers)
 * - `OEBPS/styles/editorial.css` (bilingual literary typography stylesheet)
 * - `OEBPS/cover.xhtml`, `OEBPS/preface.xhtml` (optional), per-entry `OEBPS/ch-NNN.xhtml`, and `OEBPS/colophon.xhtml`
 */

import {
  buildContributorIndex,
  estimateEntryReadingMinutes,
  validateIsbn,
  validateIssn,
  type IssueEntryInput,
  type LiteraryIssueDraft,
} from "./issue-curation.ts";
import {
  buildZipStoreArchive,
  type ZipEntryInput,
} from "./zip-store.ts";

export interface EpubPackageFile {
  readonly path: string;
  readonly mediaType: string;
  readonly content: string;
}

export interface BuiltEpubPackage {
  readonly filename: string;
  readonly identifier: string;
  readonly modifiedTimestamp: string;
  readonly files: readonly EpubPackageFile[];
  readonly archiveBytes: Uint8Array;
}

const EPUB_MIMETYPE = "application/epub+zip";

/** Escapes XML text and attribute content safely, stripping illegal XML 1.0 control chars. */
export function escapeXml(raw: string): string {
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const legal =
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd);
    if (legal) cleaned += raw[i];
  }
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Builds a safe, portable `.epub` download filename without leading/trailing dots. */
export function buildEpubFilename(issue: LiteraryIssueDraft): string {
  const safeSlug = issue.slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const base = safeSlug || `issue-v${issue.volumeNumber}-n${issue.issueNumber}`;
  return `nowave-v${issue.volumeNumber}-n${issue.issueNumber}-${base}.epub`;
}

function resolveCanonicalIdentifier(issue: LiteraryIssueDraft): string {
  if (issue.isbn) {
    const check = validateIsbn(issue.isbn);
    if (check.valid) return `urn:isbn:${check.normalized}`;
  }
  if (issue.issn) {
    const check = validateIssn(issue.issn);
    if (check.valid) {
      return `urn:issn:${check.normalized}:v${issue.volumeNumber}:n${issue.issueNumber}`;
    }
  }
  return `urn:nowave:issue:${issue.slug || issue.id}:v${issue.volumeNumber}:n${issue.issueNumber}`;
}

function resolveModifiedIso(issue: LiteraryIssueDraft): string {
  const parsed = Date.parse(`${issue.publicationDate}T00:00:00Z`);
  const d = Number.isNaN(parsed)
    ? new Date("2026-01-01T00:00:00Z")
    : new Date(parsed);
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function buildEditorialCss(): string {
  return [
    "@charset \"utf-8\";",
    "html, body { margin: 0; padding: 0; }",
    "body { font-family: \"Noto Serif SC\", Georgia, \"Times New Roman\", serif; line-height: 1.78; color: #161412; padding: 1.2em 1.4em; }",
    "h1, h2, h3 { font-weight: 600; line-height: 1.3; page-break-after: avoid; break-after: avoid; }",
    "h1 { font-size: 1.75em; margin: 0.4em 0 0.6em; }",
    "h2 { font-size: 1.25em; margin: 1.6em 0 0.5em; }",
    "p { margin: 0 0 0.9em; text-align: justify; }",
    "p.standfirst { font-size: 1.05em; color: #4a453e; border-left: 2px solid #8b1a10; padding-left: 0.9em; margin: 1em 0 1.4em; }",
    ".kicker { font-family: sans-serif; font-size: 0.72em; letter-spacing: 0.16em; text-transform: uppercase; color: #5d564d; margin-bottom: 0.4em; }",
    ".byline { font-size: 0.9em; color: #5d564d; margin: 0 0 1.5em; }",
    "blockquote.epigraph { margin: 1em 0 1.5em 1.2em; font-style: italic; color: #4a453e; }",
    ".poetry p { text-align: left; white-space: pre-line; margin-bottom: 1.1em; }",
    "section.footnotes { margin-top: 2.2em; padding-top: 1em; border-top: 1px solid #cfc8bc; font-size: 0.88em; }",
    "section.footnotes ol { padding-left: 1.4em; }",
    "sup a { color: #8b1a10; text-decoration: none; font-size: 0.78em; padding: 0 0.12em; }",
    "a.fn-back { color: #8b1a10; text-decoration: none; margin-left: 0.35em; }",
    ".cover { text-align: center; padding-top: 18%; }",
    ".cover-vol { font-family: sans-serif; font-size: 0.8em; letter-spacing: 0.2em; text-transform: uppercase; color: #8b1a10; }",
    ".cover-title { font-size: 2.2em; margin: 0.5em 0 0.3em; }",
    ".cover-subtitle { font-size: 1.1em; color: #5d564d; margin-bottom: 2em; }",
    ".cover-publisher { font-size: 0.85em; letter-spacing: 0.12em; text-transform: uppercase; }",
    "nav ol { list-style: none; padding-left: 0; }",
    "nav li { margin: 0.45em 0; }",
    "nav a { color: #161412; text-decoration: none; }",
    "",
  ].join("\n");
}

function wrapXhtmlDocument(options: {
  readonly lang: string;
  readonly title: string;
  readonly bodyHtml: string;
  readonly epubNs?: boolean;
}): string {
  const ns = options.epubNs
    ? ' xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
    : ' xmlns="http://www.w3.org/1999/xhtml"';
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!DOCTYPE html>",
    `<html${ns} xml:lang="${escapeXml(options.lang)}" lang="${escapeXml(options.lang)}">`,
    "<head>",
    '  <meta charset="utf-8" />',
    `  <title>${escapeXml(options.title)}</title>`,
    '  <link rel="stylesheet" type="text/css" href="styles/editorial.css" />',
    "</head>",
    "<body>",
    options.bodyHtml,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function renderCoverXhtml(issue: LiteraryIssueDraft): string {
  const editors = issue.editors.map((e) => escapeXml(e.displayName)).join(" · ");
  const body = [
    '  <section class="cover" epub:type="cover">',
    `    <p class="cover-vol">VOL. ${issue.volumeNumber} · NO. ${issue.issueNumber} · ${escapeXml(issue.publicationDate)}</p>`,
    `    <h1 class="cover-title">${escapeXml(issue.title)}</h1>`,
    issue.subtitle
      ? `    <p class="cover-subtitle">${escapeXml(issue.subtitle)}</p>`
      : "",
    editors ? `    <p class="byline">${editors}</p>` : "",
    `    <p class="cover-publisher">${escapeXml(issue.publisherName)}</p>`,
    "  </section>",
  ]
    .filter(Boolean)
    .join("\n");

  return wrapXhtmlDocument({
    lang: issue.locale,
    title: issue.title,
    bodyHtml: body,
    epubNs: true,
  });
}

function renderPrefaceXhtml(issue: LiteraryIssueDraft): string {
  const heading = issue.locale === "zh-CN" ? "卷首语" : "Editorial Preface";
  const paragraphs = (issue.editorialNote ?? "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `    <p>${escapeXml(p)}</p>`)
    .join("\n");

  const body = [
    '  <section epub:type="preface">',
    `    <p class="kicker">VOL. ${issue.volumeNumber} · NO. ${issue.issueNumber}</p>`,
    `    <h1>${escapeXml(heading)}</h1>`,
    paragraphs,
    "  </section>",
  ].join("\n");

  return wrapXhtmlDocument({
    lang: issue.locale,
    title: heading,
    bodyHtml: body,
    epubNs: true,
  });
}

function renderEntryXhtml(entry: IssueEntryInput, chapterNumber: number): string {
  const byline = entry.contributors
    .map((c) => escapeXml(c.displayName))
    .join(" / ");
  const mins = estimateEntryReadingMinutes(entry);
  const metaLine =
    entry.locale === "zh-CN"
      ? `${byline} · ${entry.wordCount} 字 · 约 ${mins} 分钟`
      : `${byline} · ${entry.wordCount} words · ~${mins} min`;

  const bodyClass = entry.section === "poetry" ? ' class="poetry"' : "";
  const validFootnoteIds = new Set((entry.footnotes ?? []).map((fn) => fn.id));
  const refIdsByFootnoteId = new Map<string, string[]>();
  const backLabel = entry.locale === "zh-CN" ? "返回正文" : "Back to text";

  function renderParagraphWithNoterefs(rawParagraph: string): string {
    if (validFootnoteIds.size === 0) return escapeXml(rawParagraph);
    const re = /\[\^([A-Za-z0-9_-]{1,32})\]/g;
    let out = "";
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(rawParagraph)) !== null) {
      const fnId = match[1];
      if (!fnId || !validFootnoteIds.has(fnId)) continue;
      if (match.index > cursor) {
        out += escapeXml(rawParagraph.slice(cursor, match.index));
      }
      const refs = refIdsByFootnoteId.get(fnId) ?? [];
      const occurrence = refs.length + 1;
      const refId = `fn-ref-${fnId}-${occurrence}`;
      refs.push(refId);
      refIdsByFootnoteId.set(fnId, refs);
      out += `<sup><a epub:type="noteref" id="${escapeXml(refId)}" href="#fn-${escapeXml(fnId)}">${escapeXml(fnId)}</a></sup>`;
      cursor = match.index + match[0].length;
    }
    if (cursor < rawParagraph.length) {
      out += escapeXml(rawParagraph.slice(cursor));
    }
    return out;
  }

  const paragraphsHtml = entry.paragraphs
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `    <p>${renderParagraphWithNoterefs(p)}</p>`)
    .join("\n");

  const epigraphHtml = entry.epigraph
    ? [
        '    <blockquote class="epigraph">',
        `      <p>${escapeXml(entry.epigraph.quote)}</p>`,
        entry.epigraph.attribution
          ? `      <footer>— ${escapeXml(entry.epigraph.attribution)}</footer>`
          : "",
        "    </blockquote>",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const footnotesHtml =
    entry.footnotes && entry.footnotes.length > 0
      ? [
          '    <section class="footnotes" epub:type="endnotes">',
          `      <h2>${entry.locale === "zh-CN" ? "注释" : "Notes"}</h2>`,
          "      <ol>",
          ...entry.footnotes.map((fn) => {
            const refs = refIdsByFootnoteId.get(fn.id) ?? [];
            const backlinks =
              refs.length > 0
                ? " " +
                  refs
                    .map(
                      (refId) =>
                        `<a class="fn-back" href="#${escapeXml(refId)}" aria-label="${escapeXml(backLabel)}">↩</a>`,
                    )
                    .join(" ")
                : "";
            return `        <li id="fn-${escapeXml(fn.id)}" epub:type="footnote">${escapeXml(fn.text)}${backlinks}</li>`;
          }),
          "      </ol>",
          "    </section>",
        ].join("\n")
      : "";

  const body = [
    `  <article${bodyClass} epub:type="chapter">`,
    `    <p class="kicker">${escapeXml(entry.section.toUpperCase())} · ${String(chapterNumber).padStart(2, "0")}</p>`,
    `    <h1>${escapeXml(entry.title)}</h1>`,
    entry.subtitle
      ? `    <p class="byline">${escapeXml(entry.subtitle)}</p>`
      : "",
    `    <p class="byline">${metaLine}</p>`,
    entry.standfirst
      ? `    <p class="standfirst">${escapeXml(entry.standfirst)}</p>`
      : "",
    epigraphHtml,
    paragraphsHtml,
    footnotesHtml,
    "  </article>",
  ]
    .filter(Boolean)
    .join("\n");

  return wrapXhtmlDocument({
    lang: entry.locale,
    title: entry.title,
    bodyHtml: body,
    epubNs: true,
  });
}

function renderColophonXhtml(issue: LiteraryIssueDraft): string {
  const zh = issue.locale === "zh-CN";
  const heading = zh ? "版权页" : "Colophon";
  const roster = buildContributorIndex(issue);
  const contributorList = roster
    .map(
      (item) =>
        `      <li><strong>${escapeXml(item.contributor.displayName)}</strong> (${escapeXml(item.roles.join(", "))})${item.contributor.bio ? ` — ${escapeXml(item.contributor.bio)}` : ""}</li>`,
    )
    .join("\n");

  const body = [
    '  <section epub:type="colophon">',
    `    <h1>${escapeXml(heading)}</h1>`,
    `    <p><strong>${escapeXml(issue.title)}</strong> — Vol. ${issue.volumeNumber}, No. ${issue.issueNumber} (${escapeXml(issue.publicationDate)})</p>`,
    `    <p>${zh ? "出版：" : "Published by "}${escapeXml(issue.publisherName)}</p>`,
    issue.issn
      ? `    <p>ISSN: ${escapeXml(validateIssn(issue.issn).normalized)}</p>`
      : "",
    issue.isbn
      ? `    <p>ISBN: ${escapeXml(validateIsbn(issue.isbn).normalized)}</p>`
      : "",
    issue.license
      ? `    <p>${zh ? "许可协议：" : "License: "}${escapeXml(issue.license)}</p>`
      : "",
    issue.colophonNote
      ? `    <p>${escapeXml(issue.colophonNote)}</p>`
      : "",
    roster.length > 0
      ? [
          `    <h2>${zh ? "作者与编者" : "Contributors"}</h2>`,
          "    <ul>",
          contributorList,
          "    </ul>",
        ].join("\n")
      : "",
    "  </section>",
  ]
    .filter(Boolean)
    .join("\n");

  return wrapXhtmlDocument({
    lang: issue.locale,
    title: heading,
    bodyHtml: body,
    epubNs: true,
  });
}

interface SpineChapterRef {
  readonly id: string;
  readonly href: string;
  readonly title: string;
}

function renderNavXhtml(
  issue: LiteraryIssueDraft,
  chapters: readonly SpineChapterRef[],
): string {
  const heading = issue.locale === "zh-CN" ? "目录" : "Contents";
  const items = chapters
    .map(
      (ch) =>
        `      <li><a href="${escapeXml(ch.href)}">${escapeXml(ch.title)}</a></li>`,
    )
    .join("\n");

  const body = [
    '  <nav epub:type="toc" id="toc">',
    `    <h1>${escapeXml(heading)}</h1>`,
    "    <ol>",
    items,
    "    </ol>",
    "  </nav>",
  ].join("\n");

  return wrapXhtmlDocument({
    lang: issue.locale,
    title: heading,
    bodyHtml: body,
    epubNs: true,
  });
}

function renderTocNcx(
  issue: LiteraryIssueDraft,
  identifier: string,
  chapters: readonly SpineChapterRef[],
): string {
  const navPoints = chapters
    .map(
      (ch, idx) =>
        [
          `    <navPoint id="navPoint-${idx + 1}" playOrder="${idx + 1}">`,
          `      <navLabel><text>${escapeXml(ch.title)}</text></navLabel>`,
          `      <content src="${escapeXml(ch.href)}" />`,
          "    </navPoint>",
        ].join("\n"),
    )
    .join("\n");

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">',
    "  <head>",
    `    <meta name="dtb:uid" content="${escapeXml(identifier)}" />`,
    '    <meta name="dtb:depth" content="1" />',
    '    <meta name="dtb:totalPageCount" content="0" />',
    '    <meta name="dtb:maxPageNumber" content="0" />',
    "  </head>",
    `  <docTitle><text>${escapeXml(issue.title)}</text></docTitle>`,
    "  <navMap>",
    navPoints,
    "  </navMap>",
    "</ncx>",
    "",
  ].join("\n");
}

function renderContainerXml(): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
    "  <rootfiles>",
    '    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />',
    "  </rootfiles>",
    "</container>",
    "",
  ].join("\n");
}

function renderContentOpf(options: {
  readonly issue: LiteraryIssueDraft;
  readonly identifier: string;
  readonly modifiedTimestamp: string;
  readonly chapters: readonly SpineChapterRef[];
}): string {
  const { issue, identifier, modifiedTimestamp, chapters } = options;
  const creators = buildContributorIndex(issue)
    .map(
      (item) =>
        `    <dc:creator>${escapeXml(item.contributor.displayName)}</dc:creator>`,
    )
    .join("\n");

  const manifestItems = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
    '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
    '    <item id="css-editorial" href="styles/editorial.css" media-type="text/css" />',
    ...chapters.map(
      (ch) =>
        `    <item id="${escapeXml(ch.id)}" href="${escapeXml(ch.href)}" media-type="application/xhtml+xml" />`,
    ),
  ].join("\n");

  const spineItems = chapters
    .map((ch) => `    <itemref idref="${escapeXml(ch.id)}" />`)
    .join("\n");

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="' +
      escapeXml(issue.locale) +
      '">',
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `    <dc:identifier id="pub-id">${escapeXml(identifier)}</dc:identifier>`,
    `    <dc:title>${escapeXml(issue.title)}</dc:title>`,
    `    <dc:language>${escapeXml(issue.locale)}</dc:language>`,
    `    <dc:publisher>${escapeXml(issue.publisherName)}</dc:publisher>`,
    `    <dc:date>${escapeXml(issue.publicationDate)}</dc:date>`,
    creators,
    `    <meta property="dcterms:modified">${escapeXml(modifiedTimestamp)}</meta>`,
    "  </metadata>",
    "  <manifest>",
    manifestItems,
    "  </manifest>",
    '  <spine toc="ncx">',
    spineItems,
    "  </spine>",
    "</package>",
    "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Builds a complete EPUB 3.3 package and binary `.epub` ZIP archive.
 * Throws if the issue has zero entries.
 */
export function buildEpubPackage(issue: LiteraryIssueDraft): BuiltEpubPackage {
  if (issue.entries.length === 0) {
    throw new Error("Cannot build an EPUB package from an empty issue.");
  }

  const identifier = resolveCanonicalIdentifier(issue);
  const modifiedTimestamp = resolveModifiedIso(issue);
  const modifiedDate = new Date(modifiedTimestamp);

  const chapters: SpineChapterRef[] = [];
  const files: EpubPackageFile[] = [];

  // 1. Cover
  chapters.push({
    id: "cover",
    href: "cover.xhtml",
    title: issue.title,
  });
  const coverXhtml = renderCoverXhtml(issue);

  // 2. Optional editorial preface
  let prefaceXhtml: string | null = null;
  if (issue.editorialNote && issue.editorialNote.trim().length > 0) {
    chapters.push({
      id: "preface",
      href: "preface.xhtml",
      title: issue.locale === "zh-CN" ? "卷首语" : "Editorial Preface",
    });
    prefaceXhtml = renderPrefaceXhtml(issue);
  }

  // 3. Curated entries
  const entryDocs: { readonly path: string; readonly content: string }[] = [];
  issue.entries.forEach((entry, idx) => {
    const num = String(idx + 1).padStart(3, "0");
    const id = `ch-${num}`;
    const href = `${id}.xhtml`;
    chapters.push({ id, href, title: entry.title });
    entryDocs.push({
      path: `OEBPS/${href}`,
      content: renderEntryXhtml(entry, idx + 1),
    });
  });

  // 4. Colophon
  chapters.push({
    id: "colophon",
    href: "colophon.xhtml",
    title: issue.locale === "zh-CN" ? "版权页" : "Colophon",
  });
  const colophonXhtml = renderColophonXhtml(issue);

  // Assemble ordered OCF file list (`mimetype` MUST be first per EPUB 3.3 OCF §3.3)
  files.push({
    path: "mimetype",
    mediaType: "text/plain",
    content: EPUB_MIMETYPE,
  });
  files.push({
    path: "META-INF/container.xml",
    mediaType: "application/xml",
    content: renderContainerXml(),
  });
  files.push({
    path: "OEBPS/content.opf",
    mediaType: "application/oebps-package+xml",
    content: renderContentOpf({
      issue,
      identifier,
      modifiedTimestamp,
      chapters,
    }),
  });
  files.push({
    path: "OEBPS/nav.xhtml",
    mediaType: "application/xhtml+xml",
    content: renderNavXhtml(issue, chapters),
  });
  files.push({
    path: "OEBPS/toc.ncx",
    mediaType: "application/x-dtbncx+xml",
    content: renderTocNcx(issue, identifier, chapters),
  });
  files.push({
    path: "OEBPS/styles/editorial.css",
    mediaType: "text/css",
    content: buildEditorialCss(),
  });
  files.push({
    path: "OEBPS/cover.xhtml",
    mediaType: "application/xhtml+xml",
    content: coverXhtml,
  });
  if (prefaceXhtml) {
    files.push({
      path: "OEBPS/preface.xhtml",
      mediaType: "application/xhtml+xml",
      content: prefaceXhtml,
    });
  }
  for (const doc of entryDocs) {
    files.push({
      path: doc.path,
      mediaType: "application/xhtml+xml",
      content: doc.content,
    });
  }
  files.push({
    path: "OEBPS/colophon.xhtml",
    mediaType: "application/xhtml+xml",
    content: colophonXhtml,
  });

  const zipEntries: ZipEntryInput[] = files.map((file) => ({
    path: file.path,
    data: file.content,
    modifiedAt: modifiedDate,
  }));

  const archiveBytes = buildZipStoreArchive(zipEntries, modifiedDate);

  return {
    filename: buildEpubFilename(issue),
    identifier,
    modifiedTimestamp,
    files,
    archiveBytes,
  };
}
