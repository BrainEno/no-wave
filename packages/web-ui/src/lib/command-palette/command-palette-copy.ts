import type { Locale } from "../content.ts";

export interface CommandPaletteCopy {
  readonly triggerLabel: string;
  readonly triggerShort: string;
  readonly dialogLabel: string;
  readonly inputPlaceholder: string;
  readonly inputAriaLabel: string;
  readonly emptyState: (query: string) => string;
  readonly emptyHint: string;
  readonly closeLabel: string;
  readonly clearRecentLabel: string;
  readonly clearQueryLabel: string;
  readonly resultCount: (count: number) => string;
  readonly groups: {
    readonly recent: string;
    readonly context: string;
    readonly reader: string;
    readonly writing: string;
    readonly studio: string;
    readonly account: string;
    readonly quickAction: string;
  };
  readonly hints: {
    readonly navigate: string;
    readonly select: string;
    readonly close: string;
  };
  readonly status: {
    readonly copiedLink: string;
    readonly switchedLocale: string;
    readonly scrolledTop: string;
  };
}

const ZH_COPY: CommandPaletteCopy = {
  triggerLabel: "打开全局命令面板 ⌘K",
  triggerShort: "命令",
  dialogLabel: "全局命令面板",
  inputPlaceholder: "跳转页面、直达写作工坊，或执行操作……",
  inputAriaLabel: "搜索导航或命令",
  emptyState: (query) => `未找到与「${query}」匹配的页面或命令`,
  emptyHint: "试试输入：写作、校对、投稿、书单、私信、翻译、期刊或快捷键名称。",
  closeLabel: "关闭",
  clearRecentLabel: "清空最近",
  clearQueryLabel: "清空搜索",
  resultCount: (count) => `共 ${count} 项可用`,
  groups: {
    recent: "最近使用",
    context: "当前页面",
    reader: "阅读与发现",
    writing: "写作台",
    studio: "文稿与出版工坊",
    account: "账户与互动",
    quickAction: "快捷操作",
  },
  hints: {
    navigate: "↑↓ 选择",
    select: "↵ 打开",
    close: "Esc 关闭",
  },
  status: {
    copiedLink: "已复制当前页面链接",
    switchedLocale: "正在切换界面语言",
    scrolledTop: "已回到页面顶部",
  },
};

const EN_COPY: CommandPaletteCopy = {
  triggerLabel: "Open global command palette ⌘K",
  triggerShort: "Commands",
  dialogLabel: "Global command palette",
  inputPlaceholder:
    "Jump to a page, open a writing workbench, or run an action…",
  inputAriaLabel: "Search navigation or commands",
  emptyState: (query) => `No pages or commands match "${query}"`,
  emptyHint:
    "Try: write, proofread, submissions, reading list, messages, translate, or issues.",
  closeLabel: "Close",
  clearRecentLabel: "Clear recent",
  clearQueryLabel: "Clear search",
  resultCount: (count) => `${count} available`,
  groups: {
    recent: "Recent",
    context: "Current Page",
    reader: "Reading & Discovery",
    writing: "Writing Desk",
    studio: "Editorial & Publishing",
    account: "Account & Social",
    quickAction: "Quick Actions",
  },
  hints: {
    navigate: "↑↓ Navigate",
    select: "↵ Run",
    close: "Esc Close",
  },
  status: {
    copiedLink: "Copied current page link",
    switchedLocale: "Switching interface language",
    scrolledTop: "Scrolled to top",
  },
};

export function getCommandPaletteCopy(locale: Locale): CommandPaletteCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
