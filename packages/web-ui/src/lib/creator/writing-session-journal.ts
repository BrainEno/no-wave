/**
 * Privacy-first local Writing Session Journal, 12-week heatmap generator,
 * streak analytics, and transactional JSON/CSV export & restore.
 *
 * All data lives strictly in the writer's browser localStorage — zero server
 * telemetry, zero forced accounts, full ownership via JSON/CSV backup.
 */

export interface WritingSessionRecord {
  readonly id: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly durationMinutes: number;
  readonly targetMinutes: number;
  readonly completedTarget: boolean;
  readonly netWords: number;
  readonly draftId: string | null;
  readonly draftTitle: string;
}

export interface HeatmapCell {
  readonly dateKey: string; // YYYY-MM-DD (local time)
  readonly words: number;
  readonly minutes: number;
  readonly sessions: number;
  readonly level: 0 | 1 | 2 | 3 | 4;
}

export interface WritingStreakSummary {
  readonly currentStreakDays: number;
  readonly longestStreakDays: number;
  readonly activeDaysLast30: number;
  readonly totalSessions: number;
  readonly totalWords: number;
  readonly totalMinutes: number;
  readonly averageWordsPerSession: number;
  readonly peakHour: number | null;
}

export interface JournalStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface JournalWriteResult {
  readonly ok: boolean;
  readonly records: readonly WritingSessionRecord[];
  readonly error?: "storage-unavailable" | "quota-exceeded";
}

export interface JournalBackupParseResult {
  readonly ok: boolean;
  readonly records: readonly WritingSessionRecord[];
  readonly skippedInvalid: number;
  readonly error?: "invalid-json" | "unsupported-format" | "empty-backup";
}

export const WRITING_JOURNAL_STORAGE_KEY = "no-wave:writing-journal:v1";
export const WRITING_JOURNAL_BACKUP_VERSION = 1;
const MAX_JOURNAL_RECORDS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

function resolveStorage(
  storage?: JournalStorageLike | null,
): JournalStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function toLocalDateKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateKeyToLocalNoon(dateKey: string): number {
  const [yStr, mStr, dStr] = dateKey.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  return new Date(y, m - 1, d, 12, 0, 0, 0).getTime();
}

function sanitizeRecord(raw: unknown): WritingSessionRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim().slice(0, 80) : "";
  const startedAt =
    typeof r.startedAt === "number" &&
    Number.isFinite(r.startedAt) &&
    r.startedAt > 0
      ? Math.round(r.startedAt)
      : 0;
  const endedAt =
    typeof r.endedAt === "number" &&
    Number.isFinite(r.endedAt) &&
    r.endedAt >= startedAt
      ? Math.round(r.endedAt)
      : 0;
  const durationMinutes =
    typeof r.durationMinutes === "number" &&
    Number.isFinite(r.durationMinutes) &&
    r.durationMinutes >= 0
      ? Number(r.durationMinutes.toFixed(1))
      : 0;
  const targetMinutes =
    typeof r.targetMinutes === "number" &&
    Number.isFinite(r.targetMinutes) &&
    r.targetMinutes > 0
      ? Math.round(r.targetMinutes)
      : 25;
  const netWords =
    typeof r.netWords === "number" &&
    Number.isFinite(r.netWords) &&
    r.netWords >= 0
      ? Math.round(r.netWords)
      : 0;
  const completedTarget = Boolean(r.completedTarget);
  const draftId =
    typeof r.draftId === "string" && r.draftId.trim().length > 0
      ? r.draftId.trim().slice(0, 120)
      : null;
  const draftTitle =
    typeof r.draftTitle === "string" ? r.draftTitle.trim().slice(0, 200) : "";

  if (!id || startedAt === 0 || endedAt === 0) return null;
  return {
    id,
    startedAt,
    endedAt,
    durationMinutes,
    targetMinutes,
    completedTarget,
    netWords,
    draftId,
    draftTitle,
  };
}

export function readWritingJournal(
  storage?: JournalStorageLike | null,
): readonly WritingSessionRecord[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(WRITING_JOURNAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const valid: WritingSessionRecord[] = [];
    for (const item of parsed) {
      const clean = sanitizeRecord(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      valid.push(clean);
    }
    valid.sort((a, b) => b.endedAt - a.endedAt);
    return valid.slice(0, MAX_JOURNAL_RECORDS);
  } catch {
    return [];
  }
}

export function writeWritingJournal(
  records: readonly WritingSessionRecord[],
  storage?: JournalStorageLike | null,
): JournalWriteResult {
  const store = resolveStorage(storage);
  const bounded = [...records]
    .sort((a, b) => b.endedAt - a.endedAt)
    .slice(0, MAX_JOURNAL_RECORDS);

  if (!store) {
    return { ok: false, records: bounded, error: "storage-unavailable" };
  }

  const previousRaw = store.getItem(WRITING_JOURNAL_STORAGE_KEY);
  try {
    store.setItem(WRITING_JOURNAL_STORAGE_KEY, JSON.stringify(bounded));
    return { ok: true, records: bounded };
  } catch {
    // Attempt graceful trim to newest 120 entries on quota pressure before failing
    try {
      const trimmed = bounded.slice(0, 120);
      store.setItem(WRITING_JOURNAL_STORAGE_KEY, JSON.stringify(trimmed));
      return { ok: true, records: trimmed };
    } catch {
      // Restore previous snapshot if possible
      if (previousRaw !== null) {
        try {
          store.setItem(WRITING_JOURNAL_STORAGE_KEY, previousRaw);
        } catch {
          // Ignore secondary rollback failure
        }
      }
      return { ok: false, records: bounded, error: "quota-exceeded" };
    }
  }
}

export function appendWritingSession(
  record: WritingSessionRecord,
  storage?: JournalStorageLike | null,
): JournalWriteResult {
  const existing = readWritingJournal(storage);
  const next = [record, ...existing.filter((item) => item.id !== record.id)];
  return writeWritingJournal(next, storage);
}

export function deleteWritingSession(
  sessionId: string,
  storage?: JournalStorageLike | null,
): JournalWriteResult {
  const existing = readWritingJournal(storage);
  const next = existing.filter((item) => item.id !== sessionId);
  return writeWritingJournal(next, storage);
}

/**
 * Generates an N-week (default 12 weeks = 84 days) activity heatmap ending today.
 */
export function buildWritingHeatmap(
  records: readonly WritingSessionRecord[],
  nowMs = Date.now(),
  weeks = 12,
): readonly HeatmapCell[] {
  const totalDays = Math.max(7, Math.min(52, weeks) * 7);
  const byDay = new Map<
    string,
    { words: number; minutes: number; sessions: number }
  >();

  for (const record of records) {
    const key = toLocalDateKey(record.endedAt);
    const curr = byDay.get(key) ?? { words: 0, minutes: 0, sessions: 0 };
    curr.words += record.netWords;
    curr.minutes = Number((curr.minutes + record.durationMinutes).toFixed(1));
    curr.sessions += 1;
    byDay.set(key, curr);
  }

  const todayNoon = parseDateKeyToLocalNoon(toLocalDateKey(nowMs));
  const cells: HeatmapCell[] = [];

  for (let offset = totalDays - 1; offset >= 0; offset--) {
    const dayKey = toLocalDateKey(todayNoon - offset * DAY_MS);
    const stat = byDay.get(dayKey);
    const words = stat?.words ?? 0;
    const minutes = stat?.minutes ?? 0;
    const sessions = stat?.sessions ?? 0;

    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (sessions > 0) {
      if (words >= 1200 || minutes >= 60) level = 4;
      else if (words >= 600 || minutes >= 35) level = 3;
      else if (words >= 250 || minutes >= 15) level = 2;
      else level = 1;
    }

    cells.push({
      dateKey: dayKey,
      words,
      minutes,
      sessions,
      level,
    });
  }

  return cells;
}

/**
 * Computes current streak, longest streak, 30-day cadence, and peak writing hour.
 */
export function computeWritingStreaks(
  records: readonly WritingSessionRecord[],
  nowMs = Date.now(),
): WritingStreakSummary {
  if (records.length === 0) {
    return {
      currentStreakDays: 0,
      longestStreakDays: 0,
      activeDaysLast30: 0,
      totalSessions: 0,
      totalWords: 0,
      totalMinutes: 0,
      averageWordsPerSession: 0,
      peakHour: null,
    };
  }

  const activeDayKeys = new Set<string>();
  const hourBuckets = new Array<number>(24).fill(0);
  let totalWords = 0;
  let totalMinutes = 0;

  for (const record of records) {
    activeDayKeys.add(toLocalDateKey(record.endedAt));
    totalWords += record.netWords;
    totalMinutes += record.durationMinutes;
    const hour = new Date(record.startedAt).getHours();
    if (hour >= 0 && hour < 24) {
      hourBuckets[hour] = (hourBuckets[hour] ?? 0) + 1;
    }
  }

  const sortedDays = [...activeDayKeys].sort();
  let longestStreakDays = 0;
  let run = 0;
  let prevNoon: number | null = null;

  for (const dayKey of sortedDays) {
    const noon = parseDateKeyToLocalNoon(dayKey);
    if (prevNoon !== null && Math.round((noon - prevNoon) / DAY_MS) === 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreakDays) longestStreakDays = run;
    prevNoon = noon;
  }

  // Current streak counts backwards from today (or yesterday if writer hasn't written yet today)
  const todayNoon = parseDateKeyToLocalNoon(toLocalDateKey(nowMs));
  const todayKey = toLocalDateKey(todayNoon);
  const yesterdayKey = toLocalDateKey(todayNoon - DAY_MS);

  let currentStreakDays = 0;
  let cursorNoon = activeDayKeys.has(todayKey)
    ? todayNoon
    : activeDayKeys.has(yesterdayKey)
      ? todayNoon - DAY_MS
      : null;

  while (cursorNoon !== null && activeDayKeys.has(toLocalDateKey(cursorNoon))) {
    currentStreakDays += 1;
    cursorNoon -= DAY_MS;
  }

  let activeDaysLast30 = 0;
  for (let i = 0; i < 30; i++) {
    if (activeDayKeys.has(toLocalDateKey(todayNoon - i * DAY_MS))) {
      activeDaysLast30 += 1;
    }
  }

  let peakHour: number | null = null;
  let peakCount = 0;
  hourBuckets.forEach((count, hour) => {
    if (count > peakCount) {
      peakCount = count;
      peakHour = hour;
    }
  });

  return {
    currentStreakDays,
    longestStreakDays,
    activeDaysLast30,
    totalSessions: records.length,
    totalWords,
    totalMinutes: Number(totalMinutes.toFixed(1)),
    averageWordsPerSession: Math.round(totalWords / records.length),
    peakHour,
  };
}

export function exportWritingJournalJson(
  records: readonly WritingSessionRecord[],
  exportedAt = new Date().toISOString(),
): string {
  return JSON.stringify(
    {
      schema: "no-wave.writing-journal",
      version: WRITING_JOURNAL_BACKUP_VERSION,
      exportedAt,
      sessions: records,
    },
    null,
    2,
  );
}

function escapeCsvCell(value: string | number | boolean): string {
  let str = String(value);
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportWritingJournalCsv(
  records: readonly WritingSessionRecord[],
): string {
  const header = [
    "id",
    "date",
    "startedAt",
    "endedAt",
    "durationMinutes",
    "targetMinutes",
    "completedTarget",
    "netWords",
    "draftId",
    "draftTitle",
  ].join(",");

  const rows = records.map((r) =>
    [
      r.id,
      toLocalDateKey(r.endedAt),
      new Date(r.startedAt).toISOString(),
      new Date(r.endedAt).toISOString(),
      r.durationMinutes,
      r.targetMinutes,
      r.completedTarget,
      r.netWords,
      r.draftId ?? "",
      r.draftTitle,
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  return [header, ...rows].join("\n");
}

export function parseWritingJournalBackup(
  rawJson: string,
): JournalBackupParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, records: [], skippedInvalid: 0, error: "invalid-json" };
  }

  let candidateList: unknown;
  if (Array.isArray(parsed)) {
    candidateList = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (
      obj.schema !== "no-wave.writing-journal" ||
      typeof obj.version !== "number" ||
      obj.version > WRITING_JOURNAL_BACKUP_VERSION ||
      !Array.isArray(obj.sessions)
    ) {
      return {
        ok: false,
        records: [],
        skippedInvalid: 0,
        error: "unsupported-format",
      };
    }
    candidateList = obj.sessions;
  } else {
    return {
      ok: false,
      records: [],
      skippedInvalid: 0,
      error: "unsupported-format",
    };
  }

  const list = candidateList as unknown[];
  const valid: WritingSessionRecord[] = [];
  const seen = new Set<string>();
  let skippedInvalid = 0;

  for (const item of list) {
    const clean = sanitizeRecord(item);
    if (!clean || seen.has(clean.id)) {
      skippedInvalid += 1;
      continue;
    }
    seen.add(clean.id);
    valid.push(clean);
  }

  if (valid.length === 0) {
    return {
      ok: false,
      records: [],
      skippedInvalid,
      error: "empty-backup",
    };
  }

  valid.sort((a, b) => b.endedAt - a.endedAt);
  return {
    ok: true,
    records: valid.slice(0, MAX_JOURNAL_RECORDS),
    skippedInvalid,
  };
}

export function mergeWritingJournalRecords(
  existing: readonly WritingSessionRecord[],
  incoming: readonly WritingSessionRecord[],
): readonly WritingSessionRecord[] {
  const byId = new Map<string, WritingSessionRecord>();
  for (const r of existing) byId.set(r.id, r);
  for (const r of incoming) byId.set(r.id, r);
  return [...byId.values()]
    .sort((a, b) => b.endedAt - a.endedAt)
    .slice(0, MAX_JOURNAL_RECORDS);
}
