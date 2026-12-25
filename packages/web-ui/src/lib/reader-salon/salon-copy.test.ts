import assert from 'node:assert/strict';
import test from 'node:test';
import { getSalonStudioCopy, SALON_STUDIO_COPY } from './salon-copy.ts';

test('salon studio copy provides complete parity between zh and en locales', () => {
  const zh = getSalonStudioCopy('zh');
  const en = getSalonStudioCopy('en');

  assert.equal(zh, SALON_STUDIO_COPY.zh);
  assert.equal(en, SALON_STUDIO_COPY.en);

  assert.deepEqual(Object.keys(zh.tabs), Object.keys(en.tabs));
  assert.deepEqual(Object.keys(zh.parallel.beadLabels), Object.keys(en.parallel.beadLabels));
  assert.deepEqual(Object.keys(zh.glossary.categories), Object.keys(en.glossary.categories));
  assert.deepEqual(Object.keys(zh.stylometry.cadenceProfiles), Object.keys(en.stylometry.cadenceProfiles));
  assert.deepEqual(Object.keys(zh.citation.styles), Object.keys(en.citation.styles));

  assert.ok(zh.title.length > 0 && en.title.length > 0);
  assert.ok(zh.citation.styles.gbt7714.includes('7714'));
  assert.ok(en.citation.styles.chicago.includes('Chicago'));
});
