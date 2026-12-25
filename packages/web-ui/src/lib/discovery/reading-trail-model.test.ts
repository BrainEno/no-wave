import assert from 'node:assert/strict';
import test from 'node:test';
import type { SearchableWork } from './literary-search-index.ts';
import {
  buildTrailJsonLd,
  evaluateTrailProgress,
  exportTrailToMarkdown,
  exportTrailToOpml,
  validateReadingTrailGraph,
  type ReadingTrail,
} from './reading-trail-model.ts';

const WORKS = new Map<string, SearchableWork>([
  [
    'w1',
    {
      id: 'w1',
      slug: 'harbor-intro',
      title: '港口导读',
      authorName: '林晚照',
      authorHandle: 'lin',
      language: 'zh-CN',
      category: 'essay',
      tags: ['港口'],
      excerpt: '导读',
      body: '正文',
      wordCount: 1800,
      readingMinutes: 6,
      publishedAt: '2026-10-01T00:00:00Z',
    },
  ],
  [
    'w2',
    {
      id: 'w2',
      slug: 'harbor-deep',
      title: '港口深读',
      authorName: '陈屿',
      authorHandle: 'chen',
      language: 'zh-CN',
      category: 'essay',
      tags: ['港口'],
      excerpt: '深读',
      body: '正文',
      wordCount: 3600,
      readingMinutes: 12,
      publishedAt: '2026-10-15T00:00:00Z',
    },
  ],
]);

const VALID_TRAIL: ReadingTrail = {
  id: 't1',
  slug: 'coastal-modernism',
  title: '海岸现代主义阅读路径',
  subtitle: '从港口散文进入城市记忆写作',
  curatorName: '无浪潮编辑部',
  difficulty: 'intermediate',
  tags: ['港口', '散文'],
  updatedAt: '2026-12-01T00:00:00Z',
  stops: [
    {
      stopId: 's1',
      workId: 'w1',
      order: 1,
      curatorNote: '先读导读建立背景。',
      prerequisiteStopIds: [],
    },
    {
      stopId: 's2',
      workId: 'w2',
      order: 2,
      curatorNote: '随后进入深度文本。',
      discussionPrompt: '注意两次汽笛意象的呼应。',
      prerequisiteStopIds: ['s1'],
    },
  ],
};

test('validateReadingTrailGraph accepts valid DAG and detects cycles and dangling refs', () => {
  const ok = validateReadingTrailGraph(VALID_TRAIL);
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.topologicalOrder, ['s1', 's2']);

  const cyclic: ReadingTrail = {
    ...VALID_TRAIL,
    stops: [
      { stopId: 's1', workId: 'w1', order: 1, curatorNote: '', prerequisiteStopIds: ['s2'] },
      { stopId: 's2', workId: 'w2', order: 2, curatorNote: '', prerequisiteStopIds: ['s1', 's99'] },
    ],
  };
  const bad = validateReadingTrailGraph(cyclic);
  assert.equal(bad.valid, false);
  assert.equal(bad.cycleStopIds.length, 2);
  assert.equal(bad.danglingPrerequisites.length, 1);
});

test('evaluateTrailProgress unlocks stops sequentially and exports Markdown, OPML, and JSON-LD', () => {
  const initial = evaluateTrailProgress(VALID_TRAIL, WORKS, []);
  assert.equal(initial.completionPercent, 0);
  assert.equal(initial.remainingReadingMinutes, 18);
  assert.deepEqual(initial.unlockedStopIds, ['s1']);
  assert.equal(initial.nextRecommendedStopId, 's1');

  const afterFirst = evaluateTrailProgress(VALID_TRAIL, WORKS, ['s1']);
  assert.equal(afterFirst.completionPercent, 50);
  assert.equal(afterFirst.remainingReadingMinutes, 12);
  assert.deepEqual(afterFirst.unlockedStopIds, ['s2']);
  assert.equal(afterFirst.nextRecommendedStopId, 's2');

  const md = exportTrailToMarkdown(VALID_TRAIL, WORKS);
  assert.ok(md.includes('# 海岸现代主义阅读路径'));
  const mdLinks = [...md.matchAll(/^\s*-\s*Link:\s*(\S+)$/gm)].map((m) => new URL(m[1]!));
  assert.ok(
    mdLinks.some((u) => u.origin === 'https://nowave.press' && u.pathname === '/article/harbor-deep'),
  );

  const opml = exportTrailToOpml(VALID_TRAIL, WORKS);
  assert.ok(opml.includes('<opml version="2.0">'));
  assert.ok(opml.includes('harbor-intro'));

  const jsonLd = buildTrailJsonLd(VALID_TRAIL, WORKS);
  assert.equal(jsonLd['@type'], 'ItemList');
  assert.equal(jsonLd.numberOfItems, 2);
});
