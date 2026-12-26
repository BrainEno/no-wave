import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAttestationReceiptJson,
  DEFAULT_CREATOR_RIGHTS_DRAFT,
  diffParagraphs,
  formatRightsBadgeSummary,
  licenseLabel,
  originalityLabel,
  readAuthorRightsDefaults,
  writeAuthorRightsDefaults,
  type AuthorshipAttestation,
} from './creator-rights.ts';

test('diffParagraphs computes clean paragraph-level LCS diff', () => {
  const oldText = '第一段：旧城门。\n第二段：雨一直下。\n第三段：灯火未熄。';
  const newText = '第一段：旧城门。\n第二段：雪落在瓦片上。\n第三段：灯火未熄。\n第四段：清晨来临。';

  const diff = diffParagraphs(oldText, newText);
  assert.deepEqual(diff, [
    { kind: 'same', text: '第一段：旧城门。' },
    { kind: 'removed', text: '第二段：雨一直下。' },
    { kind: 'added', text: '第二段：雪落在瓦片上。' },
    { kind: 'same', text: '第三段：灯火未熄。' },
    { kind: 'added', text: '第四段：清晨来临。' },
  ]);
});

test('originalityLabel and licenseLabel localize accurately in zh-CN and en', () => {
  assert.equal(originalityLabel('original_first', 'zh-CN'), '原创首发');
  assert.equal(originalityLabel('original_first', 'en'), 'Original · First Published Here');
  assert.match(licenseLabel('ALL_RIGHTS_RESERVED', 'zh-CN'), /保留所有权利/);
  assert.equal(licenseLabel('CC_BY_NC_ND_4_0', 'en'), 'CC BY-NC-ND 4.0');
});

test('buildAttestationReceiptJson serializes verifiable JSON receipt', () => {
  const attestation: AuthorshipAttestation = {
    id: 'att-1',
    certificateCode: 'NW-20261226-ABCD1234-998877',
    articleId: 'art-1',
    authorId: 'author-1',
    authorDisplayName: '沈默',
    locale: 'zh-CN',
    title: '夜行笔记',
    contentSha256: 'a'.repeat(64),
    payloadSha256: 'b'.repeat(64),
    wordCount: 1200,
    charCount: 1350,
    originalityKind: 'original_first',
    licenseCode: 'ALL_RIGHTS_RESERVED',
    allowAiTraining: false,
    issuedAtIso: '2026-12-26T08:30:00.000Z',
  };

  const parsed = JSON.parse(buildAttestationReceiptJson(attestation)) as Record<string, unknown>;
  assert.equal(parsed.schema, 'no-wave.authorship-attestation.v1');
  assert.equal(parsed.certificateCode, 'NW-20261226-ABCD1234-998877');
  assert.equal(parsed.contentSha256, 'a'.repeat(64));
  assert.equal(parsed.payloadSha256, 'b'.repeat(64));
  assert.equal(parsed.allowAiTraining, false);
});

test('readAuthorRightsDefaults and writeAuthorRightsDefaults persist per-author preferences safely', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  assert.deepEqual(readAuthorRightsDefaults(storage, 'author-1'), DEFAULT_CREATOR_RIGHTS_DRAFT);
  assert.equal(writeAuthorRightsDefaults(storage, null, DEFAULT_CREATOR_RIGHTS_DRAFT), false);

  const saved = writeAuthorRightsDefaults(storage, 'author-1', {
    originalityKind: 'original_repost',
    licenseCode: 'CC_BY_NC_ND_4_0',
    allowReprint: true,
    allowAiTraining: false,
    firstPublishedNote: 'should not leak to other drafts',
    sourceAttribution: 'should not leak to other drafts',
    rightsStatement: '纸刊选用请站内私信联系。',
  });
  assert.equal(saved, true);

  const loaded = readAuthorRightsDefaults(storage, 'author-1');
  assert.equal(loaded.originalityKind, 'original_repost');
  assert.equal(loaded.licenseCode, 'CC_BY_NC_ND_4_0');
  assert.equal(loaded.allowReprint, true);
  assert.equal(loaded.allowAiTraining, false);
  assert.equal(loaded.firstPublishedNote, '');
  assert.equal(loaded.sourceAttribution, '');
  assert.equal(loaded.rightsStatement, '纸刊选用请站内私信联系。');

  // Another account does not inherit author-1's defaults
  assert.deepEqual(readAuthorRightsDefaults(storage, 'author-2'), DEFAULT_CREATOR_RIGHTS_DRAFT);

  // Corrupted storage falls back cleanly
  store.set('nw:author-rights-defaults:v1:author-3', '{not-json');
  assert.deepEqual(readAuthorRightsDefaults(storage, 'author-3'), DEFAULT_CREATOR_RIGHTS_DRAFT);
});

test('formatRightsBadgeSummary produces concise writer-facing summary', () => {
  assert.equal(
    formatRightsBadgeSummary({
      originalityKind: 'original_first',
      licenseCode: 'ALL_RIGHTS_RESERVED',
      allowAiTraining: false,
    }),
    '原创首发 · 保留所有权利 · 谢绝 AI 训练',
  );
  assert.equal(
    formatRightsBadgeSummary({
      originalityKind: 'translation',
      licenseCode: 'CC_BY_4_0',
      allowAiTraining: true,
    }),
    '文学译作 · CC BY 4.0',
  );
});
