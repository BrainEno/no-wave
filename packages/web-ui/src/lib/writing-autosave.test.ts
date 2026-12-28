import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLiveWritingMetrics,
  countTextWords,
  formatSaveWhisper,
  isFocusModeShortcut,
  isProofPreviewShortcut,
  isSaveShortcut,
  isShortcutsHelpShortcut,
  shouldAutoSaveDraft,
} from './writing-autosave.ts';
import type { LexicalEditorStateJson } from './lexical-article-state.ts';

test('isSaveShortcut matches Cmd+S and Ctrl+S while ignoring IME composition and modifiers', () => {
  assert.equal(
    isSaveShortcut({ key: 's', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
    true,
  );
  assert.equal(
    isSaveShortcut({ key: 'S', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }),
    true,
  );
  // Ignore IME composition
  assert.equal(
    isSaveShortcut({
      key: 's',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: true,
    }),
    false,
  );
  assert.equal(
    isSaveShortcut({
      key: 's',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      keyCode: 229,
    }),
    false,
  );
  // Ignore Shift+Cmd+S or Alt+Ctrl+S
  assert.equal(
    isSaveShortcut({ key: 's', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }),
    false,
  );
  assert.equal(
    isSaveShortcut({ key: 's', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false }),
    false,
  );
});

test('isFocusModeShortcut matches Cmd+Shift+F and Ctrl+Shift+F', () => {
  assert.equal(
    isFocusModeShortcut({ key: 'f', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }),
    true,
  );
  assert.equal(
    isFocusModeShortcut({ key: 'F', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true }),
    true,
  );
  assert.equal(
    isFocusModeShortcut({ key: 'f', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
    false,
  );
});

test('isProofPreviewShortcut matches Cmd+Shift+P and Ctrl+Shift+P', () => {
  assert.equal(
    isProofPreviewShortcut({ key: 'p', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }),
    true,
  );
  assert.equal(
    isProofPreviewShortcut({ key: 'P', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true }),
    true,
  );
  assert.equal(
    isProofPreviewShortcut({ key: 'p', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
    false,
  );
});

test('shouldAutoSaveDraft only auto-saves dirty drafts with a title and never silently mutates published works', () => {
  const base = {
    autoSaveEnabled: true,
    articleId: 'art-1',
    articleStatus: 'draft' as const,
    dirty: true,
    saving: false,
    lockedByPendingCreate: false,
    offline: false,
    title: '夜雨寄北',
  };
  assert.equal(shouldAutoSaveDraft(base), true);
  assert.equal(shouldAutoSaveDraft({ ...base, articleStatus: 'published' }), false);
  assert.equal(shouldAutoSaveDraft({ ...base, articleId: null }), false);
  assert.equal(shouldAutoSaveDraft({ ...base, autoSaveEnabled: false }), false);
  assert.equal(shouldAutoSaveDraft({ ...base, dirty: false }), false);
  assert.equal(shouldAutoSaveDraft({ ...base, saving: true }), false);
  assert.equal(shouldAutoSaveDraft({ ...base, offline: true }), false);
  assert.equal(shouldAutoSaveDraft({ ...base, title: '   ' }), false);
});

test('computeLiveWritingMetrics extracts CJK + English words, paragraphs, and reading time', () => {
  const state: LexicalEditorStateJson = {
    root: {
      type: 'root',
      version: 1,
      children: [
        {
          type: 'paragraph',
          version: 1,
          children: [{ type: 'text', version: 1, text: '窗外的雨下了整夜。' }],
        },
        {
          type: 'paragraph',
          version: 1,
          children: [{ type: 'text', version: 1, text: 'Quiet ink on paper.' }],
        },
      ],
    },
  };
  const metrics = computeLiveWritingMetrics(state);
  assert.equal(metrics.paragraphs, 2);
  assert.ok(metrics.chars > 20);
  assert.ok(metrics.words >= 12);
  assert.equal(metrics.readingMinutes, 1);
});

test('formatSaveWhisper returns calm literary status messages for each state', () => {
  const offline = formatSaveWhisper({
    saving: false,
    autoSaving: false,
    dirty: true,
    offline: true,
    localCachedAt: Date.now(),
    serverSavedAt: null,
    hasArticle: true,
    isMac: true,
  });
  assert.equal(offline.tone, 'offline');
  assert.match(offline.text, /网络已断开/);

  const dirty = formatSaveWhisper({
    saving: false,
    autoSaving: false,
    dirty: true,
    offline: false,
    localCachedAt: null,
    serverSavedAt: null,
    hasArticle: true,
    isMac: true,
  });
  assert.equal(dirty.tone, 'dirty');
  assert.match(dirty.text, /⌘S/);

  const autoSaving = formatSaveWhisper({
    saving: false,
    autoSaving: true,
    dirty: true,
    offline: false,
    localCachedAt: null,
    serverSavedAt: null,
    hasArticle: true,
    isMac: false,
  });
  assert.equal(autoSaving.tone, 'saving');
  assert.match(autoSaving.text, /静默保存/);
});

test('countTextWords counts mixed CJK characters and Latin words accurately', () => {
  assert.equal(countTextWords(''), 0);
  assert.equal(countTextWords('   \n\t '), 0);
  assert.equal(countTextWords('夜雨寄北'), 4);
  assert.equal(countTextWords('No Wave literary journal'), 4);
  assert.equal(countTextWords('无浪潮 No Wave 文学'), 7);
});

test('isShortcutsHelpShortcut matches Cmd+/ and Ctrl+/ while ignoring IME and extra modifiers', () => {
  assert.equal(
    isShortcutsHelpShortcut({ key: '/', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
    true,
  );
  assert.equal(
    isShortcutsHelpShortcut({ key: '/', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }),
    true,
  );
  assert.equal(
    isShortcutsHelpShortcut({ key: '/', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }),
    false,
  );
  assert.equal(
    isShortcutsHelpShortcut({
      key: '/',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: true,
    }),
    false,
  );
});
