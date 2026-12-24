import type { WorkType } from "../content.ts";
import {
  analyzeTextComposition,
  evaluateEditorialReadiness,
  type AuthoringWorkSnapshot,
  type EditorialReadinessReport,
} from "./editorial-readiness.ts";

/**
 * Pure creator publication analytics & portfolio insights engine.
 *
 * Transforms an author's multi-locale editions (published + drafts) into
 * publication KPIs, monthly velocity time-series, tri-locale edition parity
 * matrices, work-type breakdowns, publishing streaks, and exportable reports.
 */
export type EditionLocale = "zh-CN" | "zh-TW" | "en";
export const ALL_EDITION_LOCALES: readonly EditionLocale[] = [
  "zh-CN",
  "zh-TW",
  "en",
];

export type MonthlyVelocityBucket = {
  month: string; // YYYY-MM
  publishedCount: number;
  draftCount: number;
  totalCount: number;
  totalChars: number;
  relativeHeightPct: number; // 0..100 for CSS-driven bar height tiers
};

export type EditionParityState = "published" | "draft" | "missing";

export type EditionParityRow = {
  workId: string;
  slug: string;
  primaryTitle: string;
  workType: WorkType;
  locales: Record<EditionLocale, EditionParityState>;
  missingCount: number;
  updatedAt: string;
};

export type WorkTypeBreakdownRow = {
  workType: WorkType;
  workCount: number;
  publishedCount: number;
  draftCount: number;
  totalChars: number;
  sharePct: number;
};

export type PortfolioKpis = {
  uniqueWorks: number;
  publishedWorks: number;
  draftWorks: number;
  totalEditions: number;
  publishedEditions: number;
  draftEditions: number;
  totalChars: number;
  totalReadingMinutes: number;
  totalReadingHours: number;
  averageReadinessScore: number;
  activeMonthStreak: number;
  triLocaleCompleteWorks: number;
};

export type CreatorPortfolioAnalytics = {
  kpis: PortfolioKpis;
  velocity: MonthlyVelocityBucket[];
  parityRows: EditionParityRow[];
  workTypeBreakdown: WorkTypeBreakdownRow[];
  readinessReports: EditorialReadinessReport[];
};

function resolveWorkTimestamp(work: AuthoringWorkSnapshot): string {
  return work.publishedAt ?? work.updatedAt ?? work.createdAt ?? "";
}

function parseTimestampMs(isoTimestamp: string): number {
  if (!isoTimestamp) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(isoTimestamp);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function compareTimestampDesc(a: string, b: string): number {
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (aMs !== bMs) return bMs - aMs;
  return b.localeCompare(a);
}

function extractMonthKey(isoTimestamp: string): string | null {
  const parsed = parseTimestampMs(isoTimestamp);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 7);
}

function resolveWorkType(work: AuthoringWorkSnapshot): WorkType {
  if (
    work.workType === "novel" ||
    work.workType === "poetry" ||
    work.workType === "other"
  ) {
    return work.workType;
  }
  return "other";
}

function buildRecentMonthKeys(referenceMonth: string, count: number): string[] {
  const [yearText, monthText] = referenceMonth.split("-");
  let year = Number(yearText);
  let month = Number(monthText);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    return [];
  }
  const result: string[] = [];
  for (let index = 0; index < count; index += 1) {
    result.unshift(
      `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`,
    );
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
  }
  return result;
}

function computeActiveStreak(
  activeMonths: ReadonlySet<string>,
  referenceMonth: string | null,
): number {
  if (!referenceMonth || activeMonths.size === 0) return 0;
  const [yearText, monthText] = referenceMonth.split("-");
  let year = Number(yearText);
  let month = Number(monthText);
  if (!Number.isInteger(year) || !Number.isInteger(month)) return 0;

  let streak = 0;
  while (streak < 120) {
    const key = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
    if (!activeMonths.has(key)) break;
    streak += 1;
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
  }
  return streak;
}

export function computeCreatorPortfolioAnalytics(
  editions: readonly AuthoringWorkSnapshot[],
  options: { now?: Date; velocityMonths?: number } = {},
): CreatorPortfolioAnalytics {
  const velocityMonths = Math.max(
    1,
    Math.min(24, options.velocityMonths ?? 12),
  );
  const dedupedEditions = new Map<string, AuthoringWorkSnapshot>();
  for (const edition of editions) {
    const key = `${edition.id}::${edition.locale}`;
    const existing = dedupedEditions.get(key);
    if (!existing) {
      dedupedEditions.set(key, edition);
      continue;
    }
    const existingMs = parseTimestampMs(resolveWorkTimestamp(existing));
    const candidateMs = parseTimestampMs(resolveWorkTimestamp(edition));
    if (
      candidateMs > existingMs ||
      (candidateMs === existingMs &&
        edition.status === "published" &&
        existing.status !== "published")
    ) {
      dedupedEditions.set(key, edition);
    }
  }
  const uniqueEditions = [...dedupedEditions.values()];

  const groupedByWork = new Map<string, AuthoringWorkSnapshot[]>();
  const compositionByEdition = new Map<
    AuthoringWorkSnapshot,
    ReturnType<typeof analyzeTextComposition>
  >();
  const readinessReports: EditorialReadinessReport[] = [];

  let totalChars = 0;
  let totalReadingMinutes = 0;
  let publishedEditions = 0;
  let draftEditions = 0;

  const activeMonths = new Set<string>();
  const monthBuckets = new Map<
    string,
    { published: number; draft: number; chars: number }
  >();

  for (const edition of uniqueEditions) {
    const group = groupedByWork.get(edition.id) ?? [];
    group.push(edition);
    groupedByWork.set(edition.id, group);

    const report = evaluateEditorialReadiness(edition);
    readinessReports.push(report);

    const metrics = analyzeTextComposition(edition.contentBlocks);
    compositionByEdition.set(edition, metrics);
    totalChars += metrics.totalChars;
    totalReadingMinutes += metrics.estimatedReadingMinutes;

    if (edition.status === "published") {
      publishedEditions += 1;
    } else {
      draftEditions += 1;
    }

    const monthKey = extractMonthKey(resolveWorkTimestamp(edition));
    if (monthKey) {
      activeMonths.add(monthKey);
      const bucket = monthBuckets.get(monthKey) ?? {
        published: 0,
        draft: 0,
        chars: 0,
      };
      if (edition.status === "published") bucket.published += 1;
      else bucket.draft += 1;
      bucket.chars += metrics.totalChars;
      monthBuckets.set(monthKey, bucket);
    }
  }

  // Work-level aggregation & parity matrix
  const parityRows: EditionParityRow[] = [];
  let publishedWorks = 0;
  let draftWorks = 0;
  let triLocaleCompleteWorks = 0;

  const workTypeTotals: Record<
    WorkType,
    {
      workCount: number;
      publishedCount: number;
      draftCount: number;
      totalChars: number;
    }
  > = {
    novel: { workCount: 0, publishedCount: 0, draftCount: 0, totalChars: 0 },
    poetry: { workCount: 0, publishedCount: 0, draftCount: 0, totalChars: 0 },
    other: { workCount: 0, publishedCount: 0, draftCount: 0, totalChars: 0 },
  };

  for (const [workId, workEditions] of groupedByWork.entries()) {
    const locales: Record<EditionLocale, EditionParityState> = {
      "zh-CN": "missing",
      "zh-TW": "missing",
      en: "missing",
    };

    let hasPublished = false;
    let latestUpdated = "";
    let latestUpdatedMs = Number.NEGATIVE_INFINITY;
    let primaryEdition = workEditions[0]!;
    let workChars = 0;

    for (const edition of workEditions) {
      locales[edition.locale] = edition.status;
      if (edition.status === "published") hasPublished = true;
      const ts = resolveWorkTimestamp(edition);
      const tsMs = parseTimestampMs(ts);
      if (
        tsMs > latestUpdatedMs ||
        (tsMs === latestUpdatedMs && ts > latestUpdated)
      ) {
        latestUpdated = ts;
        latestUpdatedMs = tsMs;
      }
      if (edition.locale === "zh-CN") primaryEdition = edition;
      workChars +=
        compositionByEdition.get(edition)?.totalChars ??
        analyzeTextComposition(edition.contentBlocks).totalChars;
    }

    if (hasPublished) publishedWorks += 1;
    else draftWorks += 1;

    const missingCount = ALL_EDITION_LOCALES.filter(
      (loc) => locales[loc] === "missing",
    ).length;
    if (missingCount === 0) triLocaleCompleteWorks += 1;

    const workType = resolveWorkType(primaryEdition);
    workTypeTotals[workType].workCount += 1;
    if (hasPublished) workTypeTotals[workType].publishedCount += 1;
    else workTypeTotals[workType].draftCount += 1;
    workTypeTotals[workType].totalChars += workChars;

    parityRows.push({
      workId,
      slug: primaryEdition.slug,
      primaryTitle:
        primaryEdition.title.trim() || primaryEdition.slug || workId,
      workType,
      locales,
      missingCount,
      updatedAt: latestUpdated,
    });
  }

  parityRows.sort(
    (a, b) =>
      compareTimestampDesc(a.updatedAt, b.updatedAt) ||
      a.primaryTitle.localeCompare(b.primaryTitle),
  );

  // Monthly velocity series anchored to the newest active month or `now`
  const sortedActiveMonths = [...activeMonths].sort();
  const latestActiveMonth =
    sortedActiveMonths[sortedActiveMonths.length - 1] ?? null;
  const referenceMonth = options.now
    ? options.now.toISOString().slice(0, 7)
    : latestActiveMonth;
  const timelineKeys = referenceMonth
    ? buildRecentMonthKeys(referenceMonth, velocityMonths)
    : [];
  const rawCounts = timelineKeys.map((month) => {
    const bucket = monthBuckets.get(month);
    return bucket ? bucket.published + bucket.draft : 0;
  });
  const maxMonthCount = Math.max(1, ...rawCounts);

  const velocity: MonthlyVelocityBucket[] = timelineKeys.map((month) => {
    const bucket = monthBuckets.get(month) ?? {
      published: 0,
      draft: 0,
      chars: 0,
    };
    const totalCount = bucket.published + bucket.draft;
    return {
      month,
      publishedCount: bucket.published,
      draftCount: bucket.draft,
      totalCount,
      totalChars: bucket.chars,
      relativeHeightPct:
        totalCount > 0
          ? Math.max(12, Math.round((totalCount / maxMonthCount) * 100))
          : 0,
    };
  });

  const uniqueWorks = groupedByWork.size;
  const workTypeBreakdown: WorkTypeBreakdownRow[] = (
    ["novel", "poetry", "other"] as const
  ).map((workType) => {
    const stats = workTypeTotals[workType];
    return {
      workType,
      workCount: stats.workCount,
      publishedCount: stats.publishedCount,
      draftCount: stats.draftCount,
      totalChars: stats.totalChars,
      sharePct:
        uniqueWorks > 0 ? Math.round((stats.workCount / uniqueWorks) * 100) : 0,
    };
  });

  const averageReadinessScore =
    readinessReports.length > 0
      ? Math.round(
          readinessReports.reduce((sum, item) => sum + item.score, 0) /
            readinessReports.length,
        )
      : 0;

  const activeMonthStreak = computeActiveStreak(
    activeMonths,
    latestActiveMonth,
  );

  return {
    kpis: {
      uniqueWorks,
      publishedWorks,
      draftWorks,
      totalEditions: uniqueEditions.length,
      publishedEditions,
      draftEditions,
      totalChars,
      totalReadingMinutes,
      totalReadingHours: Math.round((totalReadingMinutes / 60) * 10) / 10,
      averageReadinessScore,
      activeMonthStreak,
      triLocaleCompleteWorks,
    },
    velocity,
    parityRows,
    workTypeBreakdown,
    readinessReports,
  };
}

function escapeCsvCell(value: string | number): string {
  const raw = String(value);
  // Neutralize formula injection in spreadsheet tools even with leading whitespace/control chars
  const safe =
    /^[\s\u0000-\u001f\u007f]*[=+\-@]|^[\t\r\n\u0000-\u001f\u007f]/.test(raw)
      ? `'${raw}`
      : raw;
  if (/[",\n\r\t]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeMarkdownTableCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

export function exportPortfolioCsv(
  analytics: CreatorPortfolioAnalytics,
): string {
  const header = [
    "Work ID",
    "Title",
    "Slug",
    "Type",
    "zh-CN",
    "zh-TW",
    "en",
    "Missing Locales",
    "Updated At",
  ];
  const rows = analytics.parityRows.map((row) =>
    [
      row.workId,
      row.primaryTitle,
      row.slug,
      row.workType,
      row.locales["zh-CN"],
      row.locales["zh-TW"],
      row.locales.en,
      row.missingCount,
      row.updatedAt,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  return [header.join(","), ...rows].join("\n") + "\n";
}

export function exportPortfolioMarkdown(
  analytics: CreatorPortfolioAnalytics,
  options: { authorName?: string; generatedAt?: string } = {},
): string {
  const { kpis, workTypeBreakdown, parityRows } = analytics;
  const authorLine = options.authorName
    ? `作者：${options.authorName}`
    : "作者：无浪潮创作者";
  const generatedAt =
    options.generatedAt ?? new Date().toISOString().slice(0, 10);

  const lines: string[] = [
    `# 创作洞察与出版体检报告`,
    ``,
    `- ${authorLine}`,
    `- 生成日期：${generatedAt}`,
    ``,
    `## 核心指标`,
    ``,
    `- 作品总数：${kpis.uniqueWorks}（已发表 ${kpis.publishedWorks} / 草稿 ${kpis.draftWorks}）`,
    `- 语言版本数：${kpis.totalEditions}（三语完备作品 ${kpis.triLocaleCompleteWorks} 篇）`,
    `- 累计正文规模：${kpis.totalChars.toLocaleString("en-US")} 字（总阅读时长约 ${kpis.totalReadingHours} 小时）`,
    `- 平均出版完备度：${kpis.averageReadinessScore} / 100`,
    `- 连续创作月数：${kpis.activeMonthStreak} 个月`,
    ``,
    `## 体裁分布`,
    ``,
    `| 体裁 | 作品数 | 已发表 | 草稿 | 字数 | 占比 |`,
    `| --- | ---: | ---: | ---: | ---: | ---: |`,
    ...workTypeBreakdown.map(
      (row) =>
        `| ${row.workType} | ${row.workCount} | ${row.publishedCount} | ${row.draftCount} | ${row.totalChars} | ${row.sharePct}% |`,
    ),
    ``,
    `## 多语言版本矩阵`,
    ``,
    `| 作品 | Slug | zh-CN | zh-TW | en | 缺失数 |`,
    `| --- | --- | --- | --- | --- | ---: |`,
    ...parityRows.map(
      (row) =>
        `| ${escapeMarkdownTableCell(row.primaryTitle)} | ${escapeMarkdownTableCell(row.slug)} | ${row.locales["zh-CN"]} | ${row.locales["zh-TW"]} | ${row.locales.en} | ${row.missingCount} |`,
    ),
    "",
  ];
  return lines.join("\n");
}
