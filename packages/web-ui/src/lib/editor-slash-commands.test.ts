import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterSlashCommands,
  matchSlashQuery,
  SLASH_COMMANDS,
} from './editor-slash-commands.ts';

test('matchSlashQuery matches / and bilingual queries at start of an empty paragraph', () => {
  assert.deepEqual(matchSlashQuery('/'), { query: '', triggerOffset: 0 });
  assert.deepEqual(matchSlashQuery('/quote'), { query: 'quote', triggerOffset: 0 });
  assert.deepEqual(matchSlashQuery('/引文'), { query: '引文', triggerOffset: 0 });
  assert.deepEqual(matchSlashQuery('/h2'), { query: 'h2', triggerOffset: 0 });
});

test('matchSlashQuery ignores mid-sentence slashes, whitespace, and overly long queries', () => {
  assert.equal(matchSlashQuery(''), null);
  assert.equal(matchSlashQuery('https://example.com'), null);
  assert.equal(matchSlashQuery('正文 /quote'), null);
  assert.equal(matchSlashQuery('/quote extra'), null);
  assert.equal(matchSlashQuery('/' + 'a'.repeat(30)), null);
});

test('filterSlashCommands supports both English and Chinese keywords', () => {
  assert.equal(filterSlashCommands('').length, SLASH_COMMANDS.length);
  assert.ok(filterSlashCommands('quote').some((item) => item.id === 'quote'));
  assert.ok(filterSlashCommands('引文').some((item) => item.id === 'quote'));
  assert.ok(filterSlashCommands('标题').length >= 3);
  assert.ok(filterSlashCommands('img').some((item) => item.id === 'image'));
  assert.ok(filterSlashCommands('图片').some((item) => item.id === 'image'));
  assert.equal(filterSlashCommands('nonexistent-xyz').length, 0);
});
