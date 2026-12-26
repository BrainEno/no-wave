/**
 * Pure literary typography helpers for Chinese prose and poetry inside the
 * Lexical authoring desk. Normalizes common ASCII punctuation into standard
 * Chinese literary punctuation while skipping code blocks and URLs.
 */

import type { LexicalEditorStateJson } from './lexical-article-state.ts';

const URL_SEGMENT_PATTERN = /(https?:\/\/[^\s]+|\/api\/[^\s]+)/g;
const CJK_CHAR_PATTERN = /[\u3400-\u9FFF\uF900-\uFAFF]/;

function tidyNonUrlSegment(segment: string): { readonly text: string; readonly changes: number } {
  let working = segment;
  let changes = 0;

  // 1. ASCII ellipsis ("..." or more dots) -> Chinese doubled ellipsis "……"
  working = working.replace(/\.{3,}/g, (match) => {
    changes += 1;
    return match.length >= 6 ? '……' : '……';
  });

  // 2. Double ASCII hyphen ("--") -> Chinese em-dash "——"
  // Avoid touching CLI-like flags ("--flag") or horizontal rules ("---" alone).
  working = working.replace(/(^|[^-\w])--(?!-)(?![a-zA-Z0-9])/g, (_match, prefix: string) => {
    changes += 1;
    return `${prefix}——`;
  });

  // 3. Paired ASCII double quotes around text containing CJK -> Chinese curved quotes “...”
  working = working.replace(/"([^"\n]+)"/g, (match, inner: string) => {
    if (!CJK_CHAR_PATTERN.test(inner)) return match;
    changes += 1;
    return `“${inner}”`;
  });

  // 4. Trim trailing spaces/tabs before a soft newline.
  working = working.replace(/[ \t]+(?=\n)/g, () => {
    changes += 1;
    return '';
  });

  return { text: working, changes };
}

/**
 * Normalizes common ASCII punctuation in a single text run without disturbing
 * embedded URLs.
 */
export function tidyLiteraryText(input: string): { readonly text: string; readonly changes: number } {
  if (!input) return { text: input, changes: 0 };
  let totalChanges = 0;
  let lastIndex = 0;
  const parts: string[] = [];

  for (const match of input.matchAll(URL_SEGMENT_PATTERN)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      const cleaned = tidyNonUrlSegment(input.slice(lastIndex, start));
      parts.push(cleaned.text);
      totalChanges += cleaned.changes;
    }
    parts.push(match[0]);
    lastIndex = start + match[0].length;
  }

  if (lastIndex < input.length) {
    const cleaned = tidyNonUrlSegment(input.slice(lastIndex));
    parts.push(cleaned.text);
    totalChanges += cleaned.changes;
  }

  return { text: parts.join(''), changes: totalChanges };
}

function tidyNode(node: unknown, insideCode: boolean): { readonly node: unknown; readonly changes: number } {
  if (!node || typeof node !== 'object') {
    return { node, changes: 0 };
  }
  const record = node as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  const isCodeContext = insideCode || type === 'code' || type === 'code-highlight';

  if (isCodeContext) {
    return { node, changes: 0 };
  }

  // Inline code bitmask in Lexical TextNode format is 16 (IS_CODE = 1 << 4).
  if (type === 'text' && typeof record.text === 'string') {
    const format = typeof record.format === 'number' ? record.format : 0;
    if ((format & 16) !== 0) {
      return { node, changes: 0 };
    }
    const cleaned = tidyLiteraryText(record.text);
    if (cleaned.changes === 0) {
      return { node, changes: 0 };
    }
    return {
      node: { ...record, text: cleaned.text },
      changes: cleaned.changes,
    };
  }

  if (!Array.isArray(record.children)) {
    return { node, changes: 0 };
  }

  let totalChanges = 0;
  let mutated = false;
  const nextChildren = record.children.map((child) => {
    const result = tidyNode(child, false);
    if (result.changes > 0) {
      totalChanges += result.changes;
      mutated = true;
    }
    return result.node;
  });

  if (!mutated) {
    return { node, changes: 0 };
  }
  return {
    node: { ...record, children: nextChildren },
    changes: totalChanges,
  };
}

/**
 * Returns an updated Lexical editor state JSON with normalized Chinese literary
 * punctuation across prose/heading/quote/list text nodes, skipping code blocks
 * and inline code.
 */
export function tidyLexicalEditorState(
  editorState: LexicalEditorStateJson | null,
): { readonly nextState: LexicalEditorStateJson | null; readonly changes: number } {
  if (!editorState?.root) {
    return { nextState: editorState, changes: 0 };
  }
  const result = tidyNode(editorState.root, false);
  if (result.changes === 0) {
    return { nextState: editorState, changes: 0 };
  }
  return {
    nextState: {
      ...editorState,
      root: result.node as LexicalEditorStateJson['root'],
    },
    changes: result.changes,
  };
}
