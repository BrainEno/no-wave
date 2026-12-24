import type { Locale, WorkType } from "../content.ts";
import { shelfRecordHref, shelfStats, type ShelfRecord, type ShelfState } from "../reading-shelf.ts";
import { workTypes } from "../work-types.ts";
import { formatCitation } from "./citation-formatter.ts";

export interface WorkTypeMetric {
  readonly workType: WorkType;
  readonly count: number;
  readonly sharePercent: number;
}

export interface TopAuthorMetric {
  readonly author: string;
  readonly count: number;
}

export interface ShelfInsights {
  readonly total: number;
  readonly later: number;
  readonly reading: number;
  readonly finished: number;
  readonly completionRate: number;
  readonly trackedCount: number;
  readonly activeAverageProgress: number | null;
  readonly editions: {
    readonly zhCN: number;
    readonly en: number;
  };
  readonly byWorkType: readonly WorkTypeMetric[];
  readonly topAuthor: TopAuthorMetric | null;
  readonly nextToResume: ShelfRecord | null;
}

export function computeShelfInsights(entries: readonly ShelfRecord[]): ShelfInsights {
  const stats = shelfStats(entries);
  const completionRate = stats.total > 0 ? Math.round((stats.finished / stats.total) * 100) : 0;

  let trackedCount = 0;
  let zhCN = 0;
  let en = 0;
  const typeCounts: Record<WorkType, number> = { novel: 0, poetry: 0, other: 0 };
  const authorCounts = new Map<string, number>();

  const activeProgressValues: number[] = [];
  const readingCandidates: ShelfRecord[] = [];
  const laterCandidates: ShelfRecord[] = [];

  for (const entry of entries) {
    if (entry.position !== null) {
      trackedCount++;
    }
    if (entry.locale === "en") en++;
    else zhCN++;

    typeCounts[entry.workType] = (typeCounts[entry.workType] ?? 0) + 1;
    authorCounts.set(entry.author, (authorCounts.get(entry.author) ?? 0) + 1);

    if (entry.state === "reading") {
      readingCandidates.push(entry);
      if (entry.position !== null) {
        activeProgressValues.push(entry.position.percent);
      }
    } else if (entry.state === "later") {
      laterCandidates.push(entry);
    }
  }

  const activeAverageProgress = activeProgressValues.length > 0
    ? Math.round(activeProgressValues.reduce((sum, value) => sum + value, 0) / activeProgressValues.length)
    : null;

  const byWorkType: WorkTypeMetric[] = workTypes.map((workType) => {
    const count = typeCounts[workType] ?? 0;
    const sharePercent = stats.total > 0 ? Math.round((count / stats.total) * 100) : 0;
    return { workType, count, sharePercent };
  });

  let topAuthor: TopAuthorMetric | null = null;
  for (const [author, count] of authorCounts) {
    if (
      !topAuthor ||
      count > topAuthor.count ||
      (count === topAuthor.count && author.localeCompare(topAuthor.author) < 0)
    ) {
      topAuthor = { author, count };
    }
  }

  const pickBest = (list: ShelfRecord[]): ShelfRecord | null => {
    if (list.length === 0) return null;
    return [...list].sort((left, right) => {
      if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;
      const rightPct = right.position?.percent ?? -1;
      const leftPct = left.position?.percent ?? -1;
      if (rightPct !== leftPct) return rightPct - leftPct;
      return left.title.localeCompare(right.title);
    })[0]!;
  };

  const nextToResume = pickBest(readingCandidates) ?? pickBest(laterCandidates);

  return {
    total: stats.total,
    later: stats.later,
    reading: stats.reading,
    finished: stats.finished,
    completionRate,
    trackedCount,
    activeAverageProgress,
    editions: { zhCN, en },
    byWorkType,
    topAuthor,
    nextToResume,
  };
}

function sanitizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

function recordAbsoluteUrl(record: ShelfRecord, origin: string): string {
  const safeOrigin = sanitizeOrigin(origin);
  const path = shelfRecordHref(record);
  return safeOrigin ? `${safeOrigin}${path}` : "";
}

function stateHeading(state: ShelfState, locale: Locale): string {
  if (locale === "en") {
    switch (state) {
      case "reading": return "Currently Reading";
      case "later": return "Reading Queue";
      case "finished": return "Finished";
    }
  }
  switch (state) {
    case "reading": return "正在阅读";
    case "later": return "待读清单";
    case "finished": return "已读完";
  }
}

function formatDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Generates a structured Markdown reading dossier for offline archiving or sharing.
 */
export function buildShelfMarkdownDossier(
  entries: readonly ShelfRecord[],
  locale: Locale,
  origin: string,
  generatedAt: Date = new Date(),
): string {
  const insights = computeShelfInsights(entries);
  const lines: string[] = [];
  const isoDate = formatDateIso(generatedAt);

  if (locale === "en") {
    lines.push(`# No Wave Reading Shelf Dossier`);
    lines.push("");
    lines.push(`- Generated: ${isoDate}`);
    lines.push(`- Total works: ${insights.total} (Reading: ${insights.reading}, Later: ${insights.later}, Finished: ${insights.finished})`);
    lines.push(`- Completion rate: ${insights.completionRate}%`);
  } else {
    lines.push(`# 无浪潮 · 个人书架文献档案`);
    lines.push("");
    lines.push(`- 导出日期：${isoDate}`);
    lines.push(`- 篇目总数：${insights.total}（在读 ${insights.reading} · 待读 ${insights.later} · 已读 ${insights.finished}）`);
    lines.push(`- 读完率：${insights.completionRate}%`);
  }

  const order: readonly ShelfState[] = ["reading", "later", "finished"];
  for (const state of order) {
    const group = entries.filter((item) => item.state === state);
    if (group.length === 0) continue;
    lines.push("");
    lines.push(`## ${stateHeading(state, locale)} (${group.length})`);
    lines.push("");
    for (const record of group) {
      const url = recordAbsoluteUrl(record, origin);
      const titleLink = url ? `[${record.title}](${url})` : record.title;
      const edition = record.locale === "en" ? "EN" : "ZH";
      const progress = record.position ? ` · ${record.position.percent}%` : "";
      lines.push(`- ${titleLink} — ${record.author} [${edition}${progress}]`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * Generates a combined BibTeX (.bib) bibliography for all works in the shelf,
 * guaranteeing unique BibTeX citation keys even when both zh-CN and en editions
 * of the same slug are saved.
 */
export function buildShelfBibtexCollection(
  entries: readonly ShelfRecord[],
  origin: string,
  accessedAt: Date = new Date(),
): string {
  if (entries.length === 0) return "";
  const seenKeys = new Map<string, number>();
  return entries
    .map((record) => {
      const raw = formatCitation(
        {
          slug: record.slug,
          title: record.title,
          author: record.author,
          publishedAt: new Date(record.savedAt).toISOString().slice(0, 10),
          locale: record.locale,
          workType: record.workType,
          url: recordAbsoluteUrl(record, origin),
        },
        "bibtex",
        { accessedAt },
      );
      const match = /^@online\{([^,]+),/u.exec(raw);
      if (!match) return raw;
      const baseKey = match[1]!;
      const count = seenKeys.get(baseKey) ?? 0;
      seenKeys.set(baseKey, count + 1);
      if (count === 0) return raw;
      const uniqueKey = `${baseKey}-${count + 1}`;
      return raw.replace(`@online{${baseKey},`, `@online{${uniqueKey},`);
    })
    .join("\n\n");
}

/**
 * Generates a plain-text bibliography list (GB/T 7714 for zh-CN, MLA 9 for en).
 */
export function buildShelfPlainBibliography(
  entries: readonly ShelfRecord[],
  locale: Locale,
  origin: string,
  accessedAt: Date = new Date(),
): string {
  if (entries.length === 0) return "";
  const style = locale === "en" ? "mla" : "gbt7714";
  return entries
    .map((record, index) => {
      const line = formatCitation(
        {
          slug: record.slug,
          title: record.title,
          author: record.author,
          publishedAt: new Date(record.savedAt).toISOString().slice(0, 10),
          locale: record.locale,
          workType: record.workType,
          url: recordAbsoluteUrl(record, origin),
        },
        style,
        { accessedAt },
      );
      return `[${index + 1}] ${line}`;
    })
    .join("\n");
}
