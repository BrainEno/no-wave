/**
 * Reader Single-Work Offline Edition Exporter.
 *
 * Bridges any No Wave `ArticleView` (Content Contract v1) + Tufte literary
 * footnotes into three archival-grade offline formats:
 *   1. Standards-compliant EPUB 3.3 (`.epub`) via `buildEpubPackage`
 *   2. Self-contained Print-Ready HTML5 (`.html`) with `@page` print CSS
 *   3. Clean Literary Markdown (`.md`) with YAML frontmatter & `[^n]` footnotes
 *
 * Security & fidelity guarantees:
 * - Zero raw HTML injection: every user/article string is strictly escaped.
 * - Hostile URL schemes (`javascript:`, `vbscript:`, `data:`) are stripped.
 * - Poetry line breaks, blockquotes, lists, code blocks, and footnotes are preserved.
 */

import type { ArticleContentBlock, ArticleView, Locale } from "../content.ts";
import { repeatsArticleOpening } from "../article-standfirst.ts";
import { blockInlineRuns, blockItemInlines, inlineSegments, type InlineRun } from "../content-inline.ts";
import { buildEpubPackage, type BuiltEpubPackage } from "../publishing/epub-builder.ts";
import type {
  IssueEntryInput,
  LiteraryIssueDraft,
  LiterarySectionKind,
} from "../publishing/issue-curation.ts";
import { readingMinutes, textLength } from "../reading.ts";
import {
  buildFootnoteNumberMap,
  extractLiteraryFootnotes,
  rewriteTextFootnotesToMarkdown,
  tokenizeTextWithFootnotes,
  type FootnoteTextSegment,
  type ResolvedFootnote,
} from "./literary-footnotes.ts";

export interface OfflineEditionOptions {
  readonly siteOrigin?: string;
  readonly publisherName?: string;
  readonly includeFootnotes?: boolean;
  readonly exportedAtIso?: string;
}

export interface OfflineEditionBundle {
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly wordCount: number;
  readonly readingMinutes: number;
  readonly footnoteCount: number;
}

export interface ArticleEpubEdition {
  readonly filename: string;
  readonly identifier: string;
  readonly archiveBytes: Uint8Array;
  readonly pkg: BuiltEpubPackage;
  readonly wordCount: number;
  readonly readingMinutes: number;
  readonly footnoteCount: number;
}

const DEFAULT_ORIGIN = "https://nowave.press";
const DEFAULT_PUBLISHER_ZH = "无浪潮 · No Wave";
const DEFAULT_PUBLISHER_EN = "No Wave Press";

function defaultPublisher(locale: Locale): string {
  return locale === "zh-CN" ? DEFAULT_PUBLISHER_ZH : DEFAULT_PUBLISHER_EN;
}

/** Escapes text safely for HTML5 text nodes and attribute values. */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Sanitizes an image or link URL for offline HTML/Markdown output. */
export function sanitizeOfflineUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/** Produces a portable ASCII download filename without leading/trailing dots. */
export function buildOfflineEditionFilename(
  slug: string,
  locale: Locale,
  ext: "epub" | "html" | "md",
): string {
  const safeSlug = slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const base = safeSlug || "work";
  const langTag = locale === "zh-CN" ? "zh" : "en";
  return `nowave-${base}-${langTag}.${ext}`;
}

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/**
 * Builds a download filename from the work's title while preserving Unicode
 * (e.g. CJK) characters and stripping filesystem-forbidden symbols.
 */
export function buildWorkTitleFilename(
  title: string,
  fallbackSlug: string,
  locale: Locale,
  ext: "epub" | "html" | "md",
): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 80)
    .trim();
  if (!cleaned || WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    return buildOfflineEditionFilename(fallbackSlug, locale, ext);
  }
  return `${cleaned}.${ext}`;
}

function mapWorkTypeToSection(workType: string): LiterarySectionKind {
  switch (workType.toLowerCase()) {
    case "poetry":
    case "poem":
      return "poetry";
    case "fiction":
    case "story":
    case "novel":
      return "fiction";
    case "criticism":
    case "review":
      return "criticism";
    case "translation":
      return "translation";
    case "interview":
      return "interview";
    default:
      return "essay";
  }
}

function normalizeIsoDate(raw: string | undefined): string {
  if (!raw) return "2026-01-01";
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  if (match?.[1]) return match[1];
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return "2026-01-01";
  return new Date(parsed).toISOString().slice(0, 10);
}

function rewriteTextRespectingInlines(
  plainText: string,
  runs: readonly InlineRun[],
  numberByKey: ReadonlyMap<string, number>,
): string {
  if (numberByKey.size === 0 || !plainText) return plainText;
  if (runs.length === 0) return rewriteTextFootnotesToMarkdown(plainText, numberByKey);
  return inlineSegments(runs)
    .map((seg) =>
      seg.kind === "text" && !seg.marks.includes("code")
        ? rewriteTextFootnotesToMarkdown(seg.text, numberByKey)
        : seg.text,
    )
    .join("");
}

function flattenBlocksToEpubParagraphs(
  blocks: readonly ArticleContentBlock[],
  numberByKey: ReadonlyMap<string, number>,
): string[] {
  const paragraphs: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph": {
        const text = rewriteTextRespectingInlines(
          block.text,
          blockInlineRuns(block.inlines),
          numberByKey,
        ).trim();
        if (text) paragraphs.push(text);
        break;
      }
      case "heading": {
        const text = rewriteTextRespectingInlines(
          block.text,
          blockInlineRuns(block.inlines),
          numberByKey,
        ).trim();
        if (text) paragraphs.push(text);
        break;
      }
      case "quote": {
        const q = rewriteTextRespectingInlines(
          block.text,
          blockInlineRuns(block.inlines),
          numberByKey,
        ).trim();
        if (q) {
          const line = block.attribution ? `“${q}” — ${block.attribution.trim()}` : `“${q}”`;
          paragraphs.push(line);
        }
        break;
      }
      case "list": {
        const itemRuns = blockItemInlines(block.itemInlines);
        for (let i = 0; i < block.items.length; i += 1) {
          const rawItem = block.items[i] ?? "";
          const item = rewriteTextRespectingInlines(
            rawItem,
            itemRuns[i] ?? [],
            numberByKey,
          ).trim();
          if (!item) continue;
          const prefix = block.ordered ? `${i + 1}. ` : "• ";
          paragraphs.push(`${prefix}${item}`);
        }
        break;
      }
      case "code": {
        const code = block.code.trim();
        if (code) paragraphs.push(code);
        break;
      }
      case "image": {
        const rawCaption = block.caption
          ? rewriteTextFootnotesToMarkdown(block.caption, numberByKey)
          : block.alt || "";
        const caption = rawCaption.trim();
        if (caption) paragraphs.push(`[${caption}]`);
        break;
      }
    }
  }
  return paragraphs.length > 0 ? paragraphs : [""];
}

/**
 * Converts a single `ArticleView` into a standards-compliant EPUB 3.3 archive
 * using No Wave's deterministic `buildEpubPackage` engine.
 */
export function buildArticleEpubEdition(
  article: ArticleView,
  options: OfflineEditionOptions = {},
): ArticleEpubEdition {
  const includeFootnotes = options.includeFootnotes ?? true;
  const extracted = includeFootnotes
    ? extractLiteraryFootnotes(article.contentBlocks)
    : { bodyBlocks: article.contentBlocks, footnotes: [] as readonly ResolvedFootnote[] };
  const referencedFootnotes = extracted.footnotes.filter((fn) => fn.refIds.length > 0);
  const numberByKey = buildFootnoteNumberMap(extracted.footnotes, { referencedOnly: true });

  const wordCount = textLength(article.contentBlocks, article.locale);
  const minutes = readingMinutes(wordCount, article.locale);
  const pubDate = normalizeIsoDate(article.publishedAt);
  const publisherName = options.publisherName ?? defaultPublisher(article.locale);
  const siteOrigin = (options.siteOrigin ?? DEFAULT_ORIGIN).replace(/\/+$/, "");

  const rawDescription = article.description?.trim() ?? "";
  const isDuplicateOpening =
    rawDescription.length > 0 &&
    (repeatsArticleOpening(rawDescription, extracted.bodyBlocks) ||
      repeatsArticleOpening(rawDescription, article.contentBlocks));
  const standfirst = rawDescription && !isDuplicateOpening ? rawDescription : undefined;

  const entry: IssueEntryInput = {
    id: `work-${article.slug}`,
    slug: article.slug,
    title: article.title,
    standfirst,
    locale: article.locale,
    section: mapWorkTypeToSection(article.workType),
    contributors: [
      {
        username: article.author.username,
        displayName: article.author.displayName,
        role: "author",
        bio: article.author.bio ?? undefined,
      },
    ],
    publishedAt: pubDate,
    wordCount,
    readingMinutes: minutes,
    tags: article.tags,
    paragraphs: flattenBlocksToEpubParagraphs(extracted.bodyBlocks, numberByKey),
    footnotes: referencedFootnotes.map((fn) => ({
      id: String(fn.number),
      text: fn.text,
    })),
  };

  const draft: LiteraryIssueDraft = {
    id: `single-${article.slug}-${article.locale}`,
    slug: article.slug,
    title: article.title,
    volumeNumber: 1,
    issueNumber: 1,
    publicationDate: pubDate,
    locale: article.locale,
    publisherName,
    siteOrigin,
    colophonNote:
      article.locale === "zh-CN"
        ? `本书由 ${publisherName} 离线阅读版自动排印生成，原文发布于 ${siteOrigin}。`
        : `Offline reader edition typeset by ${publisherName}. Originally published at ${siteOrigin}.`,
    editors: [
      {
        username: article.author.username,
        displayName: article.author.displayName,
        role: "author",
      },
    ],
    entries: [entry],
  };

  const pkg = buildEpubPackage(draft);
  const filename = buildWorkTitleFilename(article.title, article.slug, article.locale, "epub");

  return {
    filename,
    identifier: pkg.identifier,
    archiveBytes: pkg.archiveBytes,
    pkg,
    wordCount,
    readingMinutes: minutes,
    footnoteCount: referencedFootnotes.length,
  };
}

interface HtmlFootnoteContext {
  readonly numberByKey: ReadonlyMap<string, number>;
  readonly refCounter: Map<number, number>;
  readonly jumpLabel: (n: number) => string;
}

function renderHtmlTextWithFootnotes(text: string, fnCtx?: HtmlFootnoteContext): string {
  if (!fnCtx || fnCtx.numberByKey.size === 0 || !text) return escapeHtml(text);
  const tokens = tokenizeTextWithFootnotes(text, fnCtx.numberByKey, fnCtx.refCounter);
  return tokens
    .map((tok) => {
      if (tok.kind === "ref" && tok.footnoteNumber && tok.footnoteAnchorId && tok.refAnchorId) {
        return `<sup class="fn-sup"><a id="${escapeHtml(tok.refAnchorId)}" href="#${escapeHtml(tok.footnoteAnchorId)}" class="fn-ref" aria-label="${escapeHtml(fnCtx.jumpLabel(tok.footnoteNumber))}">${tok.footnoteNumber}</a></sup>`;
      }
      return escapeHtml(tok.value);
    })
    .join("");
}

function renderHtmlBlockText(
  plainText: string,
  runs: readonly InlineRun[],
  fnCtx?: HtmlFootnoteContext,
): string {
  if (runs.length === 0) return renderHtmlTextWithFootnotes(plainText, fnCtx);
  return inlineSegments(runs)
    .map((seg) => {
      if (seg.kind === "link") {
        const safeHref = sanitizeOfflineUrl(seg.href);
        const inner = escapeHtml(seg.text);
        return safeHref
          ? `<a href="${escapeHtml(safeHref)}" rel="noopener noreferrer" target="_blank">${inner}</a>`
          : inner;
      }
      const rendered = seg.marks.includes("code")
        ? `<code>${escapeHtml(seg.text)}</code>`
        : renderHtmlTextWithFootnotes(seg.text, fnCtx);
      return seg.marks.reduceRight((acc, mark) => {
        switch (mark) {
          case "bold": return `<strong>${acc}</strong>`;
          case "italic": return `<em>${acc}</em>`;
          case "underline": return `<u>${acc}</u>`;
          case "strikethrough": return `<s>${acc}</s>`;
          case "code": return acc;
        }
      }, rendered);
    })
    .join("");
}

function renderFootnoteSegmentsHtml(segments: readonly FootnoteTextSegment[]): string {
  return segments
    .map((seg) =>
      seg.kind === "link"
        ? `<a href="${escapeHtml(seg.href)}" rel="noopener noreferrer" target="_blank">${escapeHtml(seg.label)}</a>`
        : escapeHtml(seg.value),
    )
    .join("");
}

function renderBlockToHtml(block: ArticleContentBlock, fnCtx?: HtmlFootnoteContext): string {
  switch (block.type) {
    case "paragraph":
      return `<p>${renderHtmlBlockText(block.text, blockInlineRuns(block.inlines), fnCtx)}</p>`;
    case "heading": {
      const level = block.level === 2 ? "h2" : block.level === 3 ? "h3" : "h4";
      const idAttr = block.anchor ? ` id="${escapeHtml(block.anchor)}"` : "";
      return `<${level}${idAttr}>${renderHtmlBlockText(block.text, blockInlineRuns(block.inlines), fnCtx)}</${level}>`;
    }
    case "quote": {
      const cite = block.attribution
        ? `\n  <footer>— ${escapeHtml(block.attribution)}</footer>`
        : "";
      return `<blockquote>\n  <p>${renderHtmlBlockText(block.text, blockInlineRuns(block.inlines), fnCtx)}</p>${cite}\n</blockquote>`;
    }
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const itemRuns = blockItemInlines(block.itemInlines);
      const items = block.items
        .map((item, idx) => `  <li>${renderHtmlBlockText(item, itemRuns[idx] ?? [], fnCtx)}</li>`)
        .join("\n");
      return `<${tag}>\n${items}\n</${tag}>`;
    }
    case "image": {
      const safeSrc = sanitizeOfflineUrl(block.src);
      if (!safeSrc) {
        return block.caption ? `<p class="caption">${renderHtmlTextWithFootnotes(block.caption, fnCtx)}</p>` : "";
      }
      const cap = block.caption ? `\n  <figcaption>${renderHtmlTextWithFootnotes(block.caption, fnCtx)}</figcaption>` : "";
      return `<figure>\n  <img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(block.alt)}" />${cap}\n</figure>`;
    }
    case "code":
      return `<pre><code>${escapeHtml(block.code)}</code></pre>`;
  }
}

/**
 * Generates a self-contained Print-Ready HTML5 edition with `@page` print CSS,
 * bilingual serif typography, poetry support, and resolved footnotes.
 */
export function buildPrintableHtmlEdition(
  article: ArticleView,
  options: OfflineEditionOptions = {},
): OfflineEditionBundle {
  const includeFootnotes = options.includeFootnotes ?? true;
  const extracted = includeFootnotes
    ? extractLiteraryFootnotes(article.contentBlocks)
    : { bodyBlocks: article.contentBlocks, footnotes: [] as readonly ResolvedFootnote[] };
  const referencedFootnotes = extracted.footnotes.filter((fn) => fn.refIds.length > 0);
  const numberByKey = buildFootnoteNumberMap(extracted.footnotes, { referencedOnly: true });

  const wordCount = textLength(article.contentBlocks, article.locale);
  const minutes = readingMinutes(wordCount, article.locale);
  const pubDate = normalizeIsoDate(article.publishedAt);
  const publisherName = options.publisherName ?? defaultPublisher(article.locale);
  const siteOrigin = (options.siteOrigin ?? DEFAULT_ORIGIN).replace(/\/+$/, "");
  const isPoetry = article.workType === "poetry";
  const zh = article.locale === "zh-CN";

  const fnCtx: HtmlFootnoteContext | undefined =
    referencedFootnotes.length > 0
      ? {
          numberByKey,
          refCounter: new Map<number, number>(),
          jumpLabel: (n) => (zh ? `注释 ${n}` : `Footnote ${n}`),
        }
      : undefined;

  const bodyHtml = extracted.bodyBlocks
    .map((block) => renderBlockToHtml(block, fnCtx))
    .filter(Boolean)
    .join("\n      ");

  const backLabel = zh ? "返回正文" : "Back to text";
  const footnotesHtml =
    referencedFootnotes.length > 0
      ? [
          `      <section class="footnotes" aria-label="${zh ? "注释" : "Notes"}">`,
          `        <h2>${zh ? "注释" : "Notes"}</h2>`,
          `        <ol>`,
          ...referencedFootnotes.map((fn) => {
            const backlinks =
              fn.refIds.length > 0
                ? " " +
                  fn.refIds
                    .map(
                      (refId) =>
                        `<a class="fn-back" href="#${escapeHtml(refId)}" aria-label="${escapeHtml(backLabel)}">↩</a>`,
                    )
                    .join(" ")
                : "";
            return `          <li id="${escapeHtml(fn.anchorId)}">${renderFootnoteSegmentsHtml(fn.segments)}${backlinks}</li>`;
          }),
          `        </ol>`,
          `      </section>`,
        ].join("\n")
      : "";

  const metaLine = zh
    ? `${article.author.displayName} · ${pubDate} · ${wordCount} 字 · 约 ${minutes} 分钟`
    : `${article.author.displayName} · ${pubDate} · ${wordCount} words · ~${minutes} min`;

  const html = [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(article.locale)}">`,
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${escapeHtml(article.title)} — ${escapeHtml(publisherName)}</title>`,
    "  <style>",
    "    @page { size: A4; margin: 22mm 20mm; }",
    "    :root { color-scheme: light; }",
    "    body { margin: 0; padding: 2.5rem 1.5rem 4rem; background: #faf8f4; color: #191715; font-family: 'Noto Serif SC', 'Songti SC', Georgia, serif; line-height: 1.85; }",
    "    main { max-width: 40rem; margin: 0 auto; }",
    "    header { border-bottom: 1px solid #d7d0c4; padding-bottom: 1.25rem; margin-bottom: 2rem; }",
    "    .publisher { font-family: system-ui, sans-serif; font-size: 0.75rem; letter-spacing: 0.16em; text-transform: uppercase; color: #7a261a; }",
    "    h1 { font-size: 2rem; line-height: 1.25; margin: 0.45rem 0 0.6rem; }",
    "    .meta { font-family: system-ui, sans-serif; font-size: 0.85rem; color: #5b554c; }",
    "    .standfirst { font-size: 1.05rem; color: #46413a; border-left: 2px solid #7a261a; padding-left: 1rem; margin: 1.25rem 0 0; }",
    "    article[data-form='poetry'] p { white-space: pre-line; text-align: left; }",
    "    article p { margin: 0 0 1.1rem; text-align: justify; }",
    "    blockquote { margin: 1.5rem 0; padding-left: 1.1rem; border-left: 2px solid #c5bdb0; color: #3c3731; }",
    "    pre { background: #f1ede5; padding: 1rem; overflow-x: auto; font-size: 0.88rem; }",
    "    figure { margin: 1.5rem 0; }",
    "    figure img { max-width: 100%; height: auto; display: block; }",
    "    figcaption { font-size: 0.85rem; color: #5b554c; margin-top: 0.5rem; }",
    "    .footnotes { margin-top: 2.5rem; padding-top: 1.2rem; border-top: 1px solid #d7d0c4; font-size: 0.9rem; }",
    "    .footnotes h2 { font-size: 1rem; letter-spacing: 0.08em; text-transform: uppercase; color: #5b554c; }",
    "    .fn-sup { font-size: 0.75em; line-height: 0; }",
    "    .fn-ref, .fn-back { color: #7a261a; text-decoration: none; padding: 0 0.12rem; }",
    "    .fn-back { margin-left: 0.35rem; }",
    "    .colophon { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid #d7d0c4; font-family: system-ui, sans-serif; font-size: 0.8rem; color: #5b554c; }",
    "    @media print { body { background: #fff; padding: 0; } }",
    "  </style>",
    "</head>",
    "<body>",
    "  <main>",
    "    <header>",
    `      <div class="publisher">${escapeHtml(publisherName)}</div>`,
    `      <h1>${escapeHtml(article.title)}</h1>`,
    `      <div class="meta">${escapeHtml(metaLine)}</div>`,
    article.description
      ? `      <p class="standfirst">${escapeHtml(article.description)}</p>`
      : "",
    "    </header>",
    `    <article data-form="${isPoetry ? "poetry" : "prose"}">`,
    `      ${bodyHtml}`,
    footnotesHtml,
    "    </article>",
    `    <footer class="colophon">${escapeHtml(publisherName)} · ${escapeHtml(siteOrigin)}</footer>`,
    "  </main>",
    "</body>",
    "</html>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");

  return {
    filename: buildOfflineEditionFilename(article.slug, article.locale, "html"),
    mimeType: "text/html;charset=utf-8",
    content: html,
    wordCount,
    readingMinutes: minutes,
    footnoteCount: referencedFootnotes.length,
  };
}

function yamlQuote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
}

/**
 * Generates a Clean Literary Markdown document with YAML frontmatter and
 * standard Markdown footnotes, ready for Obsidian, Logseq, or Pandoc.
 */
export function buildCleanLiteraryMarkdown(
  article: ArticleView,
  options: OfflineEditionOptions = {},
): OfflineEditionBundle {
  const includeFootnotes = options.includeFootnotes ?? true;
  const extracted = includeFootnotes
    ? extractLiteraryFootnotes(article.contentBlocks)
    : { bodyBlocks: article.contentBlocks, footnotes: [] as readonly ResolvedFootnote[] };
  const referencedFootnotes = extracted.footnotes.filter((fn) => fn.refIds.length > 0);
  const numberByKey = buildFootnoteNumberMap(extracted.footnotes, { referencedOnly: true });

  const wordCount = textLength(article.contentBlocks, article.locale);
  const minutes = readingMinutes(wordCount, article.locale);
  const pubDate = normalizeIsoDate(article.publishedAt);
  const publisherName = options.publisherName ?? defaultPublisher(article.locale);
  const siteOrigin = (options.siteOrigin ?? DEFAULT_ORIGIN).replace(/\/+$/, "");
  const sourceUrl = `${siteOrigin}/${article.locale}/works/${encodeURIComponent(article.slug)}`;

  const lines: string[] = [
    "---",
    `title: ${yamlQuote(article.title)}`,
    `author: ${yamlQuote(article.author.displayName)}`,
    `slug: ${yamlQuote(article.slug)}`,
    `locale: ${yamlQuote(article.locale)}`,
    `work_type: ${yamlQuote(article.workType)}`,
    `published_at: ${yamlQuote(pubDate)}`,
    `publisher: ${yamlQuote(publisherName)}`,
    `source_url: ${yamlQuote(sourceUrl)}`,
  ];

  if (article.categories.length > 0) {
    lines.push(
      `categories: [${article.categories.map((c) => yamlQuote(c)).join(", ")}]`,
    );
  }
  if (article.tags.length > 0) {
    lines.push(`tags: [${article.tags.map((t) => yamlQuote(t)).join(", ")}]`);
  }
  lines.push("---", "", `# ${article.title}`, "");

  if (article.description?.trim()) {
    lines.push(`> ${article.description.trim()}`, "");
  }

  for (const block of extracted.bodyBlocks) {
    switch (block.type) {
      case "paragraph":
        lines.push(
          rewriteTextRespectingInlines(block.text, blockInlineRuns(block.inlines), numberByKey),
          "",
        );
        break;
      case "heading": {
        const hashes = "#".repeat(Math.min(4, Math.max(2, block.level)));
        const text = rewriteTextRespectingInlines(
          block.text,
          blockInlineRuns(block.inlines),
          numberByKey,
        );
        lines.push(`${hashes} ${text}`, "");
        break;
      }
      case "quote": {
        const rewritten = rewriteTextRespectingInlines(
          block.text,
          blockInlineRuns(block.inlines),
          numberByKey,
        );
        const quoted = rewritten
          .split(/\r?\n/)
          .map((l) => `> ${l}`)
          .join("\n");
        lines.push(quoted);
        if (block.attribution?.trim()) {
          lines.push(`> — ${block.attribution.trim()}`);
        }
        lines.push("");
        break;
      }
      case "list": {
        const itemRuns = blockItemInlines(block.itemInlines);
        block.items.forEach((item, idx) => {
          const rewritten = rewriteTextRespectingInlines(item, itemRuns[idx] ?? [], numberByKey);
          lines.push(block.ordered ? `${idx + 1}. ${rewritten}` : `- ${rewritten}`);
        });
        lines.push("");
        break;
      }
      case "image": {
        const safeSrc = sanitizeOfflineUrl(block.src);
        if (safeSrc) {
          lines.push(`![${block.alt.replace(/[\[\]]/g, "")}](${safeSrc})`);
          if (block.caption?.trim()) {
            const cap = rewriteTextFootnotesToMarkdown(block.caption.trim(), numberByKey);
            lines.push(`*${cap}*`);
          }
          lines.push("");
        }
        break;
      }
      case "code":
        lines.push("```", block.code, "```", "");
        break;
    }
  }

  if (referencedFootnotes.length > 0) {
    for (const fn of referencedFootnotes) {
      lines.push(`[^${fn.number}]: ${fn.text}`);
    }
    lines.push("");
  }

  return {
    filename: buildOfflineEditionFilename(article.slug, article.locale, "md"),
    mimeType: "text/markdown;charset=utf-8",
    content: lines.join("\n"),
    wordCount,
    readingMinutes: minutes,
    footnoteCount: referencedFootnotes.length,
  };
}
