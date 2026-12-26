import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAttestationReceiptJson,
  diffParagraphs,
  licenseLabel,
  originalityLabel,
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
