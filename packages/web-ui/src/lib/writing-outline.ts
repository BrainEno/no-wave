/**
 * Document outline extraction & live literary proof-preview model from
 * Lexical editor state. Pure client-side helpers with zero network calls so
 * writers can jump across chapters in long manuscripts and inspect a printed-
 * page proof before publishing.
 */

import type { LexicalEditorStateJson } from './lexical-article-state.ts';

export interface OutlineHeading {
  /** Zero-based index among all headings in the document (maps to DOM h2/h3/h4). */
  readonly headingIndex: number;
  readonly level: 2 | 3 | 4;
  readonly text: string;
  /** CJK characters + Latin words inside this section up to the next heading. */
  readonly sectionWords: number;
}

export interface ProofInlineRun {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikethrough?: boolean;
  readonly code?: boolean;
  readonly href?: string;
}

export type ProofBlock =
  | { readonly kind: 'heading'; readonly level: 2 | 3 | 4; readonly runs: readonly ProofInlineRun[] }
  | { readonly kind: 'paragraph'; readonly runs: readonly ProofInlineRun[] }
  | { readonly kind: 'quote'; readonly runs: readonly ProofInlineRun[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly (readonly ProofInlineRun[])[] }
  | { readonly kind: 'code'; readonly language: string; readonly text: string }
  | { readonly kind: 'image'; readonly src: string; readonly alt: string; readonly caption: string };

function countLiteraryUnits(text: string): number {
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? [];
  const latin = text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? [];
  return cjk.length + latin.length;
}

function collectPlainText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const rec = node as Record<string, unknown>;
  if (rec.type === 'text' && typeof rec.text === 'string') return rec.text;
  if (rec.type === 'linebreak') return '\n';
  if (!Array.isArray(rec.children)) return '';
  return rec.children.map(collectPlainText).join('');
}

function parseHeadingLevel(tag: unknown): 2 | 3 | 4 | null {
  if (tag === 'h2') return 2;
  if (tag === 'h3') return 3;
  if (tag === 'h4') return 4;
  return null;
}

/**
 * Extracts H2–H4 headings along with the word/character count of each section
 * so long-form writers can navigate and check section balance at a glance.
 */
export function extractManuscriptOutline(
  editorState: LexicalEditorStateJson | null,
): readonly OutlineHeading[] {
  const children = editorState?.root?.children;
  if (!Array.isArray(children) || children.length === 0) return [];

  const sections: { headingIndex: number; level: 2 | 3 | 4; text: string; words: number }[] = [];
  let headingIndex = 0;

  for (const child of children) {
    if (!child || typeof child !== 'object') continue;
    const rec = child as Record<string, unknown>;
    if (rec.type === 'heading') {
      const level = parseHeadingLevel(rec.tag);
      if (level !== null) {
        const text = collectPlainText(rec).trim();
        sections.push({
          headingIndex,
          level,
          text: text || '（未命名小节）',
          words: 0,
        });
        headingIndex += 1;
        continue;
      }
    }
    const current = sections.at(-1);
    if (current) {
      current.words += countLiteraryUnits(collectPlainText(rec));
    }
  }

  return sections.map((sec) => ({
    headingIndex: sec.headingIndex,
    level: sec.level,
    text: sec.text,
    sectionWords: sec.words,
  }));
}

function collectInlineRuns(nodes: unknown, href?: string): ProofInlineRun[] {
  if (!Array.isArray(nodes)) return [];
  const runs: ProofInlineRun[] = [];
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.length > 0) {
      const fmt = typeof rec.format === 'number' ? rec.format : 0;
      runs.push({
        text: rec.text,
        bold: Boolean(fmt & 1),
        italic: Boolean(fmt & 2),
        strikethrough: Boolean(fmt & 4),
        underline: Boolean(fmt & 8),
        code: Boolean(fmt & 16),
        ...(href ? { href } : {}),
      });
    } else if (rec.type === 'linebreak') {
      runs.push({ text: '\n' });
    } else if (rec.type === 'link') {
      const url = typeof rec.url === 'string' ? rec.url : undefined;
      const safeHref =
        url && (url.startsWith('/') || url.startsWith('https://') || url.startsWith('http://'))
          ? url
          : undefined;
      runs.push(...collectInlineRuns(rec.children, safeHref));
    } else if (Array.isArray(rec.children)) {
      runs.push(...collectInlineRuns(rec.children, href));
    }
  }
  return runs;
}

/**
 * Converts live Lexical editor state into clean semantic blocks for the
 * in-desk Reading Proof Preview ("清样预览").
 */
export function buildProofBlocks(
  editorState: LexicalEditorStateJson | null,
): readonly ProofBlock[] {
  const children = editorState?.root?.children;
  if (!Array.isArray(children) || children.length === 0) return [];

  const blocks: ProofBlock[] = [];
  for (const raw of children) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    switch (rec.type) {
      case 'heading': {
        const level = parseHeadingLevel(rec.tag) ?? 2;
        const runs = collectInlineRuns(rec.children);
        if (runs.some((r) => r.text.trim().length > 0)) {
          blocks.push({ kind: 'heading', level, runs });
        }
        break;
      }
      case 'paragraph': {
        const runs = collectInlineRuns(rec.children);
        if (runs.some((r) => r.text.trim().length > 0)) {
          blocks.push({ kind: 'paragraph', runs });
        }
        break;
      }
      case 'quote': {
        const runs = collectInlineRuns(rec.children);
        if (runs.some((r) => r.text.trim().length > 0)) {
          blocks.push({ kind: 'quote', runs });
        }
        break;
      }
      case 'list': {
        const ordered = rec.listType === 'number' || rec.tag === 'ol';
        const items: (readonly ProofInlineRun[])[] = [];
        if (Array.isArray(rec.children)) {
          for (const item of rec.children) {
            if (!item || typeof item !== 'object') continue;
            const runs = collectInlineRuns((item as Record<string, unknown>).children);
            if (runs.some((r) => r.text.trim().length > 0)) {
              items.push(runs);
            }
          }
        }
        if (items.length > 0) {
          blocks.push({ kind: 'list', ordered, items });
        }
        break;
      }
      case 'code': {
        const text = collectPlainText(rec);
        const language = typeof rec.language === 'string' ? rec.language : '';
        if (text.trim().length > 0) {
          blocks.push({ kind: 'code', language, text });
        }
        break;
      }
      case 'article-image':
      case 'image': {
        const src = typeof rec.src === 'string' ? rec.src : '';
        const alt = typeof rec.alt === 'string' ? rec.alt : '';
        const caption = typeof rec.caption === 'string' ? rec.caption : '';
        if (src) {
          blocks.push({ kind: 'image', src, alt, caption });
        }
        break;
      }
      default: {
        const runs = collectInlineRuns(rec.children);
        if (runs.some((r) => r.text.trim().length > 0)) {
          blocks.push({ kind: 'paragraph', runs });
        }
        break;
      }
    }
  }
  return blocks;
}
