/**
 * Multi-Format Commonplace Book Exporter.
 *
 * Exports reader highlights & margin notes to:
 * - Obsidian Markdown (YAML frontmatter, callout quotes, tags, wikilinks)
 * - Clean Literary Markdown (grouped by work, ideal for Notion / Bear / Ulysses)
 * - BibTeX (for academic/critical essay citations)
 * - CSL-JSON (for Zotero / Pandoc / Citeproc)
 * - EPUB 3.3 Commonplace Chapbook (bridges into `buildEpubPackage`)
 */

import type { Locale } from "../content.ts";
import { buildEpubPackage, type BuiltEpubPackage } from "../publishing/epub-builder.ts";
import type { IssueEntryInput, LiteraryIssueDraft } from "../publishing/issue-curation.ts";
import type { CommonplaceDossier, CommonplaceEntry } from "./commonplace-store.ts";

export type CommonplaceExportFormat =
  | "obsidian-markdown"
  | "markdown"
  | "bibtex"
  | "csl-json"
  | "epub";

function escapeYaml(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function escapeBibtex(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, " ");
}

function groupByWork(entries: readonly CommonplaceEntry[]): Map<string, CommonplaceEntry[]> {
  const groups = new Map<string, CommonplaceEntry[]>();
  for (const entry of entries) {
    const list = groups.get(entry.slug);
    if (list) list.push(entry);
    else groups.set(entry.slug, [entry]);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.passage.start - b.passage.start);
  }
  return groups;
}

/** Exports passages as Obsidian-ready Markdown with YAML frontmatter and callout blocks. */
export function exportCommonplaceObsidianMarkdown(
  entries: readonly CommonplaceEntry[],
  options: {
    title?: string;
    dossiers?: readonly CommonplaceDossier[];
    exportedAt?: string;
  } = {},
): string {
  const title = options.title?.trim() || "No Wave Commonplace Book";
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const dossierById = new Map((options.dossiers ?? []).map((d) => [d.id, d.title]));
  const allTags = [...new Set(entries.flatMap((e) => e.tags))].sort();

  const lines: string[] = [
    "---",
    `title: "${escapeYaml(title)}"`,
    `exported_at: "${escapeYaml(exportedAt)}"`,
    `source: "No Wave"`,
    `passage_count: ${entries.length}`,
  ];
  if (allTags.length > 0) {
    lines.push("tags:");
    for (const tag of allTags) {
      lines.push(`  - "${escapeYaml(tag)}"`);
    }
  }
  lines.push("---", "", `# ${title}`, "");

  const grouped = groupByWork(entries);
  for (const [, group] of grouped) {
    const first = group[0]!;
    const byline = first.authorName ? ` — [[${first.authorName}]]` : "";
    lines.push(`## ${first.workTitle}${byline}`, "");

    for (const item of group) {
      const quoteLines = item.passage.text.split(/\r?\n/).map((l) => `> ${l}`);
      lines.push("> [!quote]", ...quoteLines);
      if (item.passage.note.trim()) {
        lines.push("", item.passage.note.trim());
      }
      const metaParts: string[] = [];
      if (item.favorite) metaParts.push("★");
      for (const did of item.dossierIds) {
        const dTitle = dossierById.get(did);
        if (dTitle) metaParts.push(`[[${dTitle}]]`);
      }
      for (const tag of item.tags) {
        metaParts.push(`#${tag.replace(/\s+/g, "-")}`);
      }
      if (metaParts.length > 0) {
        lines.push("", `_${metaParts.join(" · ")}_`);
      }
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}

/** Exports passages as clean, portable Literary Markdown grouped by work. */
export function exportCommonplaceMarkdown(
  entries: readonly CommonplaceEntry[],
  options: { title?: string; locale?: Locale } = {},
): string {
  const locale = options.locale ?? "zh-CN";
  const title =
    options.title?.trim() || (locale === "en" ? "Commonplace Book" : "无浪潮 · 摘录札记本");
  const lines: string[] = [`# ${title}`, ""];

  const grouped = groupByWork(entries);
  for (const [, group] of grouped) {
    const first = group[0]!;
    const header = first.authorName ? `${first.workTitle} — ${first.authorName}` : first.workTitle;
    lines.push(`## ${header}`, "");
    for (const item of group) {
      for (const qLine of item.passage.text.split(/\r?\n/)) {
        lines.push(`> ${qLine}`);
      }
      if (item.passage.note.trim()) {
        lines.push("", item.passage.note.trim());
      }
      if (item.tags.length > 0) {
        lines.push("", `[${item.tags.join(", ")}]`);
      }
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}

/** Exports unique cited works + reader notes as BibTeX `@misc` entries. */
export function exportCommonplaceBibtex(
  entries: readonly CommonplaceEntry[],
  options: { siteOrigin?: string } = {},
): string {
  const origin = (options.siteOrigin ?? "https://nowave.example").replace(/\/+$/, "");
  const grouped = groupByWork(entries);
  const blocks: string[] = [];

  for (const [slug, group] of grouped) {
    const first = group[0]!;
    const citeKey = `nowave_${slug.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 40)}`;
    const year =
      first.passage.createdAt > 0
        ? new Date(first.passage.createdAt).getUTCFullYear()
        : new Date().getUTCFullYear();
    const author = first.authorName || "Unknown Author";
    const pathPrefix = first.locale === "en" ? "/en/articles/" : "/articles/";
    const noteSummary = group
      .slice(0, 3)
      .map((item) => item.passage.text.replace(/\s+/g, " ").slice(0, 120))
      .join(" | ");

    blocks.push(
      [
        `@misc{${citeKey},`,
        `  author = {${escapeBibtex(author)}},`,
        `  title = {${escapeBibtex(first.workTitle)}},`,
        `  year = {${year}},`,
        `  publisher = {No Wave},`,
        `  url = {${origin}${pathPrefix}${slug}},`,
        `  note = {${escapeBibtex(noteSummary)}}`,
        `}`,
      ].join("\n"),
    );
  }

  return blocks.join("\n\n") + (blocks.length > 0 ? "\n" : "");
}

/** Exports unique cited works as CSL-JSON (Zotero / Pandoc compatible). */
export function exportCommonplaceCslJson(
  entries: readonly CommonplaceEntry[],
  options: { siteOrigin?: string } = {},
): string {
  const origin = (options.siteOrigin ?? "https://nowave.example").replace(/\/+$/, "");
  const grouped = groupByWork(entries);
  const items = [...grouped.entries()].map(([slug, group]) => {
    const first = group[0]!;
    const date =
      first.passage.createdAt > 0 ? new Date(first.passage.createdAt) : new Date();
    const pathPrefix = first.locale === "en" ? "/en/articles/" : "/articles/";
    return {
      id: `nowave-${slug}`,
      type: "article-magazine",
      title: first.workTitle,
      author: [{ literal: first.authorName || "Unknown Author" }],
      "container-title": "No Wave",
      language: first.locale,
      URL: `${origin}${pathPrefix}${slug}`,
      issued: {
        "date-parts": [[date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()]],
      },
      note: group
        .map((g) => (g.passage.note ? `${g.passage.text} (${g.passage.note})` : g.passage.text))
        .join(" / "),
    };
  });
  return JSON.stringify(items, null, 2) + "\n";
}

/**
 * Compiles the reader's selected Commonplace Book entries into a standards-compliant
 * EPUB 3.3 chapbook using No Wave's `buildEpubPackage` compiler.
 */
export function exportCommonplaceEpub(
  entries: readonly CommonplaceEntry[],
  options: {
    title?: string;
    subtitle?: string;
    locale?: Locale;
    publicationDate?: string;
  } = {},
): BuiltEpubPackage {
  const locale = options.locale ?? "zh-CN";
  const publicationDate = options.publicationDate ?? new Date().toISOString().slice(0, 10);
  const grouped = groupByWork(entries);

  const issueEntries: IssueEntryInput[] = [...grouped.entries()].map(([slug, group], idx) => {
    const first = group[0]!;
    const paragraphs: string[] = [];
    for (const item of group) {
      paragraphs.push(`「${item.passage.text}」`);
      if (item.passage.note.trim()) {
        paragraphs.push(
          locale === "en"
            ? `Note: ${item.passage.note.trim()}`
            : `札记：${item.passage.note.trim()}`,
        );
      }
    }
    const authorDisplay = first.authorName || (locale === "en" ? "No Wave Author" : "无浪潮作者");
    const wordCount = paragraphs.reduce((sum, p) => sum + Array.from(p).length, 0);
    return {
      id: `cp-${idx + 1}`,
      slug,
      title: first.workTitle,
      locale: first.locale,
      section: first.workType === "poetry" ? "poetry" : first.workType === "novel" ? "fiction" : "dossier",
      contributors: [
        {
          username: slug,
          displayName: authorDisplay,
          role: "author",
        },
      ],
      wordCount,
      paragraphs,
    };
  });

  const draft: LiteraryIssueDraft = {
    id: "commonplace-anthology",
    slug: "commonplace-book",
    title:
      options.title?.trim() ||
      (locale === "en" ? "Personal Commonplace Book" : "个人摘录札记本"),
    subtitle:
      options.subtitle?.trim() ||
      (locale === "en"
        ? `Compiled from ${entries.length} passages across ${grouped.size} works`
        : `辑录自 ${grouped.size} 部作品的 ${entries.length} 则划线与札记`),
    volumeNumber: 1,
    issueNumber: 1,
    publicationDate,
    locale,
    publisherName: "No Wave",
    siteOrigin: "https://nowave.example",
    editors: [
      {
        username: "reader",
        displayName: locale === "en" ? "Personal Reader Edition" : "个人阅读辑录版",
        role: "editor",
      },
    ],
    entries: issueEntries,
  };

  return buildEpubPackage(draft);
}
