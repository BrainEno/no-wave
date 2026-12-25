import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditManuscriptGlossary,
  auditMarkdownFootnotes,
  renumberMarkdownFootnotes,
  type GlossaryEntry,
} from './bilingual-glossary.ts';
import { analyzeLiteraryStylometry, computeMattr } from './stylometry-analyzer.ts';

test('auditManuscriptGlossary flags forbidden renderings and missing canonical translations', () => {
  const glossary: GlossaryEntry[] = [
    {
      id: 'g1',
      zhTerm: '无浪潮',
      enTerm: 'No Wave',
      forbiddenTranslations: ['Zero Wave', 'No-Ripple'],
      category: 'proper_noun',
    },
    {
      id: 'g2',
      zhTerm: '集装箱码头',
      enTerm: 'container pier',
      aliases: ['container terminal'],
      category: 'place',
    },
  ];

  const violations = auditManuscriptGlossary(
    '在无浪潮特辑里，我们写下了集装箱码头的冬夜。',
    'In the Zero Wave special issue, we wrote about a winter harbor.',
    glossary,
  );

  assert.equal(violations.length, 3);
  assert.ok(violations.some((v) => v.kind === 'forbidden_translation' && v.matchedText === 'Zero Wave'));
  assert.ok(violations.some((v) => v.kind === 'missing_target_term' && v.entryId === 'g2'));
});

test('auditMarkdownFootnotes and renumberMarkdownFootnotes validate and re-index sequentially', () => {
  const raw = [
    '港口在雾中沉睡[^b]，而远处的灯塔依旧闪烁[^a]。',
    '',
    '[^a]: 参见 1984 年港务局档案。',
    '[^b]: 基隆与高雄港冬夜气候志。',
    '[^unused]: 未被引用的注释。',
  ].join('\n');

  const audit = auditMarkdownFootnotes(raw);
  assert.equal(audit.valid, false);
  assert.deepEqual(audit.missingDefinitions, []);
  assert.deepEqual(audit.unusedDefinitions, ['unused']);

  const { markdown, idMap } = renumberMarkdownFootnotes(raw);
  assert.deepEqual(idMap, { b: '1', a: '2' });
  assert.ok(markdown.includes('沉睡[^1]'));
  assert.ok(markdown.includes('闪烁[^2]'));
  assert.ok(markdown.includes('[^1]: 基隆与高雄港冬夜气候志。'));
  assert.ok(!markdown.includes('[^unused]'));
});

test('analyzeLiteraryStylometry computes bilingual unit counts, MATTR, dialogue ratio, and cadence', () => {
  const sample = [
    '冬夜的港口总有一种金属般的寂静。雨滴敲打集装箱顶。',
    '',
    '「你听见汽笛声了吗？」她站在防波堤边缘低声问道。「那是最后一班夜渡。」',
    '',
    'The harbor cranes pivoted slowly through the mist while distant ferries sounded their horns across the dark water.',
  ].join('\n');

  const report = analyzeLiteraryStylometry(sample);
  assert.ok(report.cjkChars > 40);
  assert.ok(report.latinWords > 15);
  assert.equal(report.paragraphCount, 3);
  assert.ok(report.dialogueRatio > 0.1);
  assert.ok(report.lexicalDiversityMattr > 0.5 && report.lexicalDiversityMattr <= 1);
  assert.ok(report.estimatedReadingMinutes >= 1);

  assert.equal(computeMattr(['a', 'b', 'c', 'd'], 2), 1);
  assert.equal(computeMattr(['a', 'a', 'a', 'a'], 2), 0.5);
});
