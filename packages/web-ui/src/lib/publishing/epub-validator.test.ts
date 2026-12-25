import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEpubPackage } from './epub-builder.ts';
import { validateEpubArchive } from './epub-validator.ts';
import type { LiteraryIssueDraft } from './issue-curation.ts';
import { buildZipStoreArchive } from './zip-store.ts';

const SAMPLE_ISSUE: LiteraryIssueDraft = {
  id: 'iss-12',
  slug: 'issue-12-winter-harbor',
  title: '冬夜港口特辑',
  subtitle: '城市雨夜与记忆档案',
  volumeNumber: 3,
  issueNumber: 12,
  publicationDate: '2026-12-25',
  locale: 'zh-CN',
  publisherName: 'No Wave Press',
  siteOrigin: 'https://nowave.press',
  issn: '2049-3630',
  editorialNote: '本期聚焦海岸城市的冬夜书信与漫游散文。',
  colophonNote: 'Set in Instrument Serif and Noto Serif SC.',
  editors: [{ username: 'linwanzhao', displayName: '林晚照', role: 'editor' }],
  entries: [
    {
      id: 'w1',
      slug: 'rain-on-the-harbor',
      title: '港口的夜雨与孤灯',
      standfirst: '冬夜的港口总有一种金属般的寂静。',
      locale: 'zh-CN',
      section: 'essay',
      contributors: [{ username: 'linwanzhao', displayName: '林晚照', role: 'author' }],
      wordCount: 2400,
      paragraphs: [
        '冬夜的港口总有一种金属般的寂静。',
        '雨滴敲打集装箱顶，远处的塔吊在雾中缓慢旋转。',
      ],
    },
  ],
};

test('validateEpubArchive passes a freshly generated EPUB 3.3 binary from buildEpubPackage', () => {
  const built = buildEpubPackage(SAMPLE_ISSUE);
  const report = validateEpubArchive(built.archiveBytes);
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.equal(report.hasNavDocument, true);
  assert.ok(report.manifestItemCount >= 3);
  assert.ok(report.spineItemCount >= 1);
  assert.equal(report.issues.filter((i) => i.severity === 'error').length, 0);
});

test('validateEpubArchive rejects non-compliant mimetype order and injected scripts', () => {
  const encoder = new TextEncoder();
  const badZip = buildZipStoreArchive([
    {
      path: 'META-INF/container.xml',
      data: encoder.encode(
        '<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      ),
    },
    {
      path: 'mimetype',
      data: encoder.encode('application/epub+zip\n'),
    },
    {
      path: 'OEBPS/content.opf',
      data: encoder.encode(
        '<package><metadata><dc:title>Test</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="missing"/></spine></package>',
      ),
    },
    {
      path: 'OEBPS/ch1.xhtml',
      data: encoder.encode('<html><body><script>alert(1)</script><a href="javascript:void(0)">x</a></body></html>'),
    },
  ]);

  const report = validateEpubArchive(badZip);
  assert.equal(report.valid, false);
  const codes = new Set(report.issues.map((i) => i.code));
  assert.ok(codes.has('OCF_MIMETYPE_NOT_FIRST'));
  assert.ok(codes.has('SPINE_DANGLING_IDREF'));
  assert.ok(codes.has('NAV_DOCUMENT_MISSING'));
  assert.ok(codes.has('XHTML_DISALLOWED_SCRIPT'));
  assert.ok(codes.has('XHTML_UNSAFE_JAVASCRIPT_HREF'));
});
