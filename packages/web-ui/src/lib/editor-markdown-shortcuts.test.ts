import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchBlockMarkdownTrigger,
  matchInlineMarkdownTrigger,
} from './editor-markdown-shortcuts.ts';

test('matchBlockMarkdownTrigger matches supported H2-H4, quote, lists, and code blocks', () => {
  assert.deepEqual(matchBlockMarkdownTrigger('## 第一章'), { kind: 'h2', remainder: '第一章' });
  assert.deepEqual(matchBlockMarkdownTrigger('### 小节'), { kind: 'h3', remainder: '小节' });
  assert.deepEqual(matchBlockMarkdownTrigger('#### 细目 '), { kind: 'h4', remainder: '细目 ' });
  assert.deepEqual(matchBlockMarkdownTrigger('> 引文内容'), { kind: 'quote', remainder: '引文内容' });
  assert.deepEqual(matchBlockMarkdownTrigger('- 列表项'), { kind: 'ul', remainder: '列表项' });
  assert.deepEqual(matchBlockMarkdownTrigger('* 列表项'), { kind: 'ul', remainder: '列表项' });
  assert.deepEqual(matchBlockMarkdownTrigger('1. 第一步'), { kind: 'ol', remainder: '第一步' });
  assert.deepEqual(matchBlockMarkdownTrigger('```'), { kind: 'code', remainder: '' });
  assert.deepEqual(matchBlockMarkdownTrigger('``` '), { kind: 'code', remainder: '' });
});

test('matchBlockMarkdownTrigger rejects unsupported H1 and non-trigger text', () => {
  assert.equal(matchBlockMarkdownTrigger('# 一级标题'), null);
  assert.equal(matchBlockMarkdownTrigger('##### 五级标题'), null);
  assert.equal(matchBlockMarkdownTrigger('##没有空格'), null);
  assert.equal(matchBlockMarkdownTrigger('正文中的 ## 不是标题'), null);
  assert.equal(matchBlockMarkdownTrigger(''), null);
});

test('matchInlineMarkdownTrigger matches bold, italic, inline code, and strikethrough for CJK and Latin text', () => {
  assert.deepEqual(matchInlineMarkdownTrigger('这是一段 **重点文字**'), {
    format: 'bold',
    matchStart: 5,
    matchEnd: 13,
    content: '重点文字',
  });
  assert.deepEqual(matchInlineMarkdownTrigger('**Hello World**'), {
    format: 'bold',
    matchStart: 0,
    matchEnd: 15,
    content: 'Hello World',
  });
  assert.deepEqual(matchInlineMarkdownTrigger('引用 `const x = 1`'), {
    format: 'code',
    matchStart: 3,
    matchEnd: 16,
    content: 'const x = 1',
  });
  assert.deepEqual(matchInlineMarkdownTrigger('删掉 ~~旧段落~~'), {
    format: 'strikethrough',
    matchStart: 3,
    matchEnd: 10,
    content: '旧段落',
  });
  assert.deepEqual(matchInlineMarkdownTrigger('这是 *斜体*'), {
    format: 'italic',
    matchStart: 3,
    matchEnd: 7,
    content: '斜体',
  });
});

test('matchInlineMarkdownTrigger ignores empty or malformed delimiters', () => {
  assert.equal(matchInlineMarkdownTrigger('** **'), null);
  assert.equal(matchInlineMarkdownTrigger('* *'), null);
  assert.equal(matchInlineMarkdownTrigger('``'), null);
  assert.equal(matchInlineMarkdownTrigger('plain text'), null);
  assert.equal(matchInlineMarkdownTrigger('**not closed'), null);
});
