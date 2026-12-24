import type { Locale, WorkType } from "../content.ts";

export type CitationStyle = "gbt7714" | "mla" | "apa" | "chicago" | "bibtex";

export const CITATION_STYLES: readonly CitationStyle[] = [
  "gbt7714",
  "mla",
  "apa",
  "chicago",
  "bibtex",
];

export interface CitationInput {
  readonly slug: string;
  readonly title: string;
  readonly author: string;
  readonly publishedAt: string;
  readonly locale: Locale;
  readonly workType?: WorkType;
  readonly url: string;
  readonly siteName?: string;
}

export interface CitationOptions {
  readonly accessedAt?: Date;
}

const ENGLISH_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const MLA_MONTHS = [
  "Jan.",
  "Feb.",
  "Mar.",
  "Apr.",
  "May",
  "June",
  "July",
  "Aug.",
  "Sept.",
  "Oct.",
  "Nov.",
  "Dec.",
] as const;

const CJK_PATTERN = /[\u3400-\u9fff\uf900-\ufaff]/u;

interface ParsedDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function cleanText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

export function sanitizeCitationUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

function parseIsoDate(raw: string): ParsedDate | null {
  const trimmed = raw.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/u.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (year >= 1900 && year <= 9999 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return null;
  const date = new Date(timestamp);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function toParsedDate(date: Date): ParsedDate {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isoDateString(date: ParsedDate): string {
  return `${date.year}-${pad2(date.month)}-${pad2(date.day)}`;
}

function hasCjk(text: string): boolean {
  return CJK_PATTERN.test(text);
}

/**
 * Formats an author name for inverted Western bibliography styles (MLA / Chicago).
 * CJK names and single-word pen names are preserved verbatim without inversion.
 */
export function formatAuthorInverted(author: string): string {
  const cleaned = cleanText(author);
  if (!cleaned) return "Anonymous";
  if (hasCjk(cleaned) || cleaned.includes(",")) return cleaned;
  const parts = cleaned.split(" ").filter(Boolean);
  if (parts.length < 2) return cleaned;
  const family = parts[parts.length - 1]!;
  const given = parts.slice(0, -1).join(" ");
  return `${family}, ${given}`;
}

/**
 * Formats an author name for APA 7th (Last, F. M.).
 * CJK names and single-word pen names are preserved verbatim.
 */
export function formatAuthorApa(author: string): string {
  const cleaned = cleanText(author);
  if (!cleaned) return "Anonymous";
  if (hasCjk(cleaned) || cleaned.includes(",")) return cleaned;
  const parts = cleaned.split(" ").filter(Boolean);
  if (parts.length < 2) return cleaned;
  const family = parts[parts.length - 1]!;
  const initials = parts
    .slice(0, -1)
    .map((part) => `${part[0]!.toUpperCase()}.`)
    .join(" ");
  return `${family}, ${initials}`;
}

const BIBTEX_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "\\": "\\textbackslash{}",
  "{": "\\{",
  "}": "\\}",
  "&": "\\&",
  "%": "\\%",
  "$": "\\$",
  "#": "\\#",
  "_": "\\_",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
};

/**
 * Escapes LaTeX/BibTeX special characters in a single pass so exported .bib entries compile cleanly.
 */
export function escapeBibtexValue(value: string): string {
  return cleanText(value).replace(/[\\{}&%$#_^~]/gu, (ch) => BIBTEX_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Generates a deterministic ASCII BibTeX citation key (e.g. `lu2026winter-sea`).
 */
export function buildBibtexKey(input: Pick<CitationInput, "author" | "publishedAt" | "slug">): string {
  const asciiAuthor = cleanText(input.author)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  const authorToken = asciiAuthor.length > 0 ? asciiAuthor[asciiAuthor.length - 1]!.slice(0, 16) : "nowave";
  const parsed = parseIsoDate(input.publishedAt);
  const yearToken = parsed ? String(parsed.year) : "nd";
  const slugToken = input.slug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 28) || "work";
  return `${authorToken}${yearToken}-${slugToken}`;
}

function defaultSiteName(locale: Locale): string {
  return locale === "en" ? "No Wave" : "无浪潮 No Wave";
}

function endsWithTerminalPunctuation(text: string): boolean {
  return /[.!?。！？]$/u.test(text);
}

export function formatCitation(
  input: CitationInput,
  style: CitationStyle,
  options: CitationOptions = {},
): string {
  const title = cleanText(input.title) || "Untitled";
  const author = cleanText(input.author) || (input.locale === "en" ? "Anonymous" : "佚名");
  const site = cleanText(input.siteName ?? defaultSiteName(input.locale));
  const url = sanitizeCitationUrl(input.url);
  const published = parseIsoDate(input.publishedAt);
  const accessed = toParsedDate(options.accessedAt ?? new Date());

  switch (style) {
    case "gbt7714": {
      const pubPart = published ? `(${isoDateString(published)})` : "";
      const accessPart = `[${isoDateString(accessed)}]`;
      const urlPart = url ? `. ${url}` : "";
      return `${author}. ${title}[EB/OL]. ${site}, ${pubPart}${accessPart}${urlPart}.`
        .replace(/,\s+\[/u, ", [")
        .replace(/\.\.$/u, ".");
    }
    case "mla": {
      const authorPart = formatAuthorInverted(author);
      const pubPart = published
        ? `${published.day} ${MLA_MONTHS[published.month - 1]} ${published.year}`
        : "n.d.";
      const accessedPart = `${accessed.day} ${MLA_MONTHS[accessed.month - 1]} ${accessed.year}`;
      const quotedTitle = endsWithTerminalPunctuation(title) ? `"${title}"` : `"${title}."`;
      const urlPart = url ? `, ${url}` : "";
      return `${authorPart}. ${quotedTitle} ${site}, ${pubPart}${urlPart}. Accessed ${accessedPart}.`;
    }
    case "apa": {
      const authorPart = formatAuthorApa(author);
      const datePart = published
        ? `(${published.year}, ${ENGLISH_MONTHS[published.month - 1]} ${published.day})`
        : "(n.d.)";
      const titlePart = endsWithTerminalPunctuation(title) ? title : `${title}.`;
      const urlPart = url ? ` ${url}` : "";
      return `${authorPart} ${datePart}. ${titlePart} ${site}.${urlPart}`;
    }
    case "chicago": {
      const authorPart = formatAuthorInverted(author);
      const datePart = published
        ? `${ENGLISH_MONTHS[published.month - 1]} ${published.day}, ${published.year}`
        : "n.d.";
      const quotedTitle = endsWithTerminalPunctuation(title) ? `"${title}"` : `"${title}."`;
      const urlPart = url ? ` ${url}.` : "";
      return `${authorPart}. ${quotedTitle} ${site}, ${datePart}.${urlPart}`;
    }
    case "bibtex": {
      const key = buildBibtexKey(input);
      const lines = [
        `@online{${key},`,
        `  author = {${escapeBibtexValue(author)}},`,
        `  title = {{${escapeBibtexValue(title)}}},`,
        `  organization = {${escapeBibtexValue(site)}},`,
      ];
      if (published) {
        lines.push(`  date = {${isoDateString(published)}},`);
      }
      if (url) {
        lines.push(`  url = {${url}},`);
      }
      lines.push(`  urldate = {${isoDateString(accessed)}},`);
      lines.push(`  langid = {${input.locale === "en" ? "english" : "chinese"}},`);
      lines.push("}");
      return lines.join("\n");
    }
  }
}

export function buildBibtexFilename(slug: string): string {
  const safe = slug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return `${safe || "nowave-work"}.bib`;
}

export function formatExcerptCard(
  passage: string,
  input: Pick<CitationInput, "title" | "author" | "locale" | "url">,
  format: "markdown" | "plain",
): string {
  const cleanedPassage = passage
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (cleanedPassage.length === 0) return "";

  const title = cleanText(input.title) || "Untitled";
  const author = cleanText(input.author) || (input.locale === "en" ? "Anonymous" : "佚名");
  const url = sanitizeCitationUrl(input.url);
  const titleWrapped = input.locale === "en" ? `"${title}"` : `《${title}》`;

  if (format === "markdown") {
    const quoted = cleanedPassage.map((line) => `> ${line}`).join("\n>\n");
    const source = url ? `[${titleWrapped}](${url})` : titleWrapped;
    return `${quoted}\n\n— ${author}，${source}`.replace("，", input.locale === "en" ? ", " : "，");
  }

  const quoted = cleanedPassage.join("\n");
  const attribution = input.locale === "en"
    ? `— ${author}, ${titleWrapped}`
    : `—— ${author}《${title}》`;
  return url ? `${quoted}\n\n${attribution}\n${url}` : `${quoted}\n\n${attribution}`;
}
