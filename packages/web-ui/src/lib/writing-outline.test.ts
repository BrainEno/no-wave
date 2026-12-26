import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProofBlocks, extractManuscriptOutline } from './writing-outline.ts';
import type { LexicalEditorStateJson } from './lexical-article-state.ts';

function sampleState(): LexicalEditorStateJson {
  return {
    root: {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [{ type: 'text', text: '引子段落，先于所有小节标题。', format: 0 }],
        },
        {
          type: 'heading',
          tag: 'h2',
          children: [{ type: 'text', text: '一、冬夜书桌', format: 0 }],
        },
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: '窗外下着细雨，', format: 0 },
            { type: 'text', text: '台灯亮着', format: 1 },
            { type: 'text', text: '。', format: 0 },
          ],
        },
        {
          type: 'heading',
          tag: 'h3',
          children: [{ type: 'text', text: '关于纸张的手感', format: 0 }],
        },
        {
          type: 'quote',
          children: [{ type: 'text', text: '文字落到纸上才有了重量。', format: 2 }],
        },
        {
          type: 'list',
          listType: 'bullet',
          tag: 'ul',
          children: [
            { type: 'listitem', children: [{ type: 'text', text: '留白', format: 0 }] },
            { type: 'listitem', children: [{ type: 'text', text: '呼吸感', format: 0 }] },
          ],
        },
      ],
    },
  };
}

test('extractManuscriptOutline extracts headings and per-section word counts', () => {
  const outline = extractManuscriptOutline(sampleState());
  assert.equal(outline.length, 2);
  assert.deepEqual(outline[0], {
    headingIndex: 0,
    level: 2,
    text: '一、冬夜书桌',
    sectionWords: 10,
  });
  assert.deepEqual(outline[1], {
    headingIndex: 1,
    level: 3,
    text: '关于纸张的手感',
    sectionWords: 16,
  });
});

test('buildProofBlocks preserves headings, inline marks, quotes, and lists', () => {
  const blocks = buildProofBlocks(sampleState());
  assert.equal(blocks.length, 6);
  assert.equal(blocks[1]?.kind, 'heading');
  assert.equal(blocks[2]?.kind, 'paragraph');
  if (blocks[2]?.kind === 'paragraph') {
    assert.equal(blocks[2].runs[1]?.bold, true);
    assert.equal(blocks[2].runs[1]?.text, '台灯亮着');
  }
  assert.equal(blocks[4]?.kind, 'quote');
  assert.equal(blocks[5]?.kind, 'list');
  if (blocks[5]?.kind === 'list') {
    assert.equal(blocks[5].ordered, false);
    assert.equal(blocks[5].items.length, 2);
  }
});

test('extractManuscriptOutline and buildProofBlocks handle null or empty state safely', () => {
  assert.deepEqual(extractManuscriptOutline(null), []);
  assert.deepEqual(buildProofBlocks(null), []);
});
