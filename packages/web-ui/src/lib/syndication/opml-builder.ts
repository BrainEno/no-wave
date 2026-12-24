import {
  authorPath,
  archivePath,
  type AuthorView,
  type Locale,
} from "../content.ts";
import { authorFeedPath } from "./author-feed.ts";
import { siteFeedPath } from "../site-feed.ts";
import { xmlText } from "../feed-text.ts";
import type { FeedFormat } from "../article-feed.ts";

/**
 * Pure OPML 2.0 subscription bundle builder and parser.
 *
 * Allows readers to export one author, a list of followed authors, or the
 * publication's curated feeds into standard OPML 2.0 XML compatible with
 * NetNewsWire, Feedly, Inoreader, Miniflux, and Reeder.
 */
export type OpmlOutlineEntry = {
  title: string;
  xmlUrl: string;
  htmlUrl: string;
  category?: string;
  description?: string;
  type: "rss";
};

export type OpmlDocumentInput = {
  title: string;
  ownerName?: string;
  dateCreated?: Date | string;
  entries: readonly OpmlOutlineEntry[];
  groupByCategory?: boolean;
};

export type ParsedOpmlDocument = {
  title: string;
  dateCreated: string | null;
  entries: OpmlOutlineEntry[];
};

const MAX_OPML_ENTRIES = 500;
const MAX_FIELD_LENGTH = 240;

function sanitizeAttr(value: string, maxLength = MAX_FIELD_LENGTH): string {
  const collapsed = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const clipped =
    collapsed.length > maxLength
      ? collapsed.slice(0, maxLength).trim()
      : collapsed;
  return xmlText(clipped);
}

function normalizeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function formatRfc822Date(input?: Date | string): string {
  if (!input) return new Date().toUTCString();
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return new Date().toUTCString();
  return date.toUTCString();
}

export function buildAuthorOpmlEntry(
  author: Pick<AuthorView, "username" | "displayName" | "bio">,
  locale: Locale,
  siteUrl: string,
  format: FeedFormat = "atom",
): OpmlOutlineEntry {
  const origin = normalizeHttpUrl(siteUrl);
  if (!origin) throw new Error("Invalid site URL for OPML export.");
  const displayName = author.displayName.trim() || author.username;
  return {
    title:
      locale === "en" ? `${displayName} — No Wave` : `${displayName} · 无浪潮`,
    xmlUrl: new URL(
      authorFeedPath(author.username, locale, format),
      origin,
    ).toString(),
    htmlUrl: new URL(authorPath(author.username, locale), origin).toString(),
    category: locale === "en" ? "Authors" : "作者订阅",
    description: author.bio.trim() || undefined,
    type: "rss",
  };
}

export function buildSiteOpmlEntry(
  locale: Locale,
  siteUrl: string,
  format: FeedFormat = "atom",
): OpmlOutlineEntry {
  const origin = normalizeHttpUrl(siteUrl);
  if (!origin) throw new Error("Invalid site URL for OPML export.");
  return {
    title: locale === "en" ? "No Wave — Latest Writing" : "无浪潮 · 最新作品",
    xmlUrl: new URL(siteFeedPath(locale, format), origin).toString(),
    htmlUrl: new URL(archivePath(locale), origin).toString(),
    category: locale === "en" ? "Publication" : "全站刊物",
    description:
      locale === "en"
        ? "Newest published works on No Wave."
        : "无浪潮最新发表的文学与评论作品。",
    type: "rss",
  };
}

/**
 * Deduplicates entries by normalized `xmlUrl`, rejects non-HTTP(S) URLs, and
 * emits a valid UTF-8 OPML 2.0 XML document.
 */
export function buildOpmlDocument(input: OpmlDocumentInput): string {
  const title = sanitizeAttr(input.title || "No Wave Subscriptions", 160);
  const dateCreated = formatRfc822Date(input.dateCreated);
  const ownerName = input.ownerName ? sanitizeAttr(input.ownerName, 120) : null;

  const seenUrls = new Set<string>();
  const validEntries: OpmlOutlineEntry[] = [];
  for (const entry of input.entries) {
    if (validEntries.length >= MAX_OPML_ENTRIES) break;
    const xmlUrl = normalizeHttpUrl(entry.xmlUrl);
    const htmlUrl = normalizeHttpUrl(entry.htmlUrl);
    if (!xmlUrl || !htmlUrl) continue;
    const dedupeKey = xmlUrl.toLowerCase();
    if (seenUrls.has(dedupeKey)) continue;
    seenUrls.add(dedupeKey);
    validEntries.push({
      ...entry,
      title: entry.title.trim() || xmlUrl,
      xmlUrl,
      htmlUrl,
    });
  }

  const renderLeaf = (entry: OpmlOutlineEntry, indent: string): string => {
    const attrs = [
      `type="rss"`,
      `text="${sanitizeAttr(entry.title)}"`,
      `title="${sanitizeAttr(entry.title)}"`,
      `xmlUrl="${sanitizeAttr(entry.xmlUrl, 512)}"`,
      `htmlUrl="${sanitizeAttr(entry.htmlUrl, 512)}"`,
    ];
    if (entry.description && entry.description.trim()) {
      attrs.push(`description="${sanitizeAttr(entry.description, 320)}"`);
    }
    return `${indent}<outline ${attrs.join(" ")} />`;
  };

  const bodyLines: string[] = [];
  if (input.groupByCategory) {
    const groups = new Map<string, OpmlOutlineEntry[]>();
    for (const entry of validEntries) {
      const groupName = entry.category?.trim() || "Subscriptions";
      const list = groups.get(groupName) ?? [];
      list.push(entry);
      groups.set(groupName, list);
    }
    for (const [groupName, items] of groups.entries()) {
      const safeGroup = sanitizeAttr(groupName, 120);
      bodyLines.push(`    <outline text="${safeGroup}" title="${safeGroup}">`);
      for (const item of items) {
        bodyLines.push(renderLeaf(item, "      "));
      }
      bodyLines.push(`    </outline>`);
    }
  } else {
    for (const entry of validEntries) {
      bodyLines.push(renderLeaf(entry, "    "));
    }
  }

  const headLines = [
    `    <title>${title}</title>`,
    `    <dateCreated>${xmlText(dateCreated)}</dateCreated>`,
  ];
  if (ownerName) {
    headLines.push(`    <ownerName>${ownerName}</ownerName>`);
  }

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<opml version="2.0">`,
    `  <head>`,
    ...headLines,
    `  </head>`,
    `  <body>`,
    ...bodyLines,
    `  </body>`,
    `</opml>`,
    "",
  ].join("\n");
}

function unescapeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractXmlAttribute(tag: string, name: string): string | undefined {
  const pattern = new RegExp(`\\b${name}="([^"]*)"`, "i");
  const match = pattern.exec(tag);
  return match ? unescapeXmlEntities(match[1] ?? "") : undefined;
}

/**
 * Lightweight, deterministic OPML 2.0 parser for round-trip verification and
 * client-side subscription bundle inspection without external XML dependencies.
 */
export function parseOpmlDocument(xml: string): ParsedOpmlDocument {
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(xml);
  const dateMatch = /<dateCreated>([\s\S]*?)<\/dateCreated>/i.exec(xml);
  const title = titleMatch
    ? unescapeXmlEntities((titleMatch[1] ?? "").trim())
    : "";
  const dateCreated = dateMatch
    ? unescapeXmlEntities((dateMatch[1] ?? "").trim()) || null
    : null;

  const entries: OpmlOutlineEntry[] = [];
  const outlineTagPattern = /<outline\b([^>]*?)\s*\/?>/gi;
  let currentCategory: string | undefined;
  const tokenPattern = /<\/outline>|<outline\b([^>]*?)(\/?)>/gi;
  let match: RegExpExecArray | null;

  while ((match = tokenPattern.exec(xml)) !== null) {
    if (match[0].toLowerCase().startsWith("</outline")) {
      currentCategory = undefined;
      continue;
    }
    const attrs = match[1] ?? "";
    const selfClosing = match[2] === "/";
    const xmlUrl = extractXmlAttribute(attrs, "xmlUrl");
    const htmlUrl = extractXmlAttribute(attrs, "htmlUrl");
    const text =
      extractXmlAttribute(attrs, "title") ??
      extractXmlAttribute(attrs, "text") ??
      "";
    const description = extractXmlAttribute(attrs, "description");

    if (xmlUrl && htmlUrl) {
      const normalizedXml = normalizeHttpUrl(xmlUrl);
      const normalizedHtml = normalizeHttpUrl(htmlUrl);
      if (normalizedXml && normalizedHtml) {
        entries.push({
          title: text || normalizedXml,
          xmlUrl: normalizedXml,
          htmlUrl: normalizedHtml,
          category: currentCategory,
          description: description || undefined,
          type: "rss",
        });
      }
    } else if (!selfClosing && text) {
      currentCategory = text;
    }
  }

  // Keep reference to outlineTagPattern unused-free by not needing it separately
  void outlineTagPattern;

  return { title, dateCreated, entries };
}

export function buildAuthorOpmlFilename(username: string): string {
  const safe = username
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `nowave-${safe || "author"}-feeds.opml`;
}
