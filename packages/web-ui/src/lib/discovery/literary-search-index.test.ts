import assert from 'node:assert/strict';
import test from 'node:test';
import { getDiscoveryCopy } from './discovery-copy.ts';
import {
  LiterarySearchIndex,
  buildHighlightedSnippet,
  damerauLevenshtein,
  foldDiacritics,
  parseSearchQuery,
  tokenizeForSearch,
  type SearchableWork,
} from './literary-search-index.ts';

const SAMPLE_WORKS: SearchableWork[] = [
  {
    id: 'w1',
    slug: 'rain-on-the-harbor',
    title: '港口的夜雨与孤灯',
    subtitle: '冬日码头散文记',
    authorName: '林晚照',
    authorHandle: 'linwanzhao',
    language: 'zh-CN',
    category: 'essay',
    tags: ['城市', '夜雨', '港口'],
    excerpt: '冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶。',
    body: '冬夜的港口总有一种金属般的寂静，雨滴敲打集装箱顶。远处的塔吊在雾中缓慢旋转，像是一座失眠的钟楼。夜雨持续到黎明。',
    wordCount: 2800,
    readingMinutes: 8,
    publishedAt: '2026-11-15T10:00:00Z',
    issueSlug: 'issue-04-winter',
    workGroupId: 'grp-harbor',
  },
  {
    id: 'w2',
    slug: 'rain-on-the-harbor-en',
    title: 'Night Rain Over the Harbor',
    subtitle: 'A Winter Pier Essay',
    authorName: 'Lin Wanzhao',
    authorHandle: 'linwanzhao',
    language: 'en',
    category: 'essay',
    tags: ['city', 'rain', 'harbor'],
    excerpt: 'Winter harbors carry a metallic hush as rain drums on shipping containers.',
    body: 'Winter harbors carry a metallic hush as rain drums on shipping containers. Distant cranes pivot through café-colored fog like insomniac bell towers.',
    wordCount: 2400,
    readingMinutes: 9,
    publishedAt: '2026-11-16T10:00:00Z',
    issueSlug: 'issue-04-winter',
    workGroupId: 'grp-harbor',
  },
  {
    id: 'w3',
    slug: 'archive-of-forgotten-letters',
    title: '遗忘书信的档案馆',
    authorName: '周明远',
    authorHandle: 'zhoumingyuan',
    language: 'zh-CN',
    category: 'fiction',
    tags: ['书信', '记忆', '档案'],
    excerpt: '在旧邮局的地下室里，他整理着三十年未曾寄出的信件。',
    body: '在旧邮局的地下室里，他整理着三十年未曾寄出的信件。每一封信封角都盖着褪色的邮戳，记录着不同城市的告别。',
    wordCount: 6400,
    readingMinutes: 18,
    publishedAt: '2025-05-03T10:00:00Z',
    issueSlug: 'issue-02-spring',
  },
  {
    id: 'w4',
    slug: 'cafe-nocturne-poems',
    title: 'Café Nocturne & Drafts',
    authorName: 'Elena Rostova',
    authorHandle: 'erostova',
    language: 'en',
    category: 'poetry',
    tags: ['nocturne', 'city', 'draft'],
    excerpt: 'Small verses scribbled on napkins after midnight.',
    body: 'Small verses scribbled on napkins after midnight while trains rattle beneath the café floor.',
    wordCount: 650,
    readingMinutes: 3,
    publishedAt: '2026-08-01T10:00:00Z',
  },
];

test('tokenizeForSearch handles CJK unigrams/bigrams and Latin diacritics/stemming', () => {
  const cjk = tokenizeForSearch('港口的夜雨');
  assert.ok(cjk.includes('港'));
  assert.ok(cjk.includes('港口'));
  assert.ok(cjk.includes('夜雨'));
  assert.ok(!cjk.includes('的'));

  const latin = tokenizeForSearch('Cafés drumming rain');
  assert.equal(foldDiacritics('Café'), 'cafe');
  assert.ok(latin.includes('cafe'));
  assert.ok(latin.includes('drum'));
  assert.ok(latin.includes('rain'));
});

test('parseSearchQuery parses phrases, negations, facets, and bounds long input', () => {
  const parsed = parseSearchQuery('"metallic hush" rain -draft author:lin lang:en year:2026 min-words:1000');
  assert.deepEqual(parsed.phrases, ['metallic hush']);
  assert.ok(parsed.terms.includes('rain'));
  assert.ok(parsed.excludedTerms.includes('draft'));
  assert.equal(parsed.facets.author, 'lin');
  assert.equal(parsed.facets.lang, 'en');
  assert.equal(parsed.facets.year, 2026);
  assert.equal(parsed.facets.minWords, 1000);
  assert.equal(parsed.truncated, false);

  const huge = parseSearchQuery('word '.repeat(200));
  assert.equal(huge.truncated, true);
});

test('LiterarySearchIndex ranks BM25+ hits, filters facets/exclusions, and suggests typos', () => {
  const idx = new LiterarySearchIndex();
  idx.addWorks(SAMPLE_WORKS);
  assert.equal(idx.size, 4);

  const zhRes = idx.search('港口 夜雨', { referenceNowMs: Date.parse('2026-12-20T00:00:00Z') });
  assert.equal(zhRes.total, 1);
  assert.equal(zhRes.hits[0].work.id, 'w1');
  assert.ok(zhRes.hits[0].snippet.some((seg) => seg.matched));

  const phraseRes = idx.search('"metallic hush"');
  assert.equal(phraseRes.total, 1);
  assert.equal(phraseRes.hits[0].work.id, 'w2');

  const negRes = idx.search('cafe -draft');
  assert.equal(negRes.total, 1);
  assert.equal(negRes.hits[0].work.id, 'w2');

  const facetRes = idx.search('lang:zh min-words:5000');
  assert.equal(facetRes.total, 1);
  assert.equal(facetRes.hits[0].work.id, 'w3');

  const typoRes = idx.search('harbr');
  assert.equal(typoRes.total, 0);
  assert.ok(typoRes.suggestions.includes('harbor'));

  assert.equal(damerauLevenshtein('harbr', 'harbor', 2), 1);

  assert.equal(idx.removeWork('w4'), true);
  assert.equal(idx.size, 3);
});

test('buildHighlightedSnippet returns structured segments without HTML tags', () => {
  const segs = buildHighlightedSnippet('A quiet rain fell on the harbor at dusk.', ['harbor', 'rain'], 60);
  const joined = segs.map((s) => s.text).join('');
  assert.ok(joined.includes('harbor'));
  assert.ok(segs.some((s) => s.matched && s.text.toLowerCase() === 'harbor'));
  assert.ok(!joined.includes('<mark>'));
});

test('discovery English copy contains zero Han characters', () => {
  const enCopy = getDiscoveryCopy('en');
  const serialized = JSON.stringify(enCopy);
  assert.equal(/[\u4e00-\u9fff]/.test(serialized), false);
});
