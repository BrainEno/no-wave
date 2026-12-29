/**
 * Serialized Works / Chapter Progression & Anthology Reader Engine.
 *
 * Models serialized literary works (novels, essay cycles, poetry sequences,
 * translated dossiers) with:
 * - Deterministic chapter ordering & sequence integrity diagnostics
 * - CJK/Latin cumulative & remaining reading-time estimation
 * - Local reader progress persistence (`nw-series-progress-v1:<seriesSlug>`)
 * - Compact TOC windowing for long multi-chapter serials
 * - Full-series compilation into a single standards-compliant EPUB 3.3 book
 */

import type { ArticleContentBlock, ArticleView, Locale } from "../content.ts";
import {
  extractChapterNumber,
  extractSeriesSignal,
} from "../creator/series-dossier.ts";
import { readingMinutes, textLength } from "../reading.ts";
import { buildEpubPackage, type BuiltEpubPackage } from "./epub-builder.ts";
import type {
  IssueEntryInput,
  LiteraryIssueDraft,
  LiterarySectionKind,
} from "./issue-curation.ts";

export type SeriesStatus = "ongoing" | "completed" | "hiatus";

export interface SeriesAuthor {
  readonly username: string;
  readonly displayName: string;
  readonly bio?: string;
}

export interface SeriesChapterInput {
  readonly slug: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly chapterNumber: number;
  readonly publishedAt?: string;
  readonly locale: Locale;
  readonly workType: string;
  readonly wordCount: number;
  readonly readingMinutes?: number;
  readonly excerpt?: string;
  readonly paragraphs?: readonly string[];
  readonly footnotes?: readonly { readonly id: string; readonly text: string }[];
}

export interface LiterarySeriesManifest {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly description?: string;
  readonly status: SeriesStatus;
  readonly locale: Locale;
  readonly author: SeriesAuthor;
  readonly publisherName?: string;
  readonly siteOrigin?: string;
  readonly chapters: readonly SeriesChapterInput[];
}

export interface SeriesSequenceDiagnostic {
  readonly code:
    | "EMPTY_SERIES"
    | "NON_POSITIVE_CHAPTER"
    | "DUPLICATE_CHAPTER_NUMBER"
    | "DUPLICATE_SLUG"
    | "GAP_IN_SEQUENCE";
  readonly chapterNumber?: number;
  readonly slug?: string;
  readonly detail: string;
}

export interface SeriesSequenceAudit {
  readonly valid: boolean;
  readonly orderedChapters: readonly SeriesChapterInput[];
  readonly missingNumbers: readonly number[];
  readonly diagnostics: readonly SeriesSequenceDiagnostic[];
}

export interface SeriesReaderProgress {
  readonly version: 1;
  readonly seriesSlug: string;
  readonly completedSlugs: readonly string[];
  readonly lastVisitedSlug?: string;
  readonly updatedAt: string;
}

export interface SeriesMetrics {
  readonly totalChapters: number;
  readonly totalWords: number;
  readonly totalReadingMinutes: number;
  readonly completedCount: number;
  readonly completionRatio: number;
  readonly completionPercent: number;
  readonly remainingReadingMinutes: number;
  readonly currentIndex: number;
  readonly currentChapter: SeriesChapterInput | null;
  readonly previousChapter: SeriesChapterInput | null;
  readonly nextChapter: SeriesChapterInput | null;
  readonly resumeChapter: SeriesChapterInput | null;
}

export interface SeriesTocWindow {
  readonly items: readonly SeriesChapterInput[];
  readonly truncatedBefore: number;
  readonly truncatedAfter: number;
}

export interface CompiledSeriesEpub {
  readonly filename: string;
  readonly identifier: string;
  readonly chapterCount: number;
  readonly totalWords: number;
  readonly archiveBytes: Uint8Array;
  readonly pkg: BuiltEpubPackage;
}

const PROGRESS_STORAGE_PREFIX = "nw-series-progress-v1:";
const DEFAULT_SITE_ORIGIN = "https://nowave.press";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function getBrowserStorage(): StorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/** Stable sort for serialized chapters by `chapterNumber`, then `publishedAt`, then `slug`. */
export function sortSeriesChapters(
  chapters: readonly SeriesChapterInput[],
): SeriesChapterInput[] {
  return [...chapters].sort((a, b) => {
    if (a.chapterNumber !== b.chapterNumber) {
      return a.chapterNumber - b.chapterNumber;
    }
    const timeA = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const timeB = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
      return timeA - timeB;
    }
    return a.slug.localeCompare(b.slug);
  });
}

/** Audits chapter numbering integrity: empty series, non-positive numbers, duplicates, and gaps. */
export function validateSeriesSequence(
  manifest: LiterarySeriesManifest,
): SeriesSequenceAudit {
  const diagnostics: SeriesSequenceDiagnostic[] = [];
  const ordered = sortSeriesChapters(manifest.chapters);

  if (ordered.length === 0) {
    diagnostics.push({
      code: "EMPTY_SERIES",
      detail: "Series contains no chapters.",
    });
    return {
      valid: false,
      orderedChapters: [],
      missingNumbers: [],
      diagnostics,
    };
  }

  const seenNumbers = new Set<number>();
  const seenSlugs = new Set<string>();

  for (const ch of ordered) {
    if (!Number.isInteger(ch.chapterNumber) || ch.chapterNumber <= 0) {
      diagnostics.push({
        code: "NON_POSITIVE_CHAPTER",
        chapterNumber: ch.chapterNumber,
        slug: ch.slug,
        detail: `Chapter "${ch.slug}" has invalid chapterNumber ${ch.chapterNumber}.`,
      });
    } else if (seenNumbers.has(ch.chapterNumber)) {
      diagnostics.push({
        code: "DUPLICATE_CHAPTER_NUMBER",
        chapterNumber: ch.chapterNumber,
        slug: ch.slug,
        detail: `Duplicate chapter number ${ch.chapterNumber} on "${ch.slug}".`,
      });
    } else {
      seenNumbers.add(ch.chapterNumber);
    }

    if (seenSlugs.has(ch.slug)) {
      diagnostics.push({
        code: "DUPLICATE_SLUG",
        chapterNumber: ch.chapterNumber,
        slug: ch.slug,
        detail: `Duplicate chapter slug "${ch.slug}".`,
      });
    } else {
      seenSlugs.add(ch.slug);
    }
  }

  const positiveNumbers = [...seenNumbers].sort((a, b) => a - b);
  const missingNumbers: number[] = [];
  if (positiveNumbers.length > 0) {
    const maxNum = positiveNumbers[positiveNumbers.length - 1]!;
    for (let n = 1; n <= maxNum; n += 1) {
      if (!seenNumbers.has(n)) {
        missingNumbers.push(n);
        diagnostics.push({
          code: "GAP_IN_SEQUENCE",
          chapterNumber: n,
          detail: `Missing chapter #${n} in sequence 1..${maxNum}.`,
        });
      }
    }
  }

  const hasFatal = diagnostics.some(
    (d) =>
      d.code === "EMPTY_SERIES" ||
      d.code === "NON_POSITIVE_CHAPTER" ||
      d.code === "DUPLICATE_CHAPTER_NUMBER" ||
      d.code === "DUPLICATE_SLUG",
  );

  return {
    valid: !hasFatal && missingNumbers.length === 0,
    orderedChapters: ordered,
    missingNumbers,
    diagnostics,
  };
}

function chapterMinutes(ch: SeriesChapterInput): number {
  if (typeof ch.readingMinutes === "number" && ch.readingMinutes > 0) {
    return Math.round(ch.readingMinutes);
  }
  return readingMinutes(Math.max(0, ch.wordCount), ch.locale);
}

/**
 * Computes cumulative words, reading time, remaining time, completion ratio,
 * prev/next pointers, and smart resume chapter for a serialized work.
 */
export function computeSeriesMetrics(
  manifest: LiterarySeriesManifest,
  currentSlug?: string,
  completedSlugs: readonly string[] = [],
  lastVisitedSlug?: string,
): SeriesMetrics {
  const ordered = sortSeriesChapters(manifest.chapters);
  const validSlugSet = new Set(ordered.map((c) => c.slug));
  const completedSet = new Set(completedSlugs.filter((s) => validSlugSet.has(s)));

  let totalWords = 0;
  let totalReadingMinutes = 0;
  let remainingReadingMinutes = 0;

  for (const ch of ordered) {
    const words = Math.max(0, ch.wordCount);
    const mins = chapterMinutes(ch);
    totalWords += words;
    totalReadingMinutes += mins;
    if (!completedSet.has(ch.slug)) {
      remainingReadingMinutes += mins;
    }
  }

  const totalChapters = ordered.length;
  const completedCount = completedSet.size;
  const completionRatio = totalChapters > 0 ? completedCount / totalChapters : 0;
  const completionPercent = Math.round(completionRatio * 100);

  const currentIndex = currentSlug
    ? ordered.findIndex((c) => c.slug === currentSlug)
    : -1;
  const currentChapter = currentIndex >= 0 ? ordered[currentIndex]! : null;
  const previousChapter = currentIndex > 0 ? ordered[currentIndex - 1]! : null;
  const nextChapter =
    currentIndex >= 0 && currentIndex < ordered.length - 1
      ? ordered[currentIndex + 1]!
      : null;

  let resumeChapter: SeriesChapterInput | null = null;
  if (lastVisitedSlug && validSlugSet.has(lastVisitedSlug) && !completedSet.has(lastVisitedSlug)) {
    resumeChapter = ordered.find((c) => c.slug === lastVisitedSlug) ?? null;
  }
  if (!resumeChapter) {
    resumeChapter = ordered.find((c) => !completedSet.has(c.slug)) ?? ordered[0] ?? null;
  }

  return {
    totalChapters,
    totalWords,
    totalReadingMinutes,
    completedCount,
    completionRatio,
    completionPercent,
    remainingReadingMinutes,
    currentIndex,
    currentChapter,
    previousChapter,
    nextChapter,
    resumeChapter,
  };
}

/** Slices a compact TOC window around the active chapter for long serialized works. */
export function buildSeriesWindow(
  manifest: LiterarySeriesManifest,
  currentSlug: string,
  windowSize = 7,
): SeriesTocWindow {
  const ordered = sortSeriesChapters(manifest.chapters);
  const clampedSize = Math.max(3, Math.floor(windowSize));
  if (ordered.length <= clampedSize) {
    return { items: ordered, truncatedBefore: 0, truncatedAfter: 0 };
  }

  const idx = Math.max(
    0,
    ordered.findIndex((c) => c.slug === currentSlug),
  );
  const half = Math.floor(clampedSize / 2);
  let start = Math.max(0, idx - half);
  let end = start + clampedSize;
  if (end > ordered.length) {
    end = ordered.length;
    start = Math.max(0, end - clampedSize);
  }

  return {
    items: ordered.slice(start, end),
    truncatedBefore: start,
    truncatedAfter: ordered.length - end,
  };
}

export function loadSeriesProgress(
  seriesSlug: string,
  storage: StorageLike | null = getBrowserStorage(),
): SeriesReaderProgress {
  const empty: SeriesReaderProgress = {
    version: 1,
    seriesSlug,
    completedSlugs: [],
    updatedAt: new Date(0).toISOString(),
  };
  if (!storage || !seriesSlug) return empty;
  try {
    const raw = storage.getItem(`${PROGRESS_STORAGE_PREFIX}${seriesSlug}`);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<SeriesReaderProgress>;
    if (parsed.version !== 1 || !Array.isArray(parsed.completedSlugs)) {
      return empty;
    }
    const deduped = Array.from(
      new Set(parsed.completedSlugs.filter((s): s is string => typeof s === "string" && s.length > 0)),
    );
    return {
      version: 1,
      seriesSlug,
      completedSlugs: deduped,
      lastVisitedSlug: typeof parsed.lastVisitedSlug === "string" ? parsed.lastVisitedSlug : undefined,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return empty;
  }
}

export function saveSeriesProgress(
  progress: SeriesReaderProgress,
  storage: StorageLike | null = getBrowserStorage(),
): SeriesReaderProgress {
  const normalized: SeriesReaderProgress = {
    version: 1,
    seriesSlug: progress.seriesSlug,
    completedSlugs: Array.from(new Set(progress.completedSlugs)),
    lastVisitedSlug: progress.lastVisitedSlug,
    updatedAt: progress.updatedAt || new Date().toISOString(),
  };
  if (storage) {
    try {
      storage.setItem(
        `${PROGRESS_STORAGE_PREFIX}${normalized.seriesSlug}`,
        JSON.stringify(normalized),
      );
    } catch {
      // Ignore quota / private-browsing storage errors.
    }
  }
  return normalized;
}

export function toggleChapterCompleted(
  seriesSlug: string,
  chapterSlug: string,
  storage: StorageLike | null = getBrowserStorage(),
  nowIso: string = new Date().toISOString(),
): SeriesReaderProgress {
  const current = loadSeriesProgress(seriesSlug, storage);
  const exists = current.completedSlugs.includes(chapterSlug);
  const nextCompleted = exists
    ? current.completedSlugs.filter((s) => s !== chapterSlug)
    : [...current.completedSlugs, chapterSlug];
  return saveSeriesProgress(
    {
      version: 1,
      seriesSlug,
      completedSlugs: nextCompleted,
      lastVisitedSlug: chapterSlug,
      updatedAt: nowIso,
    },
    storage,
  );
}

function mapSeriesWorkType(workType: string): LiterarySectionKind {
  switch (workType.toLowerCase()) {
    case "poetry":
      return "poetry";
    case "fiction":
      return "fiction";
    case "criticism":
      return "criticism";
    case "translation":
      return "translation";
    case "interview":
      return "interview";
    default:
      return "essay";
  }
}

function safeSeriesFilename(slug: string, locale: Locale): string {
  const safe = slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const lang = locale === "zh-CN" ? "zh" : "en";
  return `nowave-series-${safe || "anthology"}-${lang}.epub`;
}

/**
 * Compiles an entire serialized work into a single standards-compliant EPUB 3.3
 * book using No Wave's `buildEpubPackage` engine.
 */
export function compileSeriesToEpub(
  manifest: LiterarySeriesManifest,
): CompiledSeriesEpub {
  const ordered = sortSeriesChapters(manifest.chapters);
  const publisherName =
    manifest.publisherName ??
    (manifest.locale === "zh-CN" ? "无浪潮 · No Wave" : "No Wave Press");
  const siteOrigin = (manifest.siteOrigin ?? DEFAULT_SITE_ORIGIN).replace(/\/+$/, "");

  const latestDate =
    ordered
      .map((c) => c.publishedAt)
      .filter((d): d is string => Boolean(d))
      .sort()
      .pop()
      ?.slice(0, 10) ?? "2026-01-01";

  const entries: IssueEntryInput[] = ordered.map((ch) => {
    const paragraphs =
      ch.paragraphs && ch.paragraphs.length > 0
        ? ch.paragraphs
        : ch.excerpt
          ? [ch.excerpt]
          : [ch.title];
    return {
      id: `ch-${ch.chapterNumber}-${ch.slug}`,
      slug: ch.slug,
      title:
        manifest.locale === "zh-CN"
          ? `第 ${ch.chapterNumber} 章 · ${ch.title}`
          : `Chapter ${ch.chapterNumber}: ${ch.title}`,
      subtitle: ch.subtitle,
      standfirst: ch.excerpt,
      locale: ch.locale,
      section: mapSeriesWorkType(ch.workType),
      contributors: [
        {
          username: manifest.author.username,
          displayName: manifest.author.displayName,
          role: "author",
          bio: manifest.author.bio,
        },
      ],
      publishedAt: ch.publishedAt?.slice(0, 10),
      wordCount: Math.max(0, ch.wordCount),
      readingMinutes: chapterMinutes(ch),
      paragraphs,
      footnotes: ch.footnotes,
    };
  });

  const draft: LiteraryIssueDraft = {
    id: `series-${manifest.id}`,
    slug: manifest.slug,
    title: manifest.title,
    subtitle: manifest.subtitle ?? manifest.author.displayName,
    volumeNumber: 1,
    issueNumber: Math.max(1, ordered.length),
    publicationDate: latestDate,
    locale: manifest.locale,
    publisherName,
    siteOrigin,
    editorialNote: manifest.description,
    colophonNote:
      manifest.locale === "zh-CN"
        ? `连载合集共收录 ${ordered.length} 章，由 ${publisherName} 合辑排印。`
        : `Serialized anthology compiling ${ordered.length} chapters, typeset by ${publisherName}.`,
    editors: [
      {
        username: manifest.author.username,
        displayName: manifest.author.displayName,
        role: "author",
      },
    ],
    entries:
      entries.length > 0
        ? entries
        : [
            {
              id: "ch-placeholder",
              slug: manifest.slug,
              title: manifest.title,
              locale: manifest.locale,
              section: "essay",
              contributors: [
                {
                  username: manifest.author.username,
                  displayName: manifest.author.displayName,
                  role: "author",
                },
              ],
              wordCount: 0,
              paragraphs: [manifest.description ?? manifest.title],
            },
          ],
  };

  const pkg = buildEpubPackage(draft);
  const totalWords = ordered.reduce((sum, ch) => sum + Math.max(0, ch.wordCount), 0);

  return {
    filename: safeSeriesFilename(manifest.slug, manifest.locale),
    identifier: pkg.identifier,
    chapterCount: ordered.length,
    totalWords,
    archiveBytes: pkg.archiveBytes,
    pkg,
  };
}

function normalizeSeriesGroupKey(seriesTitle: string, locale: Locale): string {
  return `${locale}:${seriesTitle.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

function stableSeriesSlug(authorUsername: string, seriesTitle: string, firstSlug: string): string {
  const asciiTitle = seriesTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (asciiTitle.length >= 2) {
    return `${authorUsername}-${asciiTitle}`.slice(0, 72);
  }
  const slugBase = firstSlug
    .toLowerCase()
    .replace(/-\d{1,3}$/, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slugBase.length >= 2) {
    return `${authorUsername}-${slugBase}`.slice(0, 72);
  }
  let hash = 2166136261;
  for (let i = 0; i < seriesTitle.length; i += 1) {
    hash ^= seriesTitle.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${authorUsername}-series-${(hash >>> 0).toString(36)}`;
}

function extractBlockParagraphs(blocks: readonly ArticleContentBlock[], fallback?: string): string[] {
  const out: string[] = [];
  for (const block of blocks) {
    if (block.type === "paragraph" || block.type === "quote" || block.type === "heading") {
      const trimmed = block.text.trim();
      if (trimmed) out.push(trimmed);
    } else if (block.type === "list") {
      for (const item of block.items) {
        const trimmed = item.trim();
        if (trimmed) out.push(trimmed);
      }
    }
  }
  if (out.length === 0 && fallback?.trim()) {
    out.push(fallback.trim());
  }
  return out;
}

/**
 * Derives a real `LiterarySeriesManifest` for an article from same-author
 * published peers using the shared `series-dossier` signal rules.
 *
 * Returns `null` when the article is standalone (no series signal or fewer than
 * 2 chapters by the same author in the same locale), so standalone articles
 * never show synthetic series chrome.
 */
export function deriveArticleSeriesManifest(
  article: ArticleView,
  peerArticles: readonly ArticleView[],
): LiterarySeriesManifest | null {
  const anchorSignal = extractSeriesSignal(article.title, article.slug);
  if (!anchorSignal) return null;

  const targetKey = normalizeSeriesGroupKey(anchorSignal.seriesTitle, article.locale);
  const bySlug = new Map<string, ArticleView>();
  bySlug.set(article.slug, article);
  for (const peer of peerArticles) {
    if (
      peer.author.username !== article.author.username ||
      peer.locale !== article.locale
    ) {
      continue;
    }
    if (!bySlug.has(peer.slug)) {
      bySlug.set(peer.slug, peer);
    }
  }

  const matched: Array<{
    article: ArticleView;
    chapterTitle: string;
    extractedNumber: number | null;
  }> = [];

  for (const candidate of bySlug.values()) {
    const signal = extractSeriesSignal(candidate.title, candidate.slug);
    if (!signal) continue;
    if (normalizeSeriesGroupKey(signal.seriesTitle, candidate.locale) !== targetKey) {
      continue;
    }
    matched.push({
      article: candidate,
      chapterTitle: signal.chapterTitle,
      extractedNumber: extractChapterNumber(candidate.title, candidate.slug),
    });
  }

  if (matched.length < 2) return null;

  matched.sort((a, b) => {
    if (
      a.extractedNumber !== null &&
      b.extractedNumber !== null &&
      a.extractedNumber !== b.extractedNumber
    ) {
      return a.extractedNumber - b.extractedNumber;
    }
    if (a.extractedNumber !== null && b.extractedNumber === null) return -1;
    if (a.extractedNumber === null && b.extractedNumber !== null) return 1;
    return (
      a.article.publishedAt.localeCompare(b.article.publishedAt) ||
      a.article.slug.localeCompare(b.article.slug)
    );
  });

  const allUniquePositive =
    matched.every(
      (item) =>
        item.extractedNumber !== null &&
        Number.isInteger(item.extractedNumber) &&
        item.extractedNumber > 0,
    ) &&
    new Set(matched.map((item) => item.extractedNumber)).size === matched.length;

  const chapters: SeriesChapterInput[] = matched.map((item, idx) => {
    const wordCount =
      item.article.listPreview?.length ??
      textLength(item.article.contentBlocks, item.article.locale);
    return {
      slug: item.article.slug,
      title: item.chapterTitle || item.article.title,
      chapterNumber: allUniquePositive ? item.extractedNumber! : idx + 1,
      publishedAt: item.article.publishedAt,
      locale: item.article.locale,
      workType: item.article.workType,
      wordCount,
      readingMinutes: readingMinutes(wordCount, item.article.locale),
      excerpt: item.article.description || undefined,
      paragraphs: extractBlockParagraphs(
        item.article.contentBlocks,
        item.article.description,
      ),
    };
  });

  const slug = stableSeriesSlug(
    article.author.username,
    anchorSignal.seriesTitle,
    chapters[0]!.slug,
  );

  return {
    id: `series-${slug}`,
    slug,
    title: anchorSignal.seriesTitle,
    status: "ongoing",
    locale: article.locale,
    author: {
      username: article.author.username,
      displayName: article.author.displayName,
      bio: article.author.bio || undefined,
    },
    chapters,
  };
}
