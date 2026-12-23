/**
 * Machine-verifiable Design Token & Component Catalog for the Dev Gallery (issue #361).
 *
 * Every token listed here must stay in 1:1 parity with `:root` in
 * `packages/web-ui/src/styles/globals.css` (enforced by `component-catalog.test.ts`).
 */

export type GalleryLocale = "zh-CN" | "en";

export type TokenCategory = "color" | "typography" | "spacing" | "radius" | "z-index";

export type DesignTokenEntry = {
  name: `--${string}`;
  category: TokenCategory;
  label: Record<GalleryLocale, string>;
  usage: Record<GalleryLocale, string>;
  expectedSample?: string;
};

export type ComponentCategory = "editorial" | "moderation" | "authoring" | "feedback";

export type ComponentStateName = "default" | "loading" | "empty" | "error" | "disabled";

export type ComponentCatalogEntry = {
  id: string;
  category: ComponentCategory;
  title: Record<GalleryLocale, string>;
  summary: Record<GalleryLocale, string>;
  states: readonly ComponentStateName[];
  a11yContract: Record<GalleryLocale, string>;
};

export type ViewportPreset = {
  id: "mobile" | "tablet" | "desktop" | "fluid";
  label: Record<GalleryLocale, string>;
  widthPx: number | null;
};

export const GALLERY_VIEWPORTS: readonly ViewportPreset[] = [
  { id: "mobile", label: { "zh-CN": "手机 375px", en: "Mobile 375px" }, widthPx: 375 },
  { id: "tablet", label: { "zh-CN": "平板 768px", en: "Tablet 768px" }, widthPx: 768 },
  { id: "desktop", label: { "zh-CN": "桌面 1440px", en: "Desktop 1440px" }, widthPx: 1440 },
  { id: "fluid", label: { "zh-CN": "自适应 100%", en: "Fluid 100%" }, widthPx: null },
];

export const COLOR_TOKENS: readonly DesignTokenEntry[] = [
  {
    name: "--paper",
    category: "color",
    label: { "zh-CN": "主纸面", en: "Primary Paper" },
    usage: { "zh-CN": "全站底色与卡片主面", en: "Primary page & surface background" },
  },
  {
    name: "--paper-2",
    category: "color",
    label: { "zh-CN": "次纸面", en: "Secondary Paper" },
    usage: { "zh-CN": "次级面板、分隔带与代码底", en: "Secondary panel & inset band" },
  },
  {
    name: "--ink",
    category: "color",
    label: { "zh-CN": "主墨色", en: "Primary Ink" },
    usage: { "zh-CN": "正文、标题与主按钮", en: "Primary body copy, headings & actions" },
  },
  {
    name: "--or",
    category: "color",
    label: { "zh-CN": "朱印橙红", en: "Vermilion Seal" },
    usage: { "zh-CN": "装饰印章、焦点外框与醒目标记", en: "Seals, focus outlines & display accents" },
  },
  {
    name: "--red",
    category: "color",
    label: { "zh-CN": "深红警示", en: "Deep Crimson" },
    usage: { "zh-CN": "高对比度警示与浅色纸小字强调", en: "High-contrast alerts & small accent text" },
  },
  {
    name: "--accent-text",
    category: "color",
    label: { "zh-CN": "小字强调色", en: "Small Accent Text" },
    usage: { "zh-CN": "浅色用深红、深色切回朱色", en: "Crimson on light paper, vermilion on dark" },
  },
  {
    name: "--t2",
    category: "color",
    label: { "zh-CN": "次级墨色", en: "Muted Ink" },
    usage: { "zh-CN": "元数据、说明文字与次级标签", en: "Metadata, helper text & secondary labels" },
  },
  {
    name: "--ti",
    category: "color",
    label: { "zh-CN": "浅淡辅助墨", en: "Subtle Ink" },
    usage: { "zh-CN": "暗底次级字与占位提示", en: "Muted ink on dark surfaces & placeholders" },
  },
  {
    name: "--ok",
    category: "color",
    label: { "zh-CN": "语义成功色", en: "Semantic Success" },
    usage: { "zh-CN": "通过状态、已保存与确认反馈", en: "Passed checks, saved & confirmed states" },
  },
  {
    name: "--field",
    category: "color",
    label: { "zh-CN": "表单输入面", en: "Field Surface" },
    usage: { "zh-CN": "输入框与文本域底色", en: "Input & textarea surface fill" },
  },
  {
    name: "--wash",
    category: "color",
    label: { "zh-CN": "朱色浅洗", en: "Vermilion Wash" },
    usage: { "zh-CN": "柔和提示横幅与选中底色", en: "Soft notice banner & selected wash" },
  },
  {
    name: "--line",
    category: "color",
    label: { "zh-CN": "细分隔线", en: "Hairline Rule" },
    usage: { "zh-CN": "列表分隔与轻量边框", en: "List dividers & subtle borders" },
  },
  {
    name: "--line-2",
    category: "color",
    label: { "zh-CN": "强分隔线", en: "Strong Rule" },
    usage: { "zh-CN": "输入框与交互控件描边", en: "Form controls & prominent borders" },
  },
];

export const TYPOGRAPHY_TOKENS: readonly DesignTokenEntry[] = [
  {
    name: "--f-sf",
    category: "typography",
    label: { "zh-CN": "西文衬线", en: "Display Serif" },
    usage: { "zh-CN": "西文大标题与展示数字", en: "Display headings & numerals" },
  },
  {
    name: "--f-zh",
    category: "typography",
    label: { "zh-CN": "中文衬线", en: "CJK Serif" },
    usage: { "zh-CN": "中文标题与印章", en: "Chinese headings & seal glyphs" },
  },
  {
    name: "--f-ss",
    category: "typography",
    label: { "zh-CN": "界面无衬线", en: "UI Sans" },
    usage: { "zh-CN": "导航、按钮与元数据", en: "Navigation, buttons & metadata" },
  },
  {
    name: "--f-body",
    category: "typography",
    label: { "zh-CN": "正文阅读字体", en: "Body Reading" },
    usage: { "zh-CN": "长文与表单正文", en: "Long-form copy & form body" },
  },
  {
    name: "--f-mono",
    category: "typography",
    label: { "zh-CN": "等宽字体", en: "Monospace" },
    usage: { "zh-CN": "代码、编号与诊断日志", en: "Code, IDs & diagnostic output" },
  },
];

export const SPACING_TOKENS: readonly DesignTokenEntry[] = [
  { name: "--space-1", category: "spacing", label: { "zh-CN": "4px", en: "4px" }, usage: { "zh-CN": "紧凑微距", en: "Micro gap" } },
  { name: "--space-2", category: "spacing", label: { "zh-CN": "8px", en: "8px" }, usage: { "zh-CN": "控件内间距", en: "Tight inset" } },
  { name: "--space-3", category: "spacing", label: { "zh-CN": "12px", en: "12px" }, usage: { "zh-CN": "行内元素节奏", en: "Inline rhythm" } },
  { name: "--space-4", category: "spacing", label: { "zh-CN": "16px", en: "16px" }, usage: { "zh-CN": "标准区块边距", en: "Standard padding" } },
  { name: "--space-6", category: "spacing", label: { "zh-CN": "24px", en: "24px" }, usage: { "zh-CN": "卡片内边距", en: "Card padding" } },
  { name: "--space-8", category: "spacing", label: { "zh-CN": "32px", en: "32px" }, usage: { "zh-CN": "分区留白", en: "Section gap" } },
  { name: "--space-12", category: "spacing", label: { "zh-CN": "48px", en: "48px" }, usage: { "zh-CN": "大段留白", en: "Major section rhythm" } },
];

export const RADIUS_TOKENS: readonly DesignTokenEntry[] = [
  { name: "--radius-xs", category: "radius", label: { "zh-CN": "2px", en: "2px" }, usage: { "zh-CN": "微小标签", en: "Micro chips" } },
  { name: "--radius-sm", category: "radius", label: { "zh-CN": "4px", en: "4px" }, usage: { "zh-CN": "表单控件", en: "Form controls" } },
  { name: "--radius-md", category: "radius", label: { "zh-CN": "6px", en: "6px" }, usage: { "zh-CN": "提示卡片", en: "Notice cards" } },
  { name: "--radius-lg", category: "radius", label: { "zh-CN": "8px", en: "8px" }, usage: { "zh-CN": "信息面板", en: "Info panels" } },
  { name: "--radius-panel", category: "radius", label: { "zh-CN": "18px", en: "18px" }, usage: { "zh-CN": "浮层弹窗", en: "Floating panels & dialogs" } },
  { name: "--radius-pill", category: "radius", label: { "zh-CN": "999px", en: "999px" }, usage: { "zh-CN": "胶囊导航与徽章", en: "Pill nav & badges" } },
];

export const ALL_DESIGN_TOKENS: readonly DesignTokenEntry[] = [
  ...COLOR_TOKENS,
  ...TYPOGRAPHY_TOKENS,
  ...SPACING_TOKENS,
  ...RADIUS_TOKENS,
];

export const COMPONENT_CATALOG_ENTRIES: readonly ComponentCatalogEntry[] = [
  {
    id: "editorial-kicker-seal",
    category: "editorial",
    title: { "zh-CN": "版心小标与朱印", en: "Editorial Kicker & Seal" },
    summary: {
      "zh-CN": "铅字与朱印视觉语言的核心装饰与层级标尺。",
      en: "Core typographic markers of the Lead-Type & Vermilion-Seal system.",
    },
    states: ["default"],
    a11yContract: {
      "zh-CN": "朱印仅作视觉装饰，需附 aria-hidden；小标保持对比度 >= 4.5:1。",
      en: "Decorative seals use aria-hidden; kickers keep >= 4.5:1 contrast.",
    },
  },
  {
    id: "moderation-report-dialog",
    category: "moderation",
    title: { "zh-CN": "安全举报弹窗", en: "Moderation Report Dialog" },
    summary: {
      "zh-CN": "支持 10 类违规原因、幂等提交与非紧急安全提示的举报弹窗。",
      en: "10-category abuse reporting dialog with idempotent submit and safety banners.",
    },
    states: ["default", "loading", "error", "disabled"],
    a11yContract: {
      "zh-CN": "role=dialog + aria-modal=true，支持 Esc 关闭与 44px 触控热区。",
      en: "role=dialog + aria-modal=true, Esc dismissal, and 44px touch targets.",
    },
  },
  {
    id: "moderation-decisions-panel",
    category: "moderation",
    title: { "zh-CN": "处置决定与 30 天申诉面板", en: "Moderation Decisions & 30-Day Appeal Panel" },
    summary: {
      "zh-CN": "向受影响作者展示处置理由、剩余申诉窗口并支持在线提交申诉。",
      en: "Displays decision rationale, 30-day appeal window math, and appeal submission.",
    },
    states: ["default", "loading", "empty", "error"],
    a11yContract: {
      "zh-CN": "错误横幅使用 role=alert，表单字段与错误提示通过 aria-describedby 关联。",
      en: "Error banners use role=alert; form inputs bind live feedback cleanly.",
    },
  },
  {
    id: "admin-moderation-queue",
    category: "moderation",
    title: { "zh-CN": "审核员案件队列工作台", en: "Admin Moderation Queue Workbench" },
    summary: {
      "zh-CN": "支持优先级筛选、案件详情抽屉、10 种处置动作与申诉裁决的审核台。",
      en: "Priority-filtered moderation queue with case drawer, actions, and appeal resolution.",
    },
    states: ["default", "loading", "empty", "error"],
    a11yContract: {
      "zh-CN": "筛选标签使用 aria-pressed，审核动作需二次理由校验防止误操作。",
      en: "Filter pills expose aria-pressed; decisions require non-empty rationale.",
    },
  },
  {
    id: "authoring-recovery-banner",
    category: "authoring",
    title: { "zh-CN": "写作台断网恢复横幅", en: "Writing Desk Recovery Banner" },
    summary: {
      "zh-CN": "展示本地草稿恢复状态、冲突对比入口与一键恢复操作。",
      en: "Surfaces local draft recovery state, conflict diff trigger, and restore action.",
    },
    states: ["default", "loading", "error"],
    a11yContract: {
      "zh-CN": "使用 role=status live region 播报自动保存状态，不抢占编辑器焦点。",
      en: "Uses role=status live region for autosave status without stealing editor focus.",
    },
  },
];

export const DEV_GALLERY_COPY: Record<
  GalleryLocale,
  {
    kicker: string;
    heading: string;
    subtitle: string;
    devOnlyBadge: string;
    viewportLabel: string;
    categoryAll: string;
    searchPlaceholder: string;
    tokensHeading: string;
    typographyHeading: string;
    spacingHeading: string;
    componentsHeading: string;
    openReportDemo: string;
    a11yPrefix: string;
    statesPrefix: string;
    noMatches: string;
    sampleChineseHeading: string;
    sampleEnglishHeading: string;
    sampleBody: string;
    sampleMono: string;
    sampleRecoveryTitle: string;
    sampleRecoveryBody: string;
    sampleRecoveryAction: string;
    localeZhLabel: string;
    sealGlyph: string;
  }
> = {
  "zh-CN": {
    kicker: "DEV GALLERY · 组件与设计系统实验室",
    heading: "无浪潮组件画廊",
    subtitle: "用于本地审查铅字与朱印设计令牌、响应式断点与交互组件状态（仅开发环境可见）。",
    devOnlyBadge: "仅开发环境",
    viewportLabel: "预览视口",
    categoryAll: "全部组件",
    searchPlaceholder: "筛选组件名称或功能…",
    tokensHeading: "色彩与表面令牌",
    typographyHeading: "字体阶梯样本",
    spacingHeading: "间距与圆角阶梯",
    componentsHeading: "交互组件矩阵",
    openReportDemo: "打开举报弹窗示例",
    a11yPrefix: "无障碍契约：",
    statesPrefix: "覆盖状态：",
    noMatches: "没有匹配的组件条目。",
    sampleChineseHeading: "铅字与朱印 · 文学出版界面",
    sampleEnglishHeading: "No Wave Editorial Typography",
    sampleBody: "正文采用 Noto Sans SC 与 Inter Tight 混排，兼顾长文阅读舒适度与高对比度。",
    sampleMono: "case_id: mod_2026_1222 · status: queued · attempts: 1/4",
    sampleRecoveryTitle: "检测到本地未同步草稿",
    sampleRecoveryBody: "上次自动保存于 2 分钟前，比服务器版本多 148 字。",
    sampleRecoveryAction: "恢复本地草稿",
    localeZhLabel: "中文",
    sealGlyph: "无浪",
  },
  en: {
    kicker: "DEV GALLERY · DESIGN SYSTEM & COMPONENT LAB",
    heading: "No Wave Component Gallery",
    subtitle: "Inspect Lead-Type & Vermilion-Seal tokens, responsive viewports, and interactive component states (dev-only).",
    devOnlyBadge: "DEV ONLY",
    viewportLabel: "Preview Viewport",
    categoryAll: "All Components",
    searchPlaceholder: "Filter components by name or capability…",
    tokensHeading: "Color & Surface Tokens",
    typographyHeading: "Typography Specimens",
    spacingHeading: "Spacing & Radius Scale",
    componentsHeading: "Interactive Component Matrix",
    openReportDemo: "Open Report Dialog Demo",
    a11yPrefix: "A11y Contract: ",
    statesPrefix: "States: ",
    noMatches: "No catalog entries match the current filter.",
    sampleChineseHeading: "铅字与朱印 · 文学出版界面",
    sampleEnglishHeading: "No Wave Editorial Typography",
    sampleBody: "Body copy pairs Noto Sans SC with Inter Tight for balanced long-form readability.",
    sampleMono: "case_id: mod_2026_1222 · status: queued · attempts: 1/4",
    sampleRecoveryTitle: "Unsynced Local Draft Detected",
    sampleRecoveryBody: "Last autosaved 2 minutes ago (+148 characters ahead of server).",
    sampleRecoveryAction: "Restore Local Draft",
    localeZhLabel: "中文",
    sealGlyph: "无浪",
  },
};

export function filterCatalogEntries(
  entries: readonly ComponentCatalogEntry[],
  category: ComponentCategory | "all",
  query: string,
): ComponentCatalogEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (category !== "all" && entry.category !== category) return false;
    if (!q) return true;
    return (
      entry.id.toLowerCase().includes(q) ||
      entry.title["zh-CN"].toLowerCase().includes(q) ||
      entry.title.en.toLowerCase().includes(q) ||
      entry.summary["zh-CN"].toLowerCase().includes(q) ||
      entry.summary.en.toLowerCase().includes(q)
    );
  });
}

/**
 * Extracts all CSS custom properties declared in a stylesheet (e.g. `globals.css`).
 */
export function extractCssCustomProperties(cssText: string): Set<string> {
  const found = new Set<string>();
  const re = /(--[a-zA-Z0-9_-]+)\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cssText)) !== null) {
    found.add(match[1]);
  }
  return found;
}
