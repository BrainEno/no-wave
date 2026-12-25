/**
 * Serialized Literature & Multi-Chapter Publication Planner.
 *
 * Designed for serialized novels, linked essay sequences, and seasonal columns:
 * - Cadence scheduling (weekly, biweekly, monthly) with timezone-safe UTC dates
 * - Free-preview vs. subscriber-early-access chapter gating
 * - Total reading time & pacing variance audit (flags erratic chapter length swings)
 * - Generates serialized Atom/RSS chapter navigation links (prev/next/toc)
 */

export type SerialCadence = 'weekly' | 'biweekly' | 'monthly';
export type ChapterAccessTier = 'public' | 'subscriber_early' | 'subscriber_only';

export interface SerialChapterSpec {
  chapterNumber: number;
  slug: string;
  title: string;
  wordCount: number;
  language: 'zh-CN' | 'en';
  accessTier: ChapterAccessTier;
  summary: string;
  readyForRelease: boolean;
}

export interface SerializedWorkPlan {
  seriesId: string;
  seriesSlug: string;
  seriesTitle: string;
  authorName: string;
  cadence: SerialCadence;
  launchDateIso: string; // YYYY-MM-DD
  chapters: SerialChapterSpec[];
}

export interface ScheduledChapterEntry {
  chapterNumber: number;
  slug: string;
  title: string;
  releaseDateIso: string;
  accessTier: ChapterAccessTier;
  readingMinutes: number;
  prevSlug: string | null;
  nextSlug: string | null;
  readyForRelease: boolean;
}

export interface SerialScheduleReport {
  seriesId: string;
  totalChapters: number;
  totalWordCount: number;
  totalReadingMinutes: number;
  finalReleaseDateIso: string | null;
  readinessPercent: number;
  pacingWarnings: string[];
  schedule: ScheduledChapterEntry[];
}

function advanceDate(baseIso: string, cadence: SerialCadence, stepIndex: number): string {
  const baseMs = Date.parse(`${baseIso.slice(0, 10)}T00:00:00Z`);
  const base = Number.isFinite(baseMs) ? new Date(baseMs) : new Date(Date.UTC(2026, 0, 1));
  if (cadence === 'weekly') {
    const dt = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + stepIndex * 7));
    return dt.toISOString().slice(0, 10);
  }
  if (cadence === 'biweekly') {
    const dt = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + stepIndex * 14));
    return dt.toISOString().slice(0, 10);
  }
  const dt = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + stepIndex, base.getUTCDate()));
  return dt.toISOString().slice(0, 10);
}

function estimateChapterMinutes(wordCount: number, language: 'zh-CN' | 'en'): number {
  const rate = language === 'zh-CN' ? 360 : 220;
  return Math.max(1, Math.ceil(wordCount / rate));
}

export function buildSerialReleaseSchedule(plan: SerializedWorkPlan): SerialScheduleReport {
  const sorted = [...plan.chapters].sort((a, b) => a.chapterNumber - b.chapterNumber);
  const pacingWarnings: string[] = [];

  let totalWordCount = 0;
  let totalReadingMinutes = 0;
  let readyCount = 0;

  const schedule: ScheduledChapterEntry[] = sorted.map((ch, idx) => {
    totalWordCount += ch.wordCount;
    const mins = estimateChapterMinutes(ch.wordCount, ch.language);
    totalReadingMinutes += mins;
    if (ch.readyForRelease) readyCount += 1;

    return {
      chapterNumber: ch.chapterNumber,
      slug: ch.slug,
      title: ch.title,
      releaseDateIso: advanceDate(plan.launchDateIso, plan.cadence, idx),
      accessTier: ch.accessTier,
      readingMinutes: mins,
      prevSlug: idx > 0 ? sorted[idx - 1].slug : null,
      nextSlug: idx + 1 < sorted.length ? sorted[idx + 1].slug : null,
      readyForRelease: ch.readyForRelease,
    };
  });

  if (sorted.length > 0 && sorted[0].accessTier !== 'public') {
    pacingWarnings.push('Chapter 1 is gated; making Chapter 1 public significantly improves serial discovery.');
  }

  if (sorted.length >= 2) {
    const avgWords = totalWordCount / sorted.length;
    for (const ch of sorted) {
      if (avgWords > 0 && (ch.wordCount < avgWords * 0.35 || ch.wordCount > avgWords * 2.4)) {
        pacingWarnings.push(
          `Chapter ${ch.chapterNumber} ("${ch.title}", ${ch.wordCount} units) diverges sharply from series average (${Math.round(avgWords)}).`,
        );
      }
    }
  }

  // Flag unready chapters scheduled within the first 2 slots
  for (const item of schedule.slice(0, 2)) {
    if (!item.readyForRelease) {
      pacingWarnings.push(`Upcoming Chapter ${item.chapterNumber} (${item.releaseDateIso}) is not marked ready for release.`);
    }
  }

  return {
    seriesId: plan.seriesId,
    totalChapters: sorted.length,
    totalWordCount,
    totalReadingMinutes,
    finalReleaseDateIso: schedule.length > 0 ? schedule[schedule.length - 1].releaseDateIso : null,
    readinessPercent: sorted.length > 0 ? Math.round((readyCount / sorted.length) * 100) : 0,
    pacingWarnings,
    schedule,
  };
}
