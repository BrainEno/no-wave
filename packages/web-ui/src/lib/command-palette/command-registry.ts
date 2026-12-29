import type { Locale } from "../content.ts";
import { homePath } from "../content.ts";
import {
  interactionsPath,
  notificationInboxPath,
} from "../locale-navigation.ts";
import { readingListPath } from "../reading-shelf.ts";
import { tagIndexPath } from "../tag-discovery.ts";
import { matchCommand, type HighlightSegment } from "./fuzzy-matcher.ts";

export type CommandGroupId =
  | "recent"
  | "context"
  | "reader"
  | "writing"
  | "studio"
  | "account"
  | "quickAction";

export type CommandActionKind =
  "navigate" | "event" | "copy-url" | "scroll-top";

export interface PaletteCommand {
  readonly id: string;
  readonly group: Exclude<CommandGroupId, "recent">;
  readonly title: string;
  readonly subtitle: string;
  readonly keywords: readonly string[];
  readonly href?: string;
  readonly actionKind: CommandActionKind;
  readonly customEventName?: string;
  readonly customEventDetail?: Readonly<Record<string, string>>;
  readonly shortcut?: string;
  readonly requiresAuth?: boolean;
  readonly writingRouteOnly?: boolean;
  readonly priority?: number;
}

export interface CommandPaletteContext {
  readonly locale: Locale;
  readonly pathname: string;
  readonly alternateHref: string;
  readonly signedIn: boolean | null;
}

export interface RankedPaletteCommand {
  readonly command: PaletteCommand;
  readonly displayGroup: CommandGroupId;
  readonly score: number;
  readonly titleSegments: readonly HighlightSegment[];
  readonly isRecent: boolean;
}

export const COMMAND_PALETTE_OPEN_EVENT = "no-wave:command-palette:open";
export const EDITOR_STUDIO_ACTION_EVENT = "no-wave:editor:craft-action";

interface BilingualSpec {
  readonly id: string;
  readonly group: Exclude<CommandGroupId, "recent">;
  readonly zhTitle: string;
  readonly zhSubtitle: string;
  readonly enTitle: string;
  readonly enSubtitle: string;
  readonly keywords: readonly string[];
  readonly href: (ctx: CommandPaletteContext) => string;
  readonly shortcut?: string;
  readonly requiresAuth?: boolean;
  readonly priority?: number;
}

const NAVIGATION_SPECS: readonly BilingualSpec[] = [
  // Reader & Discovery
  {
    id: "nav:home",
    group: "reader",
    zhTitle: "首页 · 展厅封面",
    zhSubtitle: "精选作品、最新发表与热门专题",
    enTitle: "Home · Exhibition",
    enSubtitle: "Selected works, latest publications, and topics",
    keywords: ["home", "index", "shouye", "首页", "精选", "封面", "展厅"],
    href: (ctx) => homePath(ctx.locale),
    priority: 24,
  },
  {
    id: "nav:articles",
    group: "reader",
    zhTitle: "全部作品归档",
    zhSubtitle: "按时间浏览所有已发表的文学作品",
    enTitle: "All Works Archive",
    enSubtitle: "Browse all published literary works chronologically",
    keywords: ["articles", "archive", "works", "归档", "全部", "文章", "作品"],
    href: (ctx) => (ctx.locale === "en" ? "/en/articles" : "/articles"),
    priority: 22,
  },
  {
    id: "nav:discover",
    group: "reader",
    zhTitle: "发现与推荐",
    zhSubtitle: "按体裁、专题与编辑推荐探索作品",
    enTitle: "Discover",
    enSubtitle: "Explore works by genre, topic, and editorial picks",
    keywords: ["discover", "explore", "faxian", "发现", "探索", "推荐"],
    href: (ctx) => (ctx.locale === "en" ? "/en/discover" : "/discover"),
    priority: 21,
  },
  {
    id: "nav:search",
    group: "reader",
    zhTitle: "全站搜索",
    zhSubtitle: "按标题、正文、作者或标签检索作品",
    enTitle: "Search Works",
    enSubtitle: "Search by title, body text, author, or tag",
    keywords: ["search", "find", "sousuo", "搜索", "查找", "检索"],
    href: (ctx) => (ctx.locale === "en" ? "/en/search" : "/search"),
    shortcut: "/",
    priority: 23,
  },
  {
    id: "nav:authors",
    group: "reader",
    zhTitle: "作者名录",
    zhSubtitle: "浏览驻站写作者与个人作品集",
    enTitle: "Authors Directory",
    enSubtitle: "Browse resident writers and bibliographies",
    keywords: ["authors", "writers", "zuozhe", "作者", "写作者", "名录"],
    href: (ctx) => (ctx.locale === "en" ? "/en/authors" : "/authors"),
    priority: 18,
  },
  {
    id: "nav:categories",
    group: "reader",
    zhTitle: "文学栏目与主题",
    zhSubtitle: "按栏目分类阅读散文、小说、诗歌与评论",
    enTitle: "Categories & Topics",
    enSubtitle: "Browse essays, fiction, poetry, and criticism by topic",
    keywords: ["categories", "topics", "fenlei", "栏目", "分类", "主题"],
    href: (ctx) => (ctx.locale === "en" ? "/en/categories" : "/categories"),
    priority: 17,
  },
  {
    id: "nav:tags",
    group: "reader",
    zhTitle: "标签索引",
    zhSubtitle: "按关键词标签串联跨作品脉络",
    enTitle: "Tag Index",
    enSubtitle: "Follow thematic threads across works by tag",
    keywords: ["tags", "hashtags", "biaoqian", "标签", "话题"],
    href: (ctx) => tagIndexPath(ctx.locale),
    priority: 16,
  },
  {
    id: "nav:reading-list",
    group: "reader",
    zhTitle: "我的书架与阅读清单",
    zhSubtitle: "管理稍后阅读、进度追踪与离线收藏",
    enTitle: "Reading Shelf & List",
    enSubtitle: "Manage saved works, progress, and offline shelf",
    keywords: [
      "reading",
      "shelf",
      "bookmarks",
      "shujia",
      "书架",
      "书单",
      "稍后阅读",
      "收藏",
    ],
    href: (ctx) => readingListPath(ctx.locale),
    priority: 20,
  },
  {
    id: "nav:transparency",
    group: "reader",
    zhTitle: "内容治理透明度报告",
    zhSubtitle: "查看公开审核规则与治理透明记录",
    enTitle: "Governance Transparency",
    enSubtitle: "Review public moderation rules and transparency logs",
    keywords: ["transparency", "governance", "touming", "透明", "治理", "规则"],
    href: (ctx) => (ctx.locale === "en" ? "/en/transparency" : "/transparency"),
    priority: 8,
  },

  // Writing Desk (Core)
  {
    id: "write:desk",
    group: "writing",
    zhTitle: "写作台 · 开始新稿",
    zhSubtitle: "进入沉浸式无干扰文学编辑器",
    enTitle: "Writing Desk · New Draft",
    enSubtitle: "Open the distraction-free literary editor",
    keywords: [
      "write",
      "editor",
      "draft",
      "xiezuo",
      "写作",
      "写作台",
      "新稿",
      "草稿",
      "编辑器",
    ],
    href: () => "/write",
    priority: 30,
  },
  {
    id: "write:library",
    group: "writing",
    zhTitle: "作品目录与版本库",
    zhSubtitle: "管理全部草稿、已发布作品、多语版本与回收站",
    enTitle: "Manuscript Catalogue",
    enSubtitle: "Manage drafts, published works, editions, and trash",
    keywords: [
      "library",
      "catalogue",
      "manuscripts",
      "mulu",
      "目录",
      "作品库",
      "版本",
    ],
    href: () => "/write/library",
    priority: 26,
  },
  {
    id: "write:insights",
    group: "writing",
    zhTitle: "创作者洞察与连载档案",
    zhSubtitle: "查看阅读统计、发布就绪度与连载规划",
    enTitle: "Creator Insights & Series",
    enSubtitle: "Publication analytics, readiness, and series dossiers",
    keywords: [
      "insights",
      "analytics",
      "series",
      "dongcha",
      "洞察",
      "数据",
      "统计",
      "连载",
    ],
    href: () => "/write/insights",
    priority: 20,
  },
  {
    id: "write:media",
    group: "writing",
    zhTitle: "媒体素材库",
    zhSubtitle: "管理已上传的插图、封面与引用状态",
    enTitle: "Media Library",
    enSubtitle: "Manage uploaded images, covers, and references",
    keywords: [
      "media",
      "images",
      "covers",
      "meiti",
      "媒体",
      "图片",
      "封面",
      "素材",
    ],
    href: () => "/write/media",
    priority: 15,
  },
  {
    id: "write:notion",
    group: "writing",
    zhTitle: "Notion 导入与导出",
    zhSubtitle: "从 Notion 同步长文或打包导出本地档案",
    enTitle: "Notion Import & Export",
    enSubtitle: "Sync manuscripts from Notion or export archives",
    keywords: ["notion", "import", "export", "daoru", "导入", "导出", "同步"],
    href: () => "/write/notion",
    priority: 14,
  },

  // Editorial & Publishing Studio
  {
    id: "studio:proofread",
    group: "studio",
    zhTitle: "校对与文风审查台",
    zhSubtitle: "运行标点规范、重复词检测与文稿差异对比",
    enTitle: "Editorial Proofread Desk",
    enSubtitle: "Style linting, punctuation checks, and manuscript diffs",
    keywords: [
      "proofread",
      "lint",
      "diff",
      "jiaodui",
      "校对",
      "文风",
      "润色",
      "差异",
    ],
    href: () => "/write/proofread",
    priority: 22,
  },
  {
    id: "studio:issues",
    group: "studio",
    zhTitle: "期刊编目与特辑策展",
    zhSubtitle: "编排合集期号、卷首语与数字专刊",
    enTitle: "Issue Curator",
    enSubtitle: "Curate anthology issues, forewords, and editions",
    keywords: [
      "issues",
      "curator",
      "anthology",
      "qikan",
      "期刊",
      "特辑",
      "策展",
      "合集",
    ],
    href: () => "/write/issues",
    priority: 18,
  },
  {
    id: "studio:submissions",
    group: "studio",
    zhTitle: "投稿与审稿工作台",
    zhSubtitle: "管理公开征稿、盲审流转与录用决定",
    enTitle: "Submissions Desk",
    enSubtitle: "Manage submissions, peer review, and editorial decisions",
    keywords: ["submissions", "review", "tougao", "投稿", "审稿", "征稿"],
    href: () => "/write/submissions",
    priority: 19,
  },
  {
    id: "studio:newsletter",
    group: "studio",
    zhTitle: "通讯发行工作室",
    zhSubtitle: "编排邮件通讯、管理订阅者与发送日历",
    enTitle: "Newsletter Studio",
    enSubtitle: "Compose dispatches, manage subscribers, and schedules",
    keywords: [
      "newsletter",
      "dispatch",
      "email",
      "tongxun",
      "通讯",
      "邮件",
      "订阅",
    ],
    href: () => "/write/newsletter",
    priority: 17,
  },
  {
    id: "studio:translate",
    group: "studio",
    zhTitle: "双语对译与文体沙龙",
    zhSubtitle: "对照翻译、双语术语表、文体计量与引文生成",
    enTitle: "Bilingual Translation Salon",
    enSubtitle: "Parallel translation, glossary, stylometry, and citations",
    keywords: [
      "translate",
      "bilingual",
      "glossary",
      "stylometry",
      "fanyi",
      "翻译",
      "双语",
      "术语",
      "计量",
    ],
    href: () => "/write/translate",
    priority: 16,
  },
  {
    id: "studio:collections",
    group: "studio",
    zhTitle: "本地文稿集合",
    zhSubtitle: "跨文稿组织卷册、引用与离线集合导出",
    enTitle: "Writing Collections",
    enSubtitle: "Organize local dossiers, references, and exports",
    keywords: ["collections", "dossier", "jihe", "集合", "卷册", "本地"],
    href: () => "/write/collections",
    priority: 12,
  },
  {
    id: "studio:cadence",
    group: "studio",
    zhTitle: "句长与节奏分析",
    zhSubtitle: "检视段落韵律、句式起伏与文本密度",
    enTitle: "Cadence Workbench",
    enSubtitle: "Inspect sentence rhythm, pacing, and density",
    keywords: ["cadence", "rhythm", "jiezou", "节奏", "韵律", "句长"],
    href: () => "/write/cadence",
    priority: 11,
  },
  {
    id: "studio:terms",
    group: "studio",
    zhTitle: "术语与用词分布",
    zhSubtitle: "追踪全稿专名一致性与高频词分布",
    enTitle: "Terms & Usage",
    enSubtitle: "Track terminology consistency and term frequency",
    keywords: ["terms", "terminology", "shuyu", "术语", "用词", "词频"],
    href: () => "/write/terms",
    priority: 10,
  },
  {
    id: "studio:overlap",
    group: "studio",
    zhTitle: "文稿重叠与自查",
    zhSubtitle: "比对多篇草稿间的复用段落与引文重叠",
    enTitle: "Overlap & Repetition Check",
    enSubtitle: "Detect reused passages across multiple drafts",
    keywords: ["overlap", "duplicate", "chongdie", "重叠", "查重", "复用"],
    href: () => "/write/overlap",
    priority: 9,
  },
  {
    id: "studio:parallel",
    group: "studio",
    zhTitle: "双稿并排对照",
    zhSubtitle: "并排检视两个版本的叙述结构与改写轨迹",
    enTitle: "Parallel Comparison",
    enSubtitle: "Compare two manuscript versions side by side",
    keywords: ["parallel", "compare", "duizhao", "并排", "对照", "比较"],
    href: () => "/write/parallel",
    priority: 9,
  },
  {
    id: "studio:merge",
    group: "studio",
    zhTitle: "文稿合并工坊",
    zhSubtitle: "规划多章合稿与冲突审查",
    enTitle: "Manuscript Merge",
    enSubtitle: "Plan multi-draft merges with impact review",
    keywords: ["merge", "combine", "hebing", "合并", "合稿"],
    href: () => "/write/merge",
    priority: 8,
  },
  {
    id: "studio:vault",
    group: "studio",
    zhTitle: "加密备份保险箱",
    zhSubtitle: "以口令加密打包本地文稿与恢复演练",
    enTitle: "Encrypted Vault",
    enSubtitle: "Password-encrypted local backup and restore",
    keywords: [
      "vault",
      "encrypt",
      "backup",
      "baoxianxiang",
      "保险箱",
      "加密",
      "备份",
    ],
    href: () => "/write/vault",
    priority: 10,
  },

  // Account & Social
  {
    id: "account:feed",
    group: "account",
    zhTitle: "关注动态流",
    zhSubtitle: "查看已关注作者的最新发表",
    enTitle: "Following Feed",
    enSubtitle: "Latest works from writers you follow",
    keywords: ["feed", "following", "guanzhu", "关注", "动态", "订阅流"],
    href: (ctx) => (ctx.locale === "en" ? "/en/feed" : "/feed"),
    requiresAuth: true,
    priority: 18,
  },
  {
    id: "account:messages",
    group: "account",
    zhTitle: "私信收件箱",
    zhSubtitle: "与作者及编辑进行一对一对话",
    enTitle: "Messages Inbox",
    enSubtitle: "Direct conversations with writers and editors",
    keywords: ["messages", "inbox", "dm", "sixin", "私信", "消息", "收件箱"],
    href: (ctx) => (ctx.locale === "en" ? "/en/messages" : "/messages"),
    requiresAuth: true,
    priority: 17,
  },
  {
    id: "account:notifications",
    group: "account",
    zhTitle: "通知中心",
    zhSubtitle: "评论回复、关注与系统通知记录",
    enTitle: "Notifications",
    enSubtitle: "Replies, follows, and editorial updates",
    keywords: ["notifications", "alerts", "tongzhi", "通知", "提醒"],
    href: (ctx) => notificationInboxPath(ctx.locale),
    requiresAuth: true,
    priority: 16,
  },
  {
    id: "account:interactions",
    group: "account",
    zhTitle: "我的互动与评论",
    zhSubtitle: "查看点赞、关注关系与已发表评论",
    enTitle: "My Interactions",
    enSubtitle: "Likes, follows, and your published comments",
    keywords: [
      "interactions",
      "comments",
      "likes",
      "hudong",
      "互动",
      "评论",
      "点赞",
    ],
    href: (ctx) => interactionsPath(ctx.locale),
    requiresAuth: true,
    priority: 15,
  },
  {
    id: "account:settings",
    group: "account",
    zhTitle: "账户与安全设置",
    zhSubtitle: "个人资料、邮箱验证、密码与登录设备管理",
    enTitle: "Account & Security",
    enSubtitle: "Profile, email verification, password, and sessions",
    keywords: [
      "account",
      "profile",
      "settings",
      "zhanghu",
      "账户",
      "设置",
      "个人资料",
      "安全",
    ],
    href: () => "/account",
    priority: 15,
  },
];

/**
 * Builds the full context-aware command list for the current route and locale.
 */
export function buildPaletteCommands(
  ctx: CommandPaletteContext,
): readonly PaletteCommand[] {
  const isEn = ctx.locale === "en";
  const isEditorRoute = ctx.pathname === "/write" || ctx.pathname === "/write/";
  const commands: PaletteCommand[] = [];

  // Context-specific editor commands when inside /write
  if (isEditorRoute) {
    commands.push(
      {
        id: "ctx:editor:craft-diagnostics",
        group: "context",
        title: isEn ? "Open Live Craft & Stylometry" : "打开实时文风与节奏诊断",
        subtitle: isEn
          ? "Inspect sentence rhythm, filler words, and paragraph density"
          : "实时查看句长节奏、高频虚词、段落密度与标点健康度",
        keywords: [
          "craft",
          "stylometry",
          "diagnostics",
          "wenfeng",
          "文风",
          "诊断",
          "节奏",
          "工坊",
        ],
        actionKind: "event",
        customEventName: EDITOR_STUDIO_ACTION_EVENT,
        customEventDetail: { action: "open-craft-diagnostics" },
        priority: 45,
        writingRouteOnly: true,
      },
      {
        id: "ctx:editor:typography-polisher",
        group: "context",
        title: isEn
          ? "Open Typography Polisher (Diff Preview)"
          : "打开中英文排版规范化（差异预览）",
        subtitle: isEn
          ? "Preview & selectively apply Pangu spacing, CJK quotes, dashes & ellipses"
          : "逐条预览并应用盘古间距、全角标点、弯引号、省略号与破折号规范",
        keywords: [
          "typography",
          "pangu",
          "punctuation",
          "paiban",
          "排版",
          "标点",
          "空格",
          "规范",
        ],
        actionKind: "event",
        customEventName: EDITOR_STUDIO_ACTION_EVENT,
        customEventDetail: { action: "open-typography-polisher" },
        priority: 44,
        writingRouteOnly: true,
      },
      {
        id: "ctx:editor:sprint-journal",
        group: "context",
        title: isEn
          ? "Open Writing Sprint & 12-Week Journal"
          : "打开写作冲刺计时与 12 周写作热力图",
        subtitle: isEn
          ? "Start a focused sprint timer and review your local writing streak"
          : "开启 15/25/45 分钟写作冲刺，查看本地写作连击与导出日志",
        keywords: [
          "sprint",
          "timer",
          "journal",
          "heatmap",
          "streak",
          "chongci",
          "冲刺",
          "计时",
          "热力图",
          "日志",
        ],
        actionKind: "event",
        customEventName: EDITOR_STUDIO_ACTION_EVENT,
        customEventDetail: { action: "open-sprint-journal" },
        priority: 43,
        writingRouteOnly: true,
      },
      {
        id: "ctx:editor:typewriter",
        group: "context",
        title: isEn ? "Toggle Typewriter Centering Mode" : "切换打字机居中模式",
        subtitle: isEn
          ? "Keep the active writing line comfortably centered while typing"
          : "打字时自动将当前行保持在视口黄金视野位置",
        keywords: [
          "typewriter",
          "focus",
          "center",
          "daziji",
          "打字机",
          "居中",
          "专注",
        ],
        actionKind: "event",
        customEventName: EDITOR_STUDIO_ACTION_EVENT,
        customEventDetail: { action: "toggle-typewriter" },
        priority: 42,
        writingRouteOnly: true,
      },
    );
  }

  for (const spec of NAVIGATION_SPECS) {
    if (spec.requiresAuth && ctx.signedIn === false) {
      continue;
    }
    commands.push({
      id: spec.id,
      group: spec.group,
      title: isEn ? spec.enTitle : spec.zhTitle,
      subtitle: isEn ? spec.enSubtitle : spec.zhSubtitle,
      keywords: spec.keywords,
      href: spec.href(ctx),
      actionKind: "navigate",
      shortcut: spec.shortcut,
      requiresAuth: spec.requiresAuth,
      priority: spec.priority,
    });
  }

  // Quick actions
  commands.push(
    {
      id: "action:switch-locale",
      group: "quickAction",
      title: isEn ? "Switch Language to 简体中文" : "切换界面语言为 English",
      subtitle: isEn
        ? "Open the Simplified Chinese version of this page"
        : "切换到当前页面的英文界面",
      keywords: [
        "language",
        "locale",
        "english",
        "chinese",
        "yuyan",
        "语言",
        "中英",
        "切换",
      ],
      href: ctx.alternateHref,
      actionKind: "navigate",
      priority: 15,
    },
    {
      id: "action:copy-url",
      group: "quickAction",
      title: isEn ? "Copy Current Page Link" : "复制当前页面链接",
      subtitle: isEn
        ? "Copy the canonical URL of this page to your clipboard"
        : "将当前页面的完整链接复制到剪贴板",
      keywords: [
        "copy",
        "link",
        "url",
        "share",
        "fuzhi",
        "复制",
        "链接",
        "分享",
      ],
      actionKind: "copy-url",
      priority: 12,
    },
    {
      id: "action:scroll-top",
      group: "quickAction",
      title: isEn ? "Scroll to Top" : "回到页面顶部",
      subtitle: isEn
        ? "Jump smoothly back to the top of the current page"
        : "快速返回当前页面最顶部",
      keywords: ["top", "scroll", "dingbu", "顶部", "回到顶部"],
      actionKind: "scroll-top",
      priority: 10,
    },
  );

  return commands;
}

/**
 * Filters, scores, and orders commands with optional recent-command promotion.
 */
export function rankPaletteCommands(
  commands: readonly PaletteCommand[],
  query: string,
  recentIds: readonly string[],
  maxResults = 40,
): readonly RankedPaletteCommand[] {
  const trimmed = query.trim();
  const recentRank = new Map<string, number>();
  recentIds.forEach((id, index) => {
    recentRank.set(id, index);
  });

  const ranked: RankedPaletteCommand[] = [];

  for (const command of commands) {
    const recentIdx = recentRank.get(command.id);
    const isRecent = recentIdx !== undefined;
    const recentBoost = isRecent ? Math.max(4, 18 - recentIdx * 3) : 0;
    const basePriority = command.priority ?? 0;

    const match = matchCommand(
      {
        title: command.title,
        subtitle: command.subtitle,
        keywords: command.keywords,
        shortcut: command.shortcut,
        boost: trimmed ? recentBoost : basePriority + recentBoost,
      },
      trimmed,
    );

    if (!match.matched) continue;

    ranked.push({
      command,
      displayGroup: !trimmed && isRecent ? "recent" : command.group,
      score: match.score,
      titleSegments: match.titleSegments,
      isRecent,
    });
  }

  const groupOrder: Record<CommandGroupId, number> = {
    context: 0,
    recent: 1,
    writing: 2,
    reader: 3,
    studio: 4,
    account: 5,
    quickAction: 6,
  };

  ranked.sort((a, b) => {
    if (!trimmed) {
      const ga = groupOrder[a.displayGroup];
      const gb = groupOrder[b.displayGroup];
      if (ga !== gb) return ga - gb;
      if (a.displayGroup === "recent" && b.displayGroup === "recent") {
        return (
          (recentRank.get(a.command.id) ?? 99) -
          (recentRank.get(b.command.id) ?? 99)
        );
      }
      if (b.score !== a.score) return b.score - a.score;
      return a.command.id.localeCompare(b.command.id);
    }
    if (b.score !== a.score) return b.score - a.score;
    return a.command.id.localeCompare(b.command.id);
  });

  return ranked.slice(0, maxResults);
}
