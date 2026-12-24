/**
 * Visibility-aware adaptive live-sync controller for inbox and thread polling.
 *
 * Keeps online chat fresh without hammering the API when a tab is hidden or
 * idle, backs off cleanly on transient network failures, and resumes
 * immediately when the reader returns to the tab or regains connectivity.
 */

export type LiveSyncStatus = "idle" | "syncing" | "paused" | "backoff" | "stopped";

export type LiveSyncSnapshot = Readonly<{
  status: LiveSyncStatus;
  pollCount: number;
  successCount: number;
  errorCount: number;
  consecutiveErrors: number;
  consecutiveNoChange: number;
  currentIntervalMs: number;
  lastSyncedAt: number | null;
  lastErrorAt: number | null;
}>;

export type LiveSyncOptions = Readonly<{
  /** Base polling cadence while active and receiving updates. Default: 4000ms. */
  baseIntervalMs?: number;
  /** Maximum polling interval when idle with no changes. Default: 30000ms. */
  maxIdleIntervalMs?: number;
  /** Maximum backoff delay on consecutive failures. Default: 60000ms. */
  maxErrorBackoffMs?: number;
  /** Number of unchanged polls before stepping up the idle interval. Default: 3. */
  idleStepThreshold?: number;
  /** Custom clock for deterministic tests. */
  now?: () => number;
  /** Custom timer hooks for deterministic tests. */
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  /** Called whenever controller telemetry changes. */
  onStatusChange?: (snapshot: LiveSyncSnapshot) => void;
}>;

export type LiveSyncPollResult = Readonly<{
  ok: boolean;
  changed?: boolean;
}>;

export type LiveSyncController = Readonly<{
  start: () => void;
  stop: () => void;
  pause: () => void;
  resume: (immediate?: boolean) => void;
  triggerNow: () => Promise<LiveSyncPollResult | null>;
  snapshot: () => LiveSyncSnapshot;
}>;

const DEFAULT_BASE_INTERVAL_MS = 4_000;
const DEFAULT_MAX_IDLE_INTERVAL_MS = 30_000;
const DEFAULT_MAX_ERROR_BACKOFF_MS = 60_000;
const DEFAULT_IDLE_STEP_THRESHOLD = 3;

export function computeNextSyncIntervalMs(input: {
  baseIntervalMs: number;
  maxIdleIntervalMs: number;
  maxErrorBackoffMs: number;
  idleStepThreshold: number;
  consecutiveErrors: number;
  consecutiveNoChange: number;
}): number {
  const base = Math.max(250, input.baseIntervalMs);
  if (input.consecutiveErrors > 0) {
    const exponent = Math.min(input.consecutiveErrors, 8);
    return Math.min(input.maxErrorBackoffMs, base * 2 ** exponent);
  }
  if (input.consecutiveNoChange < input.idleStepThreshold) {
    return base;
  }
  const idleSteps = Math.min(
    Math.floor((input.consecutiveNoChange - input.idleStepThreshold) / input.idleStepThreshold) + 1,
    6,
  );
  return Math.min(input.maxIdleIntervalMs, Math.round(base * 1.5 ** idleSteps));
}

export function createLiveSyncController(
  poll: (signal: AbortSignal) => Promise<LiveSyncPollResult>,
  options: LiveSyncOptions = {},
): LiveSyncController {
  const baseIntervalMs = Math.max(250, options.baseIntervalMs ?? DEFAULT_BASE_INTERVAL_MS);
  const maxIdleIntervalMs = Math.max(baseIntervalMs, options.maxIdleIntervalMs ?? DEFAULT_MAX_IDLE_INTERVAL_MS);
  const maxErrorBackoffMs = Math.max(baseIntervalMs, options.maxErrorBackoffMs ?? DEFAULT_MAX_ERROR_BACKOFF_MS);
  const idleStepThreshold = Math.max(1, options.idleStepThreshold ?? DEFAULT_IDLE_STEP_THRESHOLD);
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));

  let status: LiveSyncStatus = "stopped";
  let pollCount = 0;
  let successCount = 0;
  let errorCount = 0;
  let consecutiveErrors = 0;
  let consecutiveNoChange = 0;
  let currentIntervalMs = baseIntervalMs;
  let lastSyncedAt: number | null = null;
  let lastErrorAt: number | null = null;
  let timerHandle: ReturnType<typeof setTimeout> | null = null;
  let inFlight: AbortController | null = null;
  let running = false;
  let paused = false;

  const snapshot = (): LiveSyncSnapshot =>
    Object.freeze({
      status,
      pollCount,
      successCount,
      errorCount,
      consecutiveErrors,
      consecutiveNoChange,
      currentIntervalMs,
      lastSyncedAt,
      lastErrorAt,
    });

  const emit = (): void => {
    options.onStatusChange?.(snapshot());
  };

  const clearScheduled = (): void => {
    if (timerHandle !== null) {
      clearTimer(timerHandle);
      timerHandle = null;
    }
  };

  const scheduleNext = (): void => {
    clearScheduled();
    if (!running || paused) return;
    currentIntervalMs = computeNextSyncIntervalMs({
      baseIntervalMs,
      maxIdleIntervalMs,
      maxErrorBackoffMs,
      idleStepThreshold,
      consecutiveErrors,
      consecutiveNoChange,
    });
    timerHandle = setTimer(() => {
      timerHandle = null;
      void executePoll();
    }, currentIntervalMs);
  };

  const executePoll = async (): Promise<LiveSyncPollResult | null> => {
    if (!running || paused || inFlight !== null) return null;
    clearScheduled();
    const controller = new AbortController();
    inFlight = controller;
    status = "syncing";
    pollCount += 1;
    emit();

    let result: LiveSyncPollResult = { ok: false };
    try {
      result = await poll(controller.signal);
    } catch {
      result = { ok: false };
    } finally {
      if (inFlight === controller) {
        inFlight = null;
      }
    }

    if (controller.signal.aborted || !running) {
      return null;
    }

    if (result.ok) {
      successCount += 1;
      consecutiveErrors = 0;
      lastSyncedAt = now();
      if (result.changed) {
        consecutiveNoChange = 0;
      } else {
        consecutiveNoChange += 1;
      }
      status = paused ? "paused" : "idle";
    } else {
      errorCount += 1;
      consecutiveErrors += 1;
      lastErrorAt = now();
      status = paused ? "paused" : "backoff";
    }

    currentIntervalMs = computeNextSyncIntervalMs({
      baseIntervalMs,
      maxIdleIntervalMs,
      maxErrorBackoffMs,
      idleStepThreshold,
      consecutiveErrors,
      consecutiveNoChange,
    });
    emit();
    scheduleNext();
    return result;
  };

  return Object.freeze({
    start: () => {
      if (running) return;
      running = true;
      paused = false;
      status = "idle";
      emit();
      scheduleNext();
    },
    stop: () => {
      running = false;
      paused = false;
      clearScheduled();
      if (inFlight) {
        inFlight.abort();
        inFlight = null;
      }
      status = "stopped";
      emit();
    },
    pause: () => {
      if (!running || paused) return;
      paused = true;
      clearScheduled();
      if (inFlight) {
        inFlight.abort();
        inFlight = null;
      }
      status = "paused";
      emit();
    },
    resume: (immediate = true) => {
      if (!running || !paused) return;
      paused = false;
      consecutiveNoChange = 0;
      status = "idle";
      emit();
      if (immediate) {
        void executePoll();
      } else {
        scheduleNext();
      }
    },
    triggerNow: async () => {
      if (!running || paused) return null;
      consecutiveNoChange = 0;
      return executePoll();
    },
    snapshot,
  });
}

export function formatSyncStatusLabel(
  locale: "zh-CN" | "en",
  snapshot: LiveSyncSnapshot,
): string {
  if (locale === "en") {
    switch (snapshot.status) {
      case "syncing":
        return "Syncing…";
      case "paused":
        return "Paused";
      case "backoff":
        return "Reconnecting…";
      case "stopped":
        return "Offline";
      default:
        return "Live";
    }
  }
  switch (snapshot.status) {
    case "syncing":
      return "同步中…";
    case "paused":
      return "已暂停";
    case "backoff":
      return "重连中…";
    case "stopped":
      return "未连接";
    default:
      return "实时同步";
  }
}
