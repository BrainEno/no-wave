/**
 * Quiet daily writing rhythm & literary time-of-day salutation for the Writer's Desk.
 * No streaks, no badges, no pressure — just an honest local tally of today's writing
 * and an optional gentle daily word goal.
 */

export interface WritingRhythmState {
  /** Local calendar date key: YYYY-MM-DD */
  readonly dateKey: string;
  /** Net positive words written across drafts today. */
  readonly wordsWrittenToday: number;
  /** Optional gentle daily word target (0 means off). */
  readonly dailyGoal: number;
}

export const WRITING_RHYTHM_STORAGE_KEY = 'nw:writing-rhythm:v1';

export const DAILY_GOAL_PRESETS: readonly number[] = [0, 500, 1000, 2000, 3000];

export interface RhythmStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function localDateKey(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function defaultWritingRhythm(today: string = localDateKey()): WritingRhythmState {
  return {
    dateKey: today,
    wordsWrittenToday: 0,
    dailyGoal: 0,
  };
}

export function readWritingRhythm(
  storage: RhythmStorageLike | null | undefined,
  today: string = localDateKey(),
): WritingRhythmState {
  if (!storage) return defaultWritingRhythm(today);
  try {
    const raw = storage.getItem(WRITING_RHYTHM_STORAGE_KEY);
    if (!raw) return defaultWritingRhythm(today);
    const parsed = JSON.parse(raw) as Partial<WritingRhythmState>;
    const goal =
      typeof parsed.dailyGoal === 'number' && Number.isFinite(parsed.dailyGoal) && parsed.dailyGoal >= 0
        ? Math.min(50_000, Math.round(parsed.dailyGoal))
        : 0;
    if (parsed.dateKey !== today) {
      // New day: carry over the author's chosen goal, reset today's count cleanly.
      return { dateKey: today, wordsWrittenToday: 0, dailyGoal: goal };
    }
    const words =
      typeof parsed.wordsWrittenToday === 'number' &&
      Number.isFinite(parsed.wordsWrittenToday) &&
      parsed.wordsWrittenToday >= 0
        ? Math.round(parsed.wordsWrittenToday)
        : 0;
    return { dateKey: today, wordsWrittenToday: words, dailyGoal: goal };
  } catch {
    return defaultWritingRhythm(today);
  }
}

export function writeWritingRhythm(
  storage: RhythmStorageLike | null | undefined,
  state: WritingRhythmState,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(WRITING_RHYTHM_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/**
 * Adds a positive writing delta to today's tally. Deletions or edits that shrink
 * a draft never subtract from the author's effort — revision is writing too.
 */
export function applyWritingDelta(
  state: WritingRhythmState,
  deltaWords: number,
  today: string = localDateKey(),
): WritingRhythmState {
  const base =
    state.dateKey === today
      ? state
      : { dateKey: today, wordsWrittenToday: 0, dailyGoal: state.dailyGoal };
  if (!Number.isFinite(deltaWords) || deltaWords <= 0) return base;
  return {
    ...base,
    wordsWrittenToday: base.wordsWrittenToday + Math.round(deltaWords),
  };
}

/**
 * Returns a 0..100 completion percentage for the quiet hairline progress bar,
 * or null when the author has left daily goals turned off.
 */
export function rhythmProgressPercent(state: WritingRhythmState): number | null {
  if (state.dailyGoal <= 0) return null;
  return Math.min(100, Math.round((state.wordsWrittenToday / state.dailyGoal) * 100));
}

/**
 * Warm, understated literary greeting for the Writer's Desk header based on
 * local hour of day and optional author pen name.
 */
export function formatDeskSalutation(penName: string, hour: number): string {
  const clean = penName.trim();
  let timeGreeting: string;
  if (hour >= 5 && hour < 9) {
    timeGreeting = '早安';
  } else if (hour >= 9 && hour < 12) {
    timeGreeting = '上午好';
  } else if (hour >= 12 && hour < 14) {
    timeGreeting = '午安';
  } else if (hour >= 14 && hour < 18) {
    timeGreeting = '午后好';
  } else if (hour >= 18 && hour < 22) {
    timeGreeting = '晚上好';
  } else {
    timeGreeting = '夜深了';
  }
  return clean ? `${timeGreeting}，${clean}` : `${timeGreeting}，欢迎回到书桌`;
}
