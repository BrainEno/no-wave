/**
 * Bilingual slash command catalog & query matcher for the Lexical editor (#507).
 * Inspired by Ghost Koenig and Outline; strictly aligned with Content Contract v1.
 */

export type SlashCommandId =
  | 'h2'
  | 'h3'
  | 'h4'
  | 'quote'
  | 'ul'
  | 'ol'
  | 'code'
  | 'image'
  | 'link';

export interface SlashCommandItem {
  readonly id: SlashCommandId;
  readonly badge: string;
  readonly label: string;
  readonly hint: string;
  readonly keywords: readonly string[];
}

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    id: 'h2',
    badge: 'H2',
    label: '二级标题',
    hint: '章节主标题（或输入 ## + 空格）',
    keywords: ['h2', 'heading', 'title', 'biaoti', '标题', '二级', '章节'],
  },
  {
    id: 'h3',
    badge: 'H3',
    label: '三级标题',
    hint: '小节标题（或输入 ### + 空格）',
    keywords: ['h3', 'heading', 'subheading', 'biaoti', '标题', '三级', '小节'],
  },
  {
    id: 'h4',
    badge: 'H4',
    label: '四级标题',
    hint: '细分段落标题（或输入 #### + 空格）',
    keywords: ['h4', 'heading', 'biaoti', '标题', '四级'],
  },
  {
    id: 'quote',
    badge: '“',
    label: '引文块',
    hint: '摘录、题记或人物引语（或输入 > + 空格）',
    keywords: ['quote', 'blockquote', 'yinwen', 'yinyong', '引文', '引用', '题记'],
  },
  {
    id: 'ul',
    badge: '•',
    label: '无序列表',
    hint: '并列条目（或输入 - + 空格）',
    keywords: ['ul', 'bullet', 'list', 'liebiao', '无序', '列表'],
  },
  {
    id: 'ol',
    badge: '1.',
    label: '有序列表',
    hint: '编号步骤或序目（或输入 1. + 空格）',
    keywords: ['ol', 'ordered', 'number', 'list', 'liebiao', '有序', '编号', '列表'],
  },
  {
    id: 'code',
    badge: '</>',
    label: '代码块',
    hint: '等宽排版的文本或代码片段（或输入 ```）',
    keywords: ['code', 'pre', 'daima', '代码', '等宽'],
  },
  {
    id: 'image',
    badge: '图',
    label: '插入图片',
    hint: '上传 JPEG / PNG / WebP 并添加图注',
    keywords: ['image', 'img', 'photo', 'picture', 'tupian', '图片', '插图'],
  },
  {
    id: 'link',
    badge: '链',
    label: '插入链接',
    hint: '添加外部链接或站内文章路径',
    keywords: ['link', 'url', 'href', 'lianjie', '链接'],
  },
];

export interface SlashQueryMatch {
  readonly query: string;
  readonly triggerOffset: number;
}

/**
 * Matches `/query` typed at the very start of an empty paragraph.
 * Returns null if there is other text before `/` or whitespace in the query.
 */
export function matchSlashQuery(textBeforeCaret: string): SlashQueryMatch | null {
  if (!textBeforeCaret.startsWith('/')) return null;
  if (textBeforeCaret.length > 25) return null;
  const query = textBeforeCaret.slice(1);
  if (/\s/.test(query)) return null;
  return { query, triggerOffset: 0 };
}

/**
 * Filters slash commands by bilingual query against id, label, hint, and keywords.
 */
export function filterSlashCommands(query: string): readonly SlashCommandItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter((item) => {
    if (item.id.includes(normalized)) return true;
    if (item.label.toLowerCase().includes(normalized)) return true;
    if (item.hint.toLowerCase().includes(normalized)) return true;
    return item.keywords.some((kw) => kw.toLowerCase().includes(normalized));
  });
}
