import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatBibliography,
  formatCitation,
  type CitableWork,
} from './citation-engine.ts';

const WORK_ZH: CitableWork = {
  id: 'rain-harbor',
  title: '港口的夜雨与孤灯',
  containerTitle: '无浪潮文学期刊',
  contributors: [
    { familyName: 'Lin', givenName: 'Wanzhao', displayName: '林晚照', role: 'author' },
    { familyName: 'Rostova', givenName: 'Elena', role: 'translator' },
  ],
  publishedDate: '2026-11-15',
  volume: '3',
  issue: '12',
  pages: '14-29',
  publisher: 'No Wave Press',
  doi: '10.1234/nowave.2026.12',
  url: 'https://nowave.press/article/rain-on-the-harbor',
  accessedDate: '2026-12-25',
  language: 'zh-CN',
};

const WORK_EN: CitableWork = {
  id: 'harbor-en',
  title: 'Night Rain Over the Harbor',
  subtitle: 'A Winter Pier Essay',
  containerTitle: 'No Wave Literary Journal',
  contributors: [
    { familyName: 'Rostova', givenName: 'Elena', role: 'author' },
    { familyName: 'Chen', givenName: 'Yu', role: 'author' },
  ],
  publishedDate: '2026-11-16',
  volume: '3',
  issue: '12',
  pages: '30-45',
  issn: '2790-1234',
  url: 'https://nowave.press/en/article/rain-on-the-harbor',
  language: 'en',
};

test('formatCitation renders Chicago, MLA, GB/T 7714-2015, BibTeX, RIS, and CSL-JSON accurately', () => {
  const chicago = formatCitation(WORK_EN, 'chicago');
  assert.ok(chicago.includes('Rostova, Elena, and Yu Chen.'));
  assert.ok(chicago.includes('"Night Rain Over the Harbor: A Winter Pier Essay."'));
  assert.ok(chicago.includes('No Wave Literary Journal 3, no. 12 (2026): 30-45.'));

  const mla = formatCitation(WORK_EN, 'mla');
  assert.ok(mla.includes('vol. 3, no. 12, 2026, pp. 30-45'));

  const gbt = formatCitation(WORK_ZH, 'gbt7714');
  assert.ok(gbt.includes('林晚照. 港口的夜雨与孤灯[J/OL]. Elena Rostova, 译. 无浪潮文学期刊, 2026, 3(12): 14-29[2026-12-25]. DOI:10.1234/nowave.2026.12.'));

  const bib = formatCitation(WORK_ZH, 'bibtex');
  assert.ok(bib.startsWith('@article{lin2026rainharbor,'));
  assert.ok(bib.includes('doi = {10.1234/nowave.2026.12}'));

  const ris = formatCitation(WORK_EN, 'ris');
  assert.ok(ris.includes('TY  - JOUR\r\n'));
  assert.ok(ris.includes('SP  - 30\r\n'));
  assert.ok(ris.includes('EP  - 45\r\n'));

  const csl = JSON.parse(formatCitation(WORK_ZH, 'csl-json')) as Record<string, unknown>;
  assert.equal(csl.type, 'article-journal');
  assert.equal(csl.DOI, '10.1234/nowave.2026.12');
});

test('formatBibliography sorts works deterministically and emits valid CSL-JSON array', () => {
  const cslArray = JSON.parse(formatBibliography([WORK_EN, WORK_ZH], 'csl-json')) as Array<{ id: string }>;
  assert.equal(cslArray.length, 2);
  assert.equal(cslArray[0].id, 'lin2026rainharbor');
  assert.equal(cslArray[1].id, 'rostova2026harboren');
});

test('formatCitation escapes backslashes, percent, ampersand, and braces in BibTeX output', () => {
  const special: CitableWork = {
    ...WORK_EN,
    id: 'special-chars',
    title: '50% Salt & \\Fog {Archive}',
    subtitle: undefined,
  };
  const bib = formatCitation(special, 'bibtex');
  assert.ok(bib.includes('title = {50\\% Salt \\& \\textbackslash{}Fog Archive}'));
});
