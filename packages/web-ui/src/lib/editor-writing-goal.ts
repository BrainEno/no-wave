/**
 * Gentle, non-gamified per-draft word count goal persistence & progress (#509).
 * Inspired by Ulysses and Scrivener — gives long-form writers a calm anchor
 * without streaks, badges, or visual noise.
 */

export const WRITING_GOAL_PRESETS = [800, 1500, 3000, 5000] as const;
export const MIN_WRITING_GOAL = 100;
export const MAX_WRITING_GOAL = 200_000;

export function writingGoalStorageKey(draftKey: string): string {
  const safe = draftKey.trim() || 'new';
  return `nw:desk-word-goal:${safe}`;
}

export function sanitizeWritingGoal(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const raw = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(raw)) return null;
  const rounded = Math.round(raw);
  if (rounded < MIN_WRITING_GOAL || rounded > MAX_WRITING_GOAL) return null;
  return rounded;
}

export interface GoalStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readWritingGoal(
  storage: GoalStorageLike | null | undefined,
  draftKey: string,
): number | null {
  if (!storage) return null;
  try {
    return sanitizeWritingGoal(storage.getItem(writingGoalStorageKey(draftKey)));
  } catch {
    return null;
  }
}

export function writeWritingGoal(
  storage: GoalStorageLike | null | undefined,
  draftKey: string,
  goal: number | null,
): void {
  if (!storage) return;
  const key = writingGoalStorageKey(draftKey);
  const clean = sanitizeWritingGoal(goal);
  try {
    if (clean === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, String(clean));
    }
  } catch {
    // Ignore private-mode storage quota errors.
  }
}

export interface WritingGoalProgress {
  readonly goal: number;
  readonly words: number;
  readonly percent: number;
  readonly remaining: number;
  readonly reached: boolean;
}

export function computeWritingGoalProgress(
  words: number,
  goal: number | null,
): WritingGoalProgress | null {
  const cleanGoal = sanitizeWritingGoal(goal);
  if (cleanGoal === null) return null;
  const safeWords = Math.max(0, Math.floor(words));
  const percent = Math.min(100, Math.round((safeWords / cleanGoal) * 100));
  const remaining = Math.max(0, cleanGoal - safeWords);
  return {
    goal: cleanGoal,
    words: safeWords,
    percent,
    remaining,
    reached: safeWords >= cleanGoal,
  };
}
