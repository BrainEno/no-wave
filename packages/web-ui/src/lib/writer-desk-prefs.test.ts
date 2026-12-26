import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_WRITER_DESK_PREFS,
  WRITER_DESK_PREFS_STORAGE_KEY,
  readWriterDeskPrefs,
  sanitizeWriterDeskPrefs,
  writeWriterDeskPrefs,
  type DeskPrefsStorageLike,
} from './writer-desk-prefs.ts';

function memoryStorage(): DeskPrefsStorageLike {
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

test('sanitizeWriterDeskPrefs falls back cleanly for unknown or malformed values', () => {
  assert.deepEqual(sanitizeWriterDeskPrefs(null), DEFAULT_WRITER_DESK_PREFS);
  assert.deepEqual(
    sanitizeWriterDeskPrefs({
      paperTone: 'neon',
      fontVoice: 'sans',
      typeScale: 'huge',
      measure: 'wide',
    }),
    {
      paperTone: 'paper',
      fontVoice: 'sans',
      typeScale: 'comfortable',
      measure: 'wide',
    },
  );
});

test('readWriterDeskPrefs and writeWriterDeskPrefs round-trip cleanly', () => {
  const storage = memoryStorage();
  assert.deepEqual(readWriterDeskPrefs(storage), DEFAULT_WRITER_DESK_PREFS);

  const custom = {
    paperTone: 'night' as const,
    fontVoice: 'serif' as const,
    typeScale: 'spacious' as const,
    measure: 'wide' as const,
  };
  assert.equal(writeWriterDeskPrefs(storage, custom), true);
  assert.deepEqual(readWriterDeskPrefs(storage), custom);

  storage.setItem(WRITER_DESK_PREFS_STORAGE_KEY, '{broken-json');
  assert.deepEqual(readWriterDeskPrefs(storage), DEFAULT_WRITER_DESK_PREFS);
});

test('writeWriterDeskPrefs handles restricted storage without throwing', () => {
  const broken: DeskPrefsStorageLike = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('quota');
    },
  };
  assert.deepEqual(readWriterDeskPrefs(broken), DEFAULT_WRITER_DESK_PREFS);
  assert.equal(writeWriterDeskPrefs(broken, DEFAULT_WRITER_DESK_PREFS), false);
});
