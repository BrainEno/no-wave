import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createSprintState,
  deriveSprintMetrics,
  finishSprintEarly,
  formatSprintClock,
  pauseSprint,
  resumeSprint,
  startSprint,
  tickSprint,
} from "./writing-sprint-machine.ts";
import {
  appendWritingSession,
  buildWritingHeatmap,
  computeWritingStreaks,
  deleteWritingSession,
  exportWritingJournalCsv,
  exportWritingJournalJson,
  mergeWritingJournalRecords,
  parseWritingJournalBackup,
  readWritingJournal,
  toLocalDateKey,
  type JournalStorageLike,
  type WritingSessionRecord,
} from "./writing-session-journal.ts";

function createMemoryStorage(mode: "ok" | "quota" = "ok"): JournalStorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      if (mode === "quota") throw new Error("QuotaExceededError");
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

describe("creator/writing-sprint-machine", () => {
  it("runs full start -> tick -> pause -> resume -> complete lifecycle", () => {
    const t0 = 1_700_000_000_000;
    let s = createSprintState(1, 500); // 1 min = 60s
    assert.equal(s.status, "idle");
    assert.equal(formatSprintClock(60), "01:00");

    s = startSprint(s, 500, t0);
    assert.equal(s.status, "running");

    s = tickSprint(s, 540, t0 + 30_000);
    assert.equal(s.elapsedSeconds, 30);
    const mid = deriveSprintMetrics(s);
    assert.equal(mid.netWords, 40);
    assert.equal(mid.wordsPerMinute, 80);
    assert.equal(mid.progressPercent, 50);

    s = pauseSprint(s, 545, t0 + 35_000);
    assert.equal(s.status, "paused");
    assert.equal(s.elapsedSeconds, 35);

    // Ticking while paused does not advance elapsedSeconds
    s = tickSprint(s, 545, t0 + 95_000);
    assert.equal(s.elapsedSeconds, 35);

    s = resumeSprint(s, 545, t0 + 100_000);
    assert.equal(s.status, "running");

    s = tickSprint(s, 590, t0 + 130_000);
    assert.equal(s.status, "completed");
    assert.equal(s.elapsedSeconds, 60);
    assert.equal(deriveSprintMetrics(s).netWords, 90);
  });

  it("supports finishing early cleanly", () => {
    const t0 = 1_700_000_000_000;
    let s = startSprint(createSprintState(25, 100), 100, t0);
    s = finishSprintEarly(s, 220, t0 + 600_000);
    assert.equal(s.status, "completed");
    assert.equal(s.elapsedSeconds, 600);
    assert.equal(deriveSprintMetrics(s).netWords, 120);
  });
});

describe("creator/writing-session-journal", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const baseNoon = new Date(2026, 11, 29, 12, 0, 0, 0).getTime();

  function makeSession(
    daysAgo: number,
    words: number,
    hour = 21,
    idx = 1,
  ): WritingSessionRecord {
    const start = new Date(baseNoon - daysAgo * DAY);
    start.setHours(hour, 0, 0, 0);
    const startedAt = start.getTime();
    return {
      id: `sess-${daysAgo}-${idx}`,
      startedAt,
      endedAt: startedAt + 25 * 60 * 1000,
      durationMinutes: 25,
      targetMinutes: 25,
      completedTarget: true,
      netWords: words,
      draftId: "draft-1",
      draftTitle: "冬夜散记",
    };
  }

  it("persists, deduplicates, and deletes sessions safely", () => {
    const storage = createMemoryStorage();
    const s1 = makeSession(0, 420);
    const s2 = makeSession(1, 680);
    assert.equal(appendWritingSession(s1, storage).ok, true);
    assert.equal(appendWritingSession(s2, storage).ok, true);
    assert.equal(readWritingJournal(storage).length, 2);

    const afterDelete = deleteWritingSession(s1.id, storage);
    assert.equal(afterDelete.ok, true);
    assert.equal(afterDelete.records.length, 1);
    assert.equal(afterDelete.records[0]?.id, s2.id);
  });

  it("reports quota-exceeded cleanly without throwing", () => {
    const broken = createMemoryStorage("quota");
    const res = appendWritingSession(makeSession(0, 300), broken);
    assert.equal(res.ok, false);
    assert.equal(res.error, "quota-exceeded");
  });

  it("builds 12-week (84-day) heatmap and accurate streaks", () => {
    const records: WritingSessionRecord[] = [
      makeSession(0, 1300, 22),
      makeSession(1, 500, 22),
      makeSession(2, 300, 22),
      // gap at day 3
      makeSession(4, 200, 9),
      makeSession(5, 200, 9),
      makeSession(6, 200, 9),
      makeSession(7, 200, 9),
    ];

    const heatmap = buildWritingHeatmap(records, baseNoon, 12);
    assert.equal(heatmap.length, 84);
    assert.equal(heatmap[83]?.dateKey, toLocalDateKey(baseNoon));
    assert.equal(heatmap[83]?.level, 4);
    assert.equal(heatmap[80]?.level, 0);

    const streaks = computeWritingStreaks(records, baseNoon);
    assert.equal(streaks.currentStreakDays, 3);
    assert.equal(streaks.longestStreakDays, 4);
    assert.equal(streaks.activeDaysLast30, 7);
    assert.equal(streaks.totalWords, 2900);
    assert.equal(streaks.peakHour, 9);
  });

  it("exports JSON & formula-safe CSV and round-trips backup restore", () => {
    const dangerous: WritingSessionRecord = {
      ...makeSession(0, 512),
      draftTitle: '=SUM(A1:A2), "Quoted"',
    };
    const csv = exportWritingJournalCsv([dangerous]);
    assert.ok(csv.includes(`"'=SUM(A1:A2), ""Quoted"""`));

    const json = exportWritingJournalJson([dangerous]);
    const parsed = parseWritingJournalBackup(json);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.records.length, 1);
    assert.equal(parsed.records[0]?.netWords, 512);

    const merged = mergeWritingJournalRecords(
      [makeSession(2, 300)],
      parsed.records,
    );
    assert.equal(merged.length, 2);

    assert.equal(parseWritingJournalBackup("not json").error, "invalid-json");
    assert.equal(
      parseWritingJournalBackup('{"schema":"other"}').error,
      "unsupported-format",
    );
  });
});
