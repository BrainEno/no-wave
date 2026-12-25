import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOfflineArchivalHtml,
  computeArchivalDigestHex,
  mergeReaderHighlightBackups,
} from './archival-snapshot.ts';
import {
  checkSalonSlowMode,
  exportSalonTranscriptMarkdown,
  filterSalonContributions,
  type SalonContribution,
} from './margin-salon-model.ts';
import {
  alignParallelParagraphs,
  exportAlignedPairsToTmx,
  splitLiteraryParagraphs,
} from './parallel-text-aligner.ts';

test('alignParallelParagraphs aligns 1:1 and 1:2 bilingual beads and exports TMX 1.4b', () => {
  const zh = splitLiteraryParagraphs(
    '冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶，远处的塔吊在雾中缓慢旋转。\n\n清晨第一班轮渡鸣笛启航。',
  );
  const en = splitLiteraryParagraphs(
    'Winter harbors carry a metallic hush as rain drums on shipping containers.\n\nDistant cranes pivot slowly through the mist.\n\nAt dawn the first ferry sounds its horn and departs.',
  );

  const aligned = alignParallelParagraphs(zh, en);
  assert.equal(aligned.sourceCount, 2);
  assert.equal(aligned.targetCount, 3);
  assert.equal(aligned.pairs[0].kind, '1:2');
  assert.equal(aligned.pairs[1].kind, '1:1');

  const tmx = exportAlignedPairsToTmx(aligned);
  assert.ok(tmx.includes('<tmx version="1.4">'));
  assert.ok(tmx.includes('<tu tuid="tu-1">'));
  assert.ok(tmx.includes('Winter harbors carry a metallic hush'));
});

test('filterSalonContributions shields spoilers beyond reader progress and enforces slow mode', () => {
  const notes: SalonContribution[] = [
    {
      id: 'c1',
      authorId: 'u1',
      authorName: 'Lin',
      createdAtIso: '2026-12-25T08:00:00Z',
      passagePercent: 20,
      quotedPassage: '冬夜的港口总有一种金属般的寂静',
      commentBody: '开篇的金属听觉意象奠定了整篇基调。',
      pinnedByHost: true,
    },
    {
      id: 'c2',
      authorId: 'u2',
      authorName: 'Chen',
      createdAtIso: '2026-12-25T08:05:00Z',
      passagePercent: 85,
      quotedPassage: '最后他烧毁了所有未寄出的信',
      commentBody: '结局反转令人震动。',
    },
  ];

  const shielded = filterSalonContributions(notes, { readerProgressPercent: 40 });
  assert.equal(shielded.visible.length, 1);
  assert.equal(shielded.spoilerShieldedCount, 1);

  const revealed = filterSalonContributions(notes, { readerProgressPercent: 40, revealSpoilers: true });
  assert.equal(revealed.visible.length, 2);

  const slowBlocked = checkSalonSlowMode(notes, 'u1', '2026-12-25T08:00:25Z', 60);
  assert.equal(slowBlocked.allowed, false);
  assert.equal(slowBlocked.waitSeconds, 35);

  const md = exportSalonTranscriptMarkdown('冬夜港口共读沙龙', '港口的夜雨与孤灯', notes);
  assert.ok(md.includes('# 冬夜港口共读沙龙'));
  assert.ok(md.includes('[Pinned]'));
});

test('buildOfflineArchivalHtml emits script-free archival HTML and mergeReaderHighlightBackups resolves LWW conflicts', () => {
  const { html, contentDigest } = buildOfflineArchivalHtml({
    slug: 'rain-on-the-harbor',
    title: '港口的夜雨与孤灯',
    authorName: '林晚照',
    publishedAtIso: '2026-12-25T00:00:00Z',
    language: 'zh-CN',
    canonicalUrl: 'https://nowave.press/article/rain-on-the-harbor',
    paragraphs: ['冬夜的港口总有一种金属般的寂静。'],
    highlights: [
      {
        id: 'h1',
        workSlug: 'rain-on-the-harbor',
        quote: '金属般的寂静',
        note: '冷峻意象',
        color: 'vermilion',
        updatedAtIso: '2026-12-25T01:00:00Z',
      },
    ],
  });

  assert.equal(contentDigest.length, 16);
  assert.equal(contentDigest, computeArchivalDigestHex('港口的夜雨与孤灯\n林晚照\n冬夜的港口总有一种金属般的寂静。'));
  assert.ok(html.includes(`fnv1a64:${contentDigest}`));
  assert.ok(!html.includes('<script'));

  const merged = mergeReaderHighlightBackups(
    [
      { id: 'h1', workSlug: 'a', quote: 'q1', note: 'old', color: 'amber', updatedAtIso: '2026-12-20T00:00:00Z' },
    ],
    [
      { id: 'h1', workSlug: 'a', quote: 'q1', note: 'newer', color: 'vermilion', updatedAtIso: '2026-12-22T00:00:00Z' },
      { id: 'h2', workSlug: 'a', quote: 'q2', note: 'added', color: 'ink', updatedAtIso: '2026-12-23T00:00:00Z' },
    ],
  );
  assert.equal(merged.merged.length, 2);
  assert.equal(merged.addedFromRemote, 1);
  assert.equal(merged.updatedFromRemote, 1);
  assert.equal(merged.conflicts[0].winner, 'remote');
});
