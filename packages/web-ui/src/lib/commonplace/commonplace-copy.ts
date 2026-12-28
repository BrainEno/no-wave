import type { Locale } from "../content.ts";

export interface CommonplaceCopy {
  readonly heading: string;
  readonly lead: string;
  readonly statsLine: (total: number, works: number, withNotes: number) => string;
  readonly emptyTitle: string;
  readonly emptyBody: string;
  readonly searchLabel: string;
  readonly searchPlaceholder: string;
  readonly sortLabel: string;
  readonly sortNewest: string;
  readonly sortOldest: string;
  readonly sortRelevance: string;
  readonly sortWork: string;
  readonly sortDue: string;
  readonly filterAllWorks: string;
  readonly filterAllDossiers: string;
  readonly filterAllTags: string;
  readonly filterNotesOnly: string;
  readonly filterFavoritesOnly: string;
  readonly filterActiveOnly: string;
  readonly filterArchivedOnly: string;
  readonly filterAllStatus: string;
  readonly resetFilters: string;
  readonly dailyHeading: string;
  readonly dailyEmpty: string;
  readonly dailySummary: (due: number, reviewed: number) => string;
  readonly actionKeep: string;
  readonly actionSoon: string;
  readonly actionArchive: string;
  readonly actionRestore: string;
  readonly actionFavorite: string;
  readonly actionUnfavorite: string;
  readonly dossiersHeading: string;
  readonly dossierPlaceholder: string;
  readonly dossierCreate: string;
  readonly dossierDelete: string;
  readonly dossierEmpty: string;
  readonly tagPlaceholder: string;
  readonly tagAdd: string;
  readonly tagRemove: (tag: string) => string;
  readonly exportHeading: string;
  readonly exportObsidian: string;
  readonly exportMarkdown: string;
  readonly exportBibtex: string;
  readonly exportCsl: string;
  readonly exportEpub: string;
  readonly exportBackup: string;
  readonly exportedStatus: (format: string, count: number) => string;
  readonly noMatches: string;
  readonly openWork: string;
  readonly notePrefix: string;
  readonly intervalDays: (days: number) => string;
  readonly dossierAssignLabel: string;
  readonly favoriteBadge: string;
}

const ZH_CN: CommonplaceCopy = {
  heading: "摘录札记本",
  lead: "汇聚你在所有作品中留下的划线与批注，支持主题札记归档、间隔重温与多格式导出。全部仅保存在当前浏览器。",
  statsLine: (total, works, withNotes) =>
    `共 ${total} 则摘录 · 跨越 ${works} 部作品 · 其中 ${withNotes} 则附有批注`,
  emptyTitle: "还没有跨作品摘录",
  emptyBody: "在任意作品阅读页选中文字并划线或写下批注后，这里会自动汇集为你的个人札记馆。",
  searchLabel: "搜索摘录与批注",
  searchPlaceholder: "搜索引文、批注、作品名、作者或标签…",
  sortLabel: "排序方式",
  sortNewest: "最近更新",
  sortOldest: "最早记录",
  sortRelevance: "相关度优先",
  sortWork: "按作品顺序",
  sortDue: "待重温优先",
  filterAllWorks: "全部作品",
  filterAllDossiers: "全部主题札记",
  filterAllTags: "全部标签",
  filterNotesOnly: "仅看有批注",
  filterFavoritesOnly: "仅看星标",
  filterActiveOnly: "参与重温",
  filterArchivedOnly: "已归档",
  filterAllStatus: "全部状态",
  resetFilters: "重置筛选",
  dailyHeading: "今日重温",
  dailyEmpty: "今天的待重温摘录已全部看完了。",
  dailySummary: (due, reviewed) => `待重温 ${due} 则 · 累计已重温 ${reviewed} 则`,
  actionKeep: "记住了（拉长间隔）",
  actionSoon: "明天再看",
  actionArchive: "归档不再推送",
  actionRestore: "恢复重温",
  actionFavorite: "加入星标",
  actionUnfavorite: "取消星标",
  dossiersHeading: "主题札记",
  dossierPlaceholder: "新建主题札记（如：空间与记忆）",
  dossierCreate: "创建札记",
  dossierDelete: "删除札记",
  dossierEmpty: "尚未创建主题札记，可按主题把不同作品的句子编成专题。",
  tagPlaceholder: "添加标签…",
  tagAdd: "加标签",
  tagRemove: (tag) => `移除标签 ${tag}`,
  exportHeading: "导出与备份",
  exportObsidian: "Obsidian Markdown",
  exportMarkdown: "纯文本 Markdown",
  exportBibtex: "BibTeX 引文",
  exportCsl: "CSL-JSON",
  exportEpub: "编译为 EPUB 摘录集",
  exportBackup: "下载 JSON 备份",
  exportedStatus: (format, count) => `已导出 ${count} 则摘录（${format}）。`,
  noMatches: "当前筛选条件下没有匹配的摘录。",
  openWork: "回到原文",
  notePrefix: "批注",
  intervalDays: (days) => `重温间隔 ${days} 天`,
  dossierAssignLabel: "归入主题札记",
  favoriteBadge: "星标",
};

const EN: CommonplaceCopy = {
  heading: "Commonplace Book",
  lead: "All passages and marginalia you underlined across works, organized into thematic dossiers with gentle spaced resurfacing and portable exports. Stored locally in this browser.",
  statsLine: (total, works, withNotes) =>
    `${total} passages · ${works} works · ${withNotes} with notes`,
  emptyTitle: "Your commonplace book is empty",
  emptyBody: "Highlight any passage or add a margin note while reading a work, and it will appear here automatically.",
  searchLabel: "Search passages and notes",
  searchPlaceholder: "Search quotes, notes, works, authors, or tags…",
  sortLabel: "Sort order",
  sortNewest: "Most recent",
  sortOldest: "Oldest first",
  sortRelevance: "Relevance",
  sortWork: "By work",
  sortDue: "Due for review",
  filterAllWorks: "All works",
  filterAllDossiers: "All dossiers",
  filterAllTags: "All tags",
  filterNotesOnly: "With notes only",
  filterFavoritesOnly: "Favorites only",
  filterActiveOnly: "Active review",
  filterArchivedOnly: "Archived",
  filterAllStatus: "All states",
  resetFilters: "Reset filters",
  dailyHeading: "Daily Resurfacing",
  dailyEmpty: "All due passages have been reviewed for today.",
  dailySummary: (due, reviewed) => `${due} due · ${reviewed} reviewed`,
  actionKeep: "Keep (longer interval)",
  actionSoon: "Resurface tomorrow",
  actionArchive: "Archive",
  actionRestore: "Restore",
  actionFavorite: "Favorite",
  actionUnfavorite: "Unfavorite",
  dossiersHeading: "Thematic Dossiers",
  dossierPlaceholder: "New dossier title (e.g., Memory & Space)",
  dossierCreate: "Create dossier",
  dossierDelete: "Delete dossier",
  dossierEmpty: "No dossiers yet. Group passages from different works into thematic notebooks.",
  tagPlaceholder: "Add tag…",
  tagAdd: "Add",
  tagRemove: (tag) => `Remove tag ${tag}`,
  exportHeading: "Export & Backup",
  exportObsidian: "Obsidian Markdown",
  exportMarkdown: "Literary Markdown",
  exportBibtex: "BibTeX",
  exportCsl: "CSL-JSON",
  exportEpub: "Compile EPUB Chapbook",
  exportBackup: "Download JSON Backup",
  exportedStatus: (format, count) => `Exported ${count} passages as ${format}.`,
  noMatches: "No passages match your current filters.",
  openWork: "Open work",
  notePrefix: "Note",
  intervalDays: (days) => `Interval: ${days}d`,
  dossierAssignLabel: "Assign to dossier",
  favoriteBadge: "Favorite",
};

export function commonplaceCopy(locale: Locale): CommonplaceCopy {
  return locale === "en" ? EN : ZH_CN;
}
