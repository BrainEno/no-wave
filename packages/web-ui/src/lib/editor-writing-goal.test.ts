import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeWritingGoalProgress,
  readWritingGoal,
  sanitizeWritingGoal,
  writeWritingGoal,
  writingGoalStorageKey,
} from './editor-writing-goal.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

test('sanitizeWritingGoal enforces bounds and rejects invalid values', () => {
  assert.equal(sanitizeWritingGoal(1500), 1500);
  assert.equal(sanitizeWritingGoal('3000'), 3000);
  assert.equal(sanitizeWritingGoal(99), null);
  assert.equal(sanitizeWritingGoal(250_000), null);
  assert.equal(sanitizeWritingGoal('abc'), null);
  assert.equal(sanitizeWritingGoal(null), null);
});

test('readWritingGoal and writeWritingGoal persist and clear per-draft targets', () => {
  const storage = memoryStorage();
  assert.equal(writingGoalStorageKey('art-42'), 'nw:desk-word-goal:art-42');
  assert.equal(readWritingGoal(storage, 'art-42'), null);

  writeWritingGoal(storage, 'art-42', 1500);
  assert.equal(readWritingGoal(storage, 'art-42'), 1500);

  writeWritingGoal(storage, 'art-42', null);
  assert.equal(readWritingGoal(storage, 'art-42'), null);
});

test('computeWritingGoalProgress computes percentage, remaining words, and reached state', () => {
  assert.equal(computeWritingGoalProgress(500, null), null);
  assert.deepEqual(computeWritingGoalProgress(750, 1500), {
    goal: 1500,
    words: 750,
    percent: 50,
    remaining: 750,
    reached: false,
  });
  assert.deepEqual(computeWritingGoalProgress(1800, 1500), {
    goal: 1500,
    words: 1800,
    percent: 100,
    remaining: 0,
    reached: true,
  });
});
