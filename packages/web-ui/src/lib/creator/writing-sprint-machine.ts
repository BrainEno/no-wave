/**
 * Pure, deterministic state machine for focused literary writing sprints.
 * Designed for zero-gamification, quiet momentum tracking inside the Writing Desk.
 */

export type SprintStatus = "idle" | "running" | "paused" | "completed";

export const SPRINT_PRESET_MINUTES: readonly number[] = [15, 25, 45, 60];
export const MIN_SPRINT_MINUTES = 1;
export const MAX_SPRINT_MINUTES = 180;

export interface WritingSprintState {
  readonly status: SprintStatus;
  readonly targetMinutes: number;
  readonly totalSeconds: number;
  readonly elapsedSeconds: number;
  readonly startedAt: number | null;
  readonly lastTickAt: number | null;
  readonly startWords: number;
  readonly currentWords: number;
}

export interface SprintDerivedMetrics {
  readonly remainingSeconds: number;
  readonly progressPercent: number;
  readonly netWords: number;
  readonly wordsPerMinute: number;
  readonly formattedRemaining: string;
  readonly formattedElapsed: string;
}

export function sanitizeSprintMinutes(value: number): number {
  if (!Number.isFinite(value)) return 25;
  return Math.max(
    MIN_SPRINT_MINUTES,
    Math.min(MAX_SPRINT_MINUTES, Math.round(value)),
  );
}

export function createSprintState(
  targetMinutes = 25,
  currentWords = 0,
): WritingSprintState {
  const safeMinutes = sanitizeSprintMinutes(targetMinutes);
  const safeWords = Math.max(0, Math.round(currentWords));
  return {
    status: "idle",
    targetMinutes: safeMinutes,
    totalSeconds: safeMinutes * 60,
    elapsedSeconds: 0,
    startedAt: null,
    lastTickAt: null,
    startWords: safeWords,
    currentWords: safeWords,
  };
}

export function startSprint(
  state: WritingSprintState,
  currentWords: number,
  nowMs: number,
): WritingSprintState {
  const safeWords = Math.max(0, Math.round(currentWords));
  return {
    ...state,
    status: "running",
    elapsedSeconds: 0,
    startedAt: nowMs,
    lastTickAt: nowMs,
    startWords: safeWords,
    currentWords: safeWords,
  };
}

export function tickSprint(
  state: WritingSprintState,
  currentWords: number,
  nowMs: number,
): WritingSprintState {
  const safeWords = Math.max(0, Math.round(currentWords));
  if (state.status !== "running") {
    return state.currentWords === safeWords
      ? state
      : { ...state, currentWords: safeWords };
  }
  const prevTick = state.lastTickAt ?? nowMs;
  const deltaSeconds = Math.max(0, Math.floor((nowMs - prevTick) / 1000));
  if (deltaSeconds === 0 && state.currentWords === safeWords) {
    return state;
  }
  const nextElapsed = Math.min(
    state.totalSeconds,
    state.elapsedSeconds + deltaSeconds,
  );
  const completed = nextElapsed >= state.totalSeconds;
  return {
    ...state,
    status: completed ? "completed" : "running",
    elapsedSeconds: nextElapsed,
    lastTickAt: deltaSeconds > 0 ? prevTick + deltaSeconds * 1000 : prevTick,
    currentWords: safeWords,
  };
}

export function pauseSprint(
  state: WritingSprintState,
  currentWords: number,
  nowMs: number,
): WritingSprintState {
  if (state.status !== "running") return state;
  const ticked = tickSprint(state, currentWords, nowMs);
  if (ticked.status === "completed") return ticked;
  return {
    ...ticked,
    status: "paused",
    lastTickAt: null,
  };
}

export function resumeSprint(
  state: WritingSprintState,
  currentWords: number,
  nowMs: number,
): WritingSprintState {
  if (state.status !== "paused") return state;
  return {
    ...state,
    status: "running",
    lastTickAt: nowMs,
    currentWords: Math.max(0, Math.round(currentWords)),
  };
}

export function finishSprintEarly(
  state: WritingSprintState,
  currentWords: number,
  nowMs: number,
): WritingSprintState {
  if (state.status !== "running" && state.status !== "paused") return state;
  const ticked =
    state.status === "running"
      ? tickSprint(state, currentWords, nowMs)
      : { ...state, currentWords: Math.max(0, Math.round(currentWords)) };
  return {
    ...ticked,
    status: "completed",
    lastTickAt: null,
  };
}

export function resetSprint(
  targetMinutes: number,
  currentWords: number,
): WritingSprintState {
  return createSprintState(targetMinutes, currentWords);
}

export function formatSprintClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function deriveSprintMetrics(
  state: WritingSprintState,
): SprintDerivedMetrics {
  const remainingSeconds = Math.max(
    0,
    state.totalSeconds - state.elapsedSeconds,
  );
  const progressPercent =
    state.totalSeconds <= 0
      ? 100
      : Math.min(
          100,
          Math.round((state.elapsedSeconds / state.totalSeconds) * 100),
        );
  const netWords = Math.max(0, state.currentWords - state.startWords);
  const activeMinutes = state.elapsedSeconds / 60;
  const wordsPerMinute =
    activeMinutes >= 0.25 ? Math.round(netWords / activeMinutes) : 0;

  return {
    remainingSeconds,
    progressPercent,
    netWords,
    wordsPerMinute,
    formattedRemaining: formatSprintClock(remainingSeconds),
    formattedElapsed: formatSprintClock(state.elapsedSeconds),
  };
}
