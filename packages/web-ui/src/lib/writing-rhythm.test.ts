import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyWritingDelta,
  formatDeskSalutation,
  localDateKey,
  readWritingRhythm,
  rhythmProgressPercent,
  writeWritingRhythm,
  type RhythmStorageLike,
} from './writing-rhythm.ts';

function memoryStorage(): RhythmStorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
  };
}

test('writing rhythm tracks positive deltas and resets count on a new day while keeping goal', () => {
  const storage = memoryStorage();
  let state = readWritingRhythm(storage, '2026-12-26');
  state = { ...state, dailyGoal: 1000 };
  state = applyWritingDelta(state, 320, '2026-12-26');
  // Deletions never reduce recorded effort
  state = applyWritingDelta(state, -45, '2026-12-26');
  assert.equal(state.wordsWrittenToday, 320);
  assert.equal(rhythmProgressPercent(state), 32);

  writeWritingRhythm(storage, state);
  assert.deepEqual(readWritingRhythm(storage, '2026-12-26'), {
    dateKey: '2026-12-26',
    wordsWrittenToday: 320,
    dailyGoal: 1000,
  });

  // Next day resets wordsWrittenToday but keeps dailyGoal
  assert.deepEqual(readWritingRhythm(storage, '2026-12-27'), {
    dateKey: '2026-12-27',
    wordsWrittenToday: 0,
    dailyGoal: 1000,
  });
});

test('rhythmProgressPercent returns null when daily goal is off and caps at 100', () => {
  assert.equal(
    rhythmProgressPercent({ dateKey: '2026-12-26', wordsWrittenToday: 500, dailyGoal: 0 }),
    null,
  );
  assert.equal(
    rhythmProgressPercent({ dateKey: '2026-12-26', wordsWrittenToday: 1600, dailyGoal: 1000 }),
    100,
  );
});

test('formatDeskSalutation adapts warmly to local hour and pen name', () => {
  assert.equal(formatDeskSalutation('林深', 7), '早安，林深');
  assert.equal(formatDeskSalutation('林深', 15), '午后好，林深');
  assert.equal(formatDeskSalutation('林深', 23), '夜深了，林深');
  assert.equal(formatDeskSalutation('', 2), '夜深了，欢迎回到书桌');
  assert.match(localDateKey(new Date('2026-12-26T10:00:00')), /^\d{4}-\d{2}-\d{2}$/);
});
