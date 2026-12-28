/**
 * Pure Markdown typing trigger matchers for the Lexical authoring editor (#505).
 * Strictly aligned with No Wave Content Contract v1 (H2-H4, quote, ul, ol, code,
 * bold, italic, inline code, strikethrough) with zero external dependencies.
 */

export type BlockMarkdownKind = 'h2' | 'h3' | 'h4' | 'quote' | 'ul' | 'ol' | 'code';

export interface BlockMarkdownMatch {
  readonly kind: BlockMarkdownKind;
  readonly remainder: string;
}

const BLOCK_PATTERNS: ReadonlyArray<{
  readonly kind: BlockMarkdownKind;
  readonly pattern: RegExp;
}> = [
  { kind: 'h4', pattern: /^####\s(.*)$/ },
  { kind: 'h3', pattern: /^###\s(.*)$/ },
  { kind: 'h2', pattern: /^##\s(.*)$/ },
  { kind: 'quote', pattern: /^>\s(.*)$/ },
  { kind: 'ul', pattern: /^[-*]\s(.*)$/ },
  { kind: 'ol', pattern: /^1\.\s(.*)$/ },
  { kind: 'code', pattern: /^```\s?(.*)$/ },
];

/**
 * Matches a block-level Markdown prefix typed at the start of a paragraph.
 * Returns null for unsupported levels (such as single `# ` H1) or ordinary text.
 */
export function matchBlockMarkdownTrigger(paragraphText: string): BlockMarkdownMatch | null {
  if (!paragraphText) return null;
  for (const { kind, pattern } of BLOCK_PATTERNS) {
    const match = pattern.exec(paragraphText);
    if (match) {
      return { kind, remainder: match[1] ?? '' };
    }
  }
  return null;
}

export type InlineMarkdownFormat = 'bold' | 'italic' | 'code' | 'strikethrough';

export interface InlineMarkdownMatch {
  readonly format: InlineMarkdownFormat;
  readonly matchStart: number;
  readonly matchEnd: number;
  readonly content: string;
}

const INLINE_PATTERNS: ReadonlyArray<{
  readonly format: InlineMarkdownFormat;
  readonly pattern: RegExp;
}> = [
  // **bold** — must be checked before single *italic*
  { format: 'bold', pattern: /(?:^|(?<=[\s\u3000\u3001\u3002\uff0c\uff08(「『“‘]))\*\*([^\s*](?:[^*]*[^\s*])?)\*\*$/u },
  // ~~strikethrough~~
  { format: 'strikethrough', pattern: /(?:^|(?<=[\s\u3000\u3001\u3002\uff0c\uff08(「『“‘]))~~([^\s~](?:[^~]*[^\s~])?)~~$/u },
  // `inline code`
  { format: 'code', pattern: /`([^`\n]+)`$/u },
  // *italic* — negative lookbehind avoids matching **bold**
  { format: 'italic', pattern: /(?<!\*)\*([^\s*](?:[^*]*[^\s*])?)\*$/u },
];

/**
 * Matches a completed inline Markdown delimiter pair ending right at the caret.
 * Designed to trigger immediately when the writer types the closing delimiter.
 */
export function matchInlineMarkdownTrigger(textBeforeCaret: string): InlineMarkdownMatch | null {
  if (!textBeforeCaret || textBeforeCaret.length < 3) return null;
  for (const { format, pattern } of INLINE_PATTERNS) {
    const match = pattern.exec(textBeforeCaret);
    if (match && typeof match.index === 'number' && match[1]) {
      return {
        format,
        matchStart: match.index,
        matchEnd: textBeforeCaret.length,
        content: match[1],
      };
    }
  }
  return null;
}
