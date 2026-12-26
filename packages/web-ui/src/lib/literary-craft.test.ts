import assert from 'node:assert/strict';
import test from 'node:test';
import { tidyLexicalEditorState, tidyLiteraryText } from './literary-craft.ts';
import type { LexicalEditorStateJson } from './lexical-article-state.ts';

test('tidyLiteraryText converts ASCII ellipsis, em-dash, and CJK quotes while preserving URLs and flags', () => {
  const input = '他说"窗外在下雨"...接着停顿了一下--看 https://example.com/a--b...c 和 --flag';
  const result = tidyLiteraryText(input);

  assert.equal(
    result.text,
    '他说“窗外在下雨”……接着停顿了一下——看 https://example.com/a--b...c 和 --flag',
  );
  assert.equal(result.changes, 3);
});

test('tidyLiteraryText leaves already-tidy literary prose and English quotes untouched', () => {
  const input = '他说“夜很长”……\nHe said "goodnight" quietly.';
  const result = tidyLiteraryText(input);
  assert.equal(result.text, input);
  assert.equal(result.changes, 0);
});

test('tidyLexicalEditorState tidies prose/quote nodes while skipping code blocks and inline code', () => {
  const state: LexicalEditorStateJson = {
    root: {
      type: 'root',
      version: 1,
      children: [
        {
          type: 'paragraph',
          version: 1,
          children: [
            { type: 'text', version: 1, format: 0, text: '灯火熄了...他说"明天见"--  \n然后转身。' },
            { type: 'text', version: 1, format: 16, text: 'const x = "中文"... -- keep' },
          ],
        },
        {
          type: 'code',
          version: 1,
          children: [
            { type: 'code-highlight', version: 1, text: '// "代码注释"... -- keep' },
          ],
        },
      ],
    },
  };

  const result = tidyLexicalEditorState(state);
  assert.equal(result.changes, 4);
  assert.ok(result.nextState);
  const para = result.nextState.root.children[0] as { children: Array<{ text: string }> };
  assert.equal(para.children[0]!.text, '灯火熄了……他说“明天见”——\n然后转身。');
  assert.equal(para.children[1]!.text, 'const x = "中文"... -- keep');
  const code = result.nextState.root.children[1] as { children: Array<{ text: string }> };
  assert.equal(code.children[0]!.text, '// "代码注释"... -- keep');

  // Idempotent on second pass
  const second = tidyLexicalEditorState(result.nextState);
  assert.equal(second.changes, 0);
  assert.equal(second.nextState, result.nextState);
});
