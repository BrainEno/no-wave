import {
  analyzeTextComposition,
  type AuthoringWorkSnapshot,
} from "./editorial-readiness.ts";

/**
 * Pure serialized anthology & chapter-ordering engine.
 *
 * Detects multi-part literary series, essays columns, and serialized novels
 * from explicit series prefixes (e.g. "冬日来信：第一章", "Letters — Part 2",
 * "【城市笔记】雨夜") or shared multi-part slug prefixes, computes chapter order,
 * prev/next navigation links, total reading time, and exports a Markdown dossier.
 */
export type SeriesChapter = {
  articleId: string;
  slug: string;
  title: string;
  chapterTitle: string;
  chapterNumber: number | null;
  orderIndex: number;
  locale: AuthoringWorkSnapshot["locale"];
  status: "draft" | "published";
  charCount: number;
  readingMinutes: number;
  updatedAt: string;
  prevSlug: string | null;
  nextSlug: string | null;
};

export type LiterarySeriesDossier = {
  seriesKey: string;
  seriesTitle: string;
  locale: AuthoringWorkSnapshot["locale"];
  chapters: SeriesChapter[];
  publishedCount: number;
  draftCount: number;
  totalChars: number;
  totalReadingMinutes: number;
};

const COLON_SERIES_RE = /^([^：:]{2,32})[：:]\s*(.+)$/;
const BRACKET_SERIES_RE = /^[【\[]([^】\]]{2,32})[】\]]\s*(.+)$/;
const DASH_SERIES_RE = /^(.{2,32}?)\s+[—–-]{1,2}\s+(.+)$/;

const CHINESE_NUMERALS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

export function parseChineseOrdinal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  if (trimmed.length === 1 && trimmed in CHINESE_NUMERALS) {
    return CHINESE_NUMERALS[trimmed]!;
  }
  if (trimmed.startsWith("十")) {
    if (trimmed.length === 1) return 10;
    const ones = CHINESE_NUMERALS[trimmed.slice(1)];
    return ones !== undefined ? 10 + ones : null;
  }
  const tenIndex = trimmed.indexOf("十");
  if (tenIndex > 0) {
    const tens = CHINESE_NUMERALS[trimmed.slice(0, tenIndex)];
    if (tens === undefined) return null;
    const rest = trimmed.slice(tenIndex + 1);
    if (!rest) return tens * 10;
    const ones = CHINESE_NUMERALS[rest];
    return ones !== undefined ? tens * 10 + ones : null;
  }
  return null;
}

/**
 * Extracts a chapter number from common literary patterns:
 * "第3章", "第十二节", "Part 2", "Chapter 04", "#5", "(3)", or trailing digits in slug.
 */
export function extractChapterNumber(
  title: string,
  slug: string,
): number | null {
  const cnMatch = /第([零一二两三四五六七八九十\d]{1,4})[章回节篇卷集部]/.exec(
    title,
  );
  if (cnMatch?.[1]) {
    const parsed = parseChineseOrdinal(cnMatch[1]);
    if (parsed !== null) return parsed;
  }

  const enMatch =
    /\b(?:chapter|part|episode|vol(?:ume)?|no\.?)\s*#?(\d{1,4})\b/i.exec(title);
  if (enMatch?.[1]) return Number(enMatch[1]);

  const hashMatch = /(?:^|\s)#(\d{1,4})\b/.exec(title);
  if (hashMatch?.[1]) return Number(hashMatch[1]);

  const parenMatch = /[（(]([零一二两三四五六七八九十\d]{1,3})[）)]\s*$/.exec(
    title,
  );
  if (parenMatch?.[1]) {
    const parsed = parseChineseOrdinal(parenMatch[1]);
    if (parsed !== null) return parsed;
  }

  const slugMatch = /(?:^|-)(\d{1,4})$/.exec(slug);
  if (slugMatch?.[1]) return Number(slugMatch[1]);

  return null;
}

export function extractSeriesSignal(
  title: string,
  slug: string,
): {
  seriesTitle: string;
  chapterTitle: string;
  source: "title" | "slug";
} | null {
  const trimmed = title.trim();
  for (const pattern of [BRACKET_SERIES_RE, COLON_SERIES_RE, DASH_SERIES_RE]) {
    const match = pattern.exec(trimmed);
    if (match?.[1] && match[2]) {
      const seriesTitle = match[1].trim();
      const chapterTitle = match[2].trim();
      if (seriesTitle.length >= 2 && chapterTitle.length >= 1) {
        return { seriesTitle, chapterTitle, source: "title" };
      }
    }
  }

  // Fallback: slug with trailing chapter index, e.g. "winter-letters-01" -> "winter-letters"
  // Require at least one ASCII letter so pure date slugs like "2026-01" are not grouped as a series.
  const slugSeriesMatch = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(\d{1,3})$/.exec(
    slug.trim().toLowerCase(),
  );
  if (
    slugSeriesMatch?.[1] &&
    slugSeriesMatch[1].length >= 3 &&
    /[a-z]/.test(slugSeriesMatch[1])
  ) {
    return {
      seriesTitle: slugSeriesMatch[1],
      chapterTitle: trimmed || slug,
      source: "slug",
    };
  }

  return null;
}

function normalizeSeriesKey(seriesTitle: string, locale: string): string {
  return `${locale}:${seriesTitle.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * Discovers multi-chapter literary series from an author's editions.
 * Only groups with at least `minChapters` (default 2) entries qualify as a series.
 */
export function buildLiterarySeriesDossiers(
  editions: readonly AuthoringWorkSnapshot[],
  options: { minChapters?: number } = {},
): LiterarySeriesDossier[] {
  const minChapters = Math.max(2, options.minChapters ?? 2);
  const buckets = new Map<
    string,
    {
      seriesTitle: string;
      locale: AuthoringWorkSnapshot["locale"];
      items: Array<{
        edition: AuthoringWorkSnapshot;
        chapterTitle: string;
        chapterNumber: number | null;
      }>;
    }
  >();

  for (const edition of editions) {
    const signal = extractSeriesSignal(edition.title, edition.slug);
    if (!signal) continue;
    const key = normalizeSeriesKey(signal.seriesTitle, edition.locale);
    const bucket = buckets.get(key) ?? {
      seriesTitle: signal.seriesTitle,
      locale: edition.locale,
      items: [],
    };
    bucket.items.push({
      edition,
      chapterTitle: signal.chapterTitle,
      chapterNumber: extractChapterNumber(edition.title, edition.slug),
    });
    buckets.set(key, bucket);
  }

  const dossiers: LiterarySeriesDossier[] = [];

  for (const [seriesKey, bucket] of buckets.entries()) {
    if (bucket.items.length < minChapters) continue;

    bucket.items.sort((a, b) => {
      if (
        a.chapterNumber !== null &&
        b.chapterNumber !== null &&
        a.chapterNumber !== b.chapterNumber
      ) {
        return a.chapterNumber - b.chapterNumber;
      }
      if (a.chapterNumber !== null && b.chapterNumber === null) return -1;
      if (a.chapterNumber === null && b.chapterNumber !== null) return 1;
      const aTime =
        a.edition.publishedAt ??
        a.edition.createdAt ??
        a.edition.updatedAt ??
        "";
      const bTime =
        b.edition.publishedAt ??
        b.edition.createdAt ??
        b.edition.updatedAt ??
        "";
      return (
        aTime.localeCompare(bTime) ||
        a.edition.slug.localeCompare(b.edition.slug)
      );
    });

    const chapters: SeriesChapter[] = bucket.items.map((item, index) => {
      const metrics = analyzeTextComposition(item.edition.contentBlocks);
      const prev = index > 0 ? bucket.items[index - 1]!.edition.slug : null;
      const next =
        index < bucket.items.length - 1
          ? bucket.items[index + 1]!.edition.slug
          : null;
      return {
        articleId: item.edition.id,
        slug: item.edition.slug,
        title: item.edition.title,
        chapterTitle: item.chapterTitle,
        chapterNumber: item.chapterNumber,
        orderIndex: index + 1,
        locale: item.edition.locale,
        status: item.edition.status,
        charCount: metrics.totalChars,
        readingMinutes: metrics.estimatedReadingMinutes,
        updatedAt:
          item.edition.updatedAt ??
          item.edition.publishedAt ??
          item.edition.createdAt ??
          "",
        prevSlug: prev,
        nextSlug: next,
      };
    });

    const publishedCount = chapters.filter(
      (ch) => ch.status === "published",
    ).length;
    const draftCount = chapters.length - publishedCount;
    const totalChars = chapters.reduce((sum, ch) => sum + ch.charCount, 0);
    const totalReadingMinutes = chapters.reduce(
      (sum, ch) => sum + ch.readingMinutes,
      0,
    );

    dossiers.push({
      seriesKey,
      seriesTitle: bucket.seriesTitle,
      locale: bucket.locale,
      chapters,
      publishedCount,
      draftCount,
      totalChars,
      totalReadingMinutes,
    });
  }

  dossiers.sort(
    (a, b) =>
      b.chapters.length - a.chapters.length ||
      a.seriesTitle.localeCompare(b.seriesTitle),
  );
  return dossiers;
}

function sanitizeInlineMarkdown(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export function exportSeriesDossierMarkdown(
  dossier: LiterarySeriesDossier,
): string {
  const pathPrefix = dossier.locale === "en" ? "/en/articles/" : "/articles/";
  const lines: string[] = [
    `# ${sanitizeInlineMarkdown(dossier.seriesTitle)}`,
    ``,
    `- 语言版本：${dossier.locale}`,
    `- 章节总数：${dossier.chapters.length}（已发表 ${dossier.publishedCount} / 草稿 ${dossier.draftCount}）`,
    `- 总字数：${dossier.totalChars.toLocaleString("en-US")} 字`,
    `- 预计整辑阅读时长：约 ${dossier.totalReadingMinutes} 分钟`,
    ``,
    `## 目录`,
    ``,
    ...dossier.chapters.map((chapter) => {
      const badge = chapter.status === "published" ? "已发表" : "草稿";
      const numLabel = String(chapter.orderIndex).padStart(2, "0");
      return `${numLabel}. **${sanitizeInlineMarkdown(chapter.chapterTitle)}**（${badge} · ${chapter.charCount} 字 · 约 ${chapter.readingMinutes} 分钟） — \`${pathPrefix}${chapter.slug}\``;
    }),
    "",
  ];
  return lines.join("\n");
}
