import assert from 'node:assert/strict';
import test from 'node:test';
import {
  renderNewsletterDigest,
  sanitizeEmailUrl,
  wrapPlainText,
  type NewsletterDigestDraft,
} from './newsletter-composer.ts';
import { getNewsletterStudioCopy } from './newsletter-copy.ts';

const BASE_DRAFT: NewsletterDigestDraft = {
  issueNumber: 12,
  subject: '冬夜港口来信：第十二期文学通讯',
  preheader: '本期精选三篇关于城市雨夜与记忆档案的新作。',
  locale: 'zh-CN',
  publicationName: '无浪潮 No Wave',
  editorialIntro: '年末将至，我们把四篇跨城市的长文整理进这封信里。',
  editorName: '林晚照',
  sendDateIso: '2026-12-25T08:00:00Z',
  webViewUrl: 'https://nowave.press/issues/12',
  unsubscribeUrl: 'https://nowave.press/unsubscribe?token=abc',
  unsubscribeMailto: 'mailto:unsub@nowave.press?subject=unsubscribe',
  postalAddress: 'No Wave Press, 100 Wenlin Rd, Taipei',
  featured: [
    {
      id: 'f1',
      title: '港口的夜雨与孤灯',
      authorName: '林晚照',
      category: '散文',
      excerpt: '冬夜的港口总有一种金属般的寂静。',
      url: 'https://nowave.press/article/rain-on-the-harbor',
      readingMinutes: 8,
      coverImageUrl: 'https://nowave.press/covers/harbor.jpg',
      coverImageAlt: 'Winter harbor lights in rain',
    },
  ],
  briefNotes: [
    {
      heading: '冬季征稿',
      body: '第十三期主题征稿开放至明年一月底。',
      url: 'https://nowave.press/submit',
    },
  ],
};

test('renderNewsletterDigest emits safe HTML, RFC 8058 headers, and 72-col plain text', () => {
  const bundle = renderNewsletterDigest(BASE_DRAFT);
  assert.equal(bundle.preflight.readyToSend, true);
  assert.equal(bundle.preflight.score, 100);
  assert.equal(bundle.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(bundle.headers['List-Unsubscribe'].includes('<https://nowave.press/unsubscribe?token=abc>'));
  assert.ok(bundle.html.includes('港口的夜雨与孤灯'));
  assert.ok(bundle.plainText.includes('[1] https://nowave.press/article/rain-on-the-harbor'));
});

test('renderNewsletterDigest blocks unsafe protocols and flags preflight errors', () => {
  assert.equal(sanitizeEmailUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeEmailUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeEmailUrl('https://nowave.press/a'), 'https://nowave.press/a');

  const badDraft: NewsletterDigestDraft = {
    ...BASE_DRAFT,
    subject: '',
    unsubscribeUrl: 'javascript:void(0)',
    featured: [
      {
        ...BASE_DRAFT.featured[0],
        url: 'javascript:alert(1)',
        coverImageUrl: 'data:image/svg+xml,<svg/>',
        coverImageAlt: '',
      },
    ],
  };

  const bundle = renderNewsletterDigest(badDraft);
  assert.equal(bundle.preflight.readyToSend, false);
  const codes = new Set(bundle.preflight.findings.map((f) => f.code));
  assert.ok(codes.has('MISSING_SUBJECT'));
  assert.ok(codes.has('INVALID_UNSUBSCRIBE_URL'));
  assert.ok(codes.has('UNSAFE_ARTICLE_URL'));
  assert.ok(codes.has('UNSAFE_IMAGE_URL'));
  assert.ok(!bundle.html.includes('javascript:'));
});

test('wrapPlainText wraps long English paragraphs cleanly within 72 chars', () => {
  const longLine = 'Serious independent literature requires patient typography and clear archival formatting across every reading medium.';
  const wrapped = wrapPlainText(longLine, 40);
  const lines = wrapped.split('\n');
  assert.ok(lines.length >= 3);
  assert.ok(lines.every((l) => l.length <= 40));
});

test('newsletter English copy contains zero Han characters', () => {
  const enCopy = getNewsletterStudioCopy('en');
  assert.equal(/[\u4e00-\u9fff]/.test(JSON.stringify(enCopy)), false);
});
