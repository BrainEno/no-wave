import assert from 'node:assert/strict';
import test from 'node:test';
import type { SearchableWork } from './literary-search-index.ts';
import { LiteraryRecommendationEngine } from './reading-recommendations.ts';

const CORPUS: SearchableWork[] = [
  {
    id: 'a1',
    slug: 'harbor-zh',
    title: '港口的夜雨',
    authorName: '林晚照',
    authorHandle: 'lin',
    language: 'zh-CN',
    category: 'essay',
    tags: ['港口', '夜雨', '城市'],
    excerpt: '冬夜港口雨声不断。',
    body: '冬夜港口雨声不断，雾气笼罩码头与远处的集装箱。',
    wordCount: 2500,
    readingMinutes: 8,
    publishedAt: '2026-11-10T00:00:00Z',
    issueSlug: 'issue-04',
    workGroupId: 'grp-1',
  },
  {
    id: 'a2',
    slug: 'harbor-en',
    title: 'Night Rain on the Harbor',
    authorName: 'Lin Wanzhao',
    authorHandle: 'lin',
    language: 'en',
    category: 'essay',
    tags: ['harbor', 'rain', 'city'],
    excerpt: 'Winter harbor rain never stops.',
    body: 'Winter harbor rain never stops as fog blankets the pier.',
    wordCount: 2300,
    readingMinutes: 8,
    publishedAt: '2026-11-11T00:00:00Z',
    issueSlug: 'issue-04',
    workGroupId: 'grp-1',
  },
  {
    id: 'a3',
    slug: 'pier-fog-zh',
    title: '码头雾中行',
    authorName: '陈屿',
    authorHandle: 'chenyu',
    language: 'zh-CN',
    category: 'essay',
    tags: ['港口', '城市', '行走'],
    excerpt: '清晨的码头弥漫着海雾与铁锈味。',
    body: '清晨的码头弥漫着海雾与铁锈味，港口轮渡鸣笛启航。',
    wordCount: 2700,
    readingMinutes: 9,
    publishedAt: '2026-10-05T00:00:00Z',
    issueSlug: 'issue-04',
  },
  {
    id: 'a4',
    slug: 'mountain-letters',
    title: '山谷来信',
    authorName: '林晚照',
    authorHandle: 'lin',
    language: 'zh-CN',
    category: 'fiction',
    tags: ['山谷', '书信'],
    excerpt: '深山邮差每月只来两次。',
    body: '深山邮差每月只来两次，带着远方寄来的包裹与手写信件。',
    wordCount: 5200,
    readingMinutes: 16,
    publishedAt: '2026-06-01T00:00:00Z',
  },
];

test('LiteraryRecommendationEngine prioritizes bilingual editions and explains reasons', () => {
  const engine = new LiteraryRecommendationEngine(CORPUS);
  const recs = engine.recommendForWork('a1', { limit: 3 });

  assert.equal(recs.length, 3);
  assert.equal(recs[0].work.id, 'a2');
  assert.ok(recs[0].reasons.some((r) => r.kind === 'bilingual_edition'));

  const sameLangOnly = engine.recommendForWork('a1', { sameLanguageOnly: true, limit: 2 });
  assert.ok(sameLangOnly.every((r) => r.work.language === 'zh-CN'));
  assert.equal(sameLangOnly[0].work.id, 'a3');
  assert.ok(sameLangOnly[0].reasons.some((r) => r.kind === 'shared_tags'));
});

test('LiteraryRecommendationEngine excludes already-read works in reader history feed', () => {
  const engine = new LiteraryRecommendationEngine(CORPUS);
  const feed = engine.recommendForReaderHistory(['a1', 'a2'], ['城市'], 5);
  assert.ok(feed.every((item) => item.work.id !== 'a1' && item.work.id !== 'a2'));
  assert.equal(feed[0].work.id, 'a3');
});
