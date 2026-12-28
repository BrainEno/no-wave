/**
 * Writing Desk Shortcuts, Auto-Save Policy, Live Literary Metrics & Calm Save-State Copy.
 */

import type { LexicalEditorStateJson } from './lexical-article-state.ts';

export interface ShortcutKeyEvent {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

/**
 * Matches Cmd+S (macOS) or Ctrl+S (Windows/Linux) while ignoring IME composition
 * and Alt/Shift combinations.
 */
export function isSaveShortcut(event: ShortcutKeyEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === 's';
}

/**
 * Matches Cmd+Shift+F or Ctrl+Shift+F to toggle calm Focus / Zen writing mode.
 */
export function isFocusModeShortcut(event: ShortcutKeyEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === 'f';
}

/**
 * Matches Cmd+Shift+P or Ctrl+Shift+P to toggle live Reading Proof Preview ("清样预览").
 */
export function isProofPreviewShortcut(event: ShortcutKeyEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false;
  return event.key.toLowerCase() === 'p';
}

/**
 * Matches Cmd+/ or Ctrl+/ to toggle the Keyboard & Markdown Shortcuts reference sheet (#508).
 */
export function isShortcutsHelpShortcut(event: ShortcutKeyEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  return event.key === '/';
}

export interface AutoSaveGateInput {
  readonly autoSaveEnabled: boolean;
  readonly articleId: string | null;
  readonly articleStatus: 'draft' | 'published' | null;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly lockedByPendingCreate: boolean;
  readonly offline: boolean;
  readonly title: string;
}

/**
 * Auto-save runs silently only for saved drafts that have unsaved edits and a
 * non-empty title. Published works are never silently mutated in the background
 * (writers press Cmd+S or click "保存更新" deliberately).
 */
export function shouldAutoSaveDraft(input: AutoSaveGateInput): boolean {
  if (!input.autoSaveEnabled) return false;
  if (!input.articleId) return false;
  if (input.articleStatus !== 'draft') return false;
  if (!input.dirty || input.saving || input.lockedByPendingCreate || input.offline) return false;
  return input.title.trim().length > 0;
}

export interface LiveWritingMetrics {
  readonly chars: number;
  readonly words: number;
  readonly paragraphs: number;
  readonly readingMinutes: number;
  readonly plainText: string;
}

function collectNodeText(node: unknown, chunks: string[], paragraphCounter: { count: number }): void {
  if (!node || typeof node !== 'object') return;
  const record = node as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  if (type === 'text' && typeof record.text === 'string') {
    chunks.push(record.text);
    return;
  }
  if (type === 'linebreak') {
    chunks.push('\n');
    return;
  }
  const children = Array.isArray(record.children) ? record.children : null;
  if (!children) return;

  const isBlock =
    type === 'paragraph' ||
    type === 'heading' ||
    type === 'quote' ||
    type === 'listitem';
  const beforeLen = chunks.length;
  for (const child of children) {
    collectNodeText(child, chunks, paragraphCounter);
  }
  if (isBlock) {
    const added = chunks.slice(beforeLen).join('').trim();
    if (added.length > 0) {
      paragraphCounter.count += 1;
    }
    chunks.push('\n');
  }
}

export function extractEditorPlainText(editorState: LexicalEditorStateJson | null): {
  readonly plainText: string;
  readonly paragraphs: number;
} {
  if (!editorState?.root) {
    return { plainText: '', paragraphs: 0 };
  }
  const chunks: string[] = [];
  const paragraphCounter = { count: 0 };
  collectNodeText(editorState.root, chunks, paragraphCounter);
  return {
    plainText: chunks.join('').replace(/\n{3,}/g, '\n\n').trim(),
    paragraphs: paragraphCounter.count,
  };
}

/**
 * Counts literary words across mixed CJK characters and Latin/alphabetic tokens.
 * Shared by both whole-manuscript metrics and live selection word count (#508).
 */
export function countTextWords(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = text.replace(/[\u3400-\u9FFF\uF900-\uFAFF]/g, ' ');
  const latinWords = nonCjk
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0).length;
  return cjkCount + latinWords;
}

export function computeLiveWritingMetrics(
  editorState: LexicalEditorStateJson | null,
): LiveWritingMetrics {
  const { plainText, paragraphs } = extractEditorPlainText(editorState);
  const nonWhitespace = plainText.replace(/\s+/g, '');
  const chars = nonWhitespace.length;
  const words = countTextWords(plainText);
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 380));
  return { chars, words, paragraphs, readingMinutes, plainText };
}

export interface SaveWhisperInput {
  readonly saving: boolean;
  readonly autoSaving: boolean;
  readonly dirty: boolean;
  readonly offline: boolean;
  readonly localCachedAt: number | null;
  readonly serverSavedAt: number | null;
  readonly hasArticle: boolean;
  readonly isMac: boolean;
}

export function formatSaveWhisper(input: SaveWhisperInput): {
  readonly tone: 'saved' | 'saving' | 'dirty' | 'offline';
  readonly text: string;
} {
  const shortcut = input.isMac ? '⌘S' : 'Ctrl+S';
  if (input.offline) {
    return {
      tone: 'offline',
      text: input.localCachedAt
        ? '网络已断开，改动已暂存本机，联网后将自动同步'
        : '当前离线，请保持页面开启或在下方导出备份',
    };
  }
  if (input.autoSaving) {
    return { tone: 'saving', text: '正在静默保存草稿……' };
  }
  if (input.saving) {
    return { tone: 'saving', text: '正在保存文稿……' };
  }
  if (input.dirty) {
    return {
      tone: 'dirty',
      text: `有未保存的修改 · 按 ${shortcut} 随时保存`,
    };
  }
  if (input.serverSavedAt) {
    const time = new Date(input.serverSavedAt).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return { tone: 'saved', text: `已云端保存 · ${time}` };
  }
  if (input.hasArticle) {
    return { tone: 'saved', text: '文稿已同步云端' };
  }
  return { tone: 'saved', text: `新稿纸已就绪 · 按 ${shortcut} 保存草稿` };
}
