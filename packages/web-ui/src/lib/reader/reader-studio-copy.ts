import type { Locale, WorkType } from "../content.ts";
import type { CitationStyle } from "./citation-formatter.ts";
import type {
  LineHeightPreset,
  MeasurePreset,
  PaperTone,
  TypefacePreset,
} from "./typography-preferences.ts";

export interface ReaderStudioCopy {
  readonly typography: {
    readonly toggleLabel: string;
    readonly panelTitle: string;
    readonly panelLead: string;
    readonly lineHeightLabel: string;
    readonly measureLabel: string;
    readonly typefaceLabel: string;
    readonly paperToneLabel: string;
    readonly focusLabel: string;
    readonly focusActive: string;
    readonly focusExit: string;
    readonly focusShortcutHint: string;
    readonly resetLabel: string;
    readonly resetDone: string;
    readonly remaining: (minutes: number) => string;
    readonly almostDone: string;
    readonly finished: string;
    readonly lineHeights: Readonly<Record<LineHeightPreset, string>>;
    readonly measures: Readonly<Record<MeasurePreset, string>>;
    readonly typefaces: Readonly<Record<TypefacePreset, string>>;
    readonly paperTones: Readonly<Record<PaperTone, string>>;
  };
  readonly citation: {
    readonly toggleLabel: string;
    readonly panelTitle: string;
    readonly panelLead: string;
    readonly styleGroupLabel: string;
    readonly styles: Readonly<Record<CitationStyle, string>>;
    readonly copyCitation: string;
    readonly copiedCitation: string;
    readonly downloadBib: string;
    readonly downloadedBib: string;
    readonly excerptHeading: string;
    readonly excerptHint: string;
    readonly excerptPlaceholder: string;
    readonly copyMarkdownExcerpt: string;
    readonly copyPlainExcerpt: string;
    readonly copiedExcerpt: string;
    readonly copyFailed: string;
    readonly previewLabel: string;
  };
  readonly insights: {
    readonly heading: string;
    readonly lead: string;
    readonly empty: string;
    readonly completionRate: string;
    readonly activeProgress: string;
    readonly trackedCount: (tracked: number, total: number) => string;
    readonly editionSplit: string;
    readonly chineseLabel: string;
    readonly englishLabel: string;
    readonly workTypeHeading: string;
    readonly workTypes: Readonly<Record<WorkType, string>>;
    readonly resumeHeading: string;
    readonly resumeAction: string;
    readonly startAction: string;
    readonly progressValue: (percent: number) => string;
    readonly topAuthorLabel: string;
    readonly exportHeading: string;
    readonly exportMarkdown: string;
    readonly exportBibtex: string;
    readonly copyBibliography: string;
    readonly copiedBibliography: string;
    readonly downloadedDossier: string;
    readonly copyFailed: string;
    readonly filteredScopeNote: (shown: number, total: number) => string;
  };
}

const ZH_COPY: ReaderStudioCopy = {
  typography: {
    toggleLabel: "版式与专注",
    panelTitle: "阅读版式工坊",
    panelLead: "调整行距、版心宽度、字体与纸色，偏好仅保存在当前浏览器。",
    lineHeightLabel: "行距",
    measureLabel: "版心宽度",
    typefaceLabel: "正文字体",
    paperToneLabel: "纸面色调",
    focusLabel: "专注阅读",
    focusActive: "专注中",
    focusExit: "退出专注（Esc）",
    focusShortcutHint: "按 Esc 可随时退出专注模式。",
    resetLabel: "恢复默认",
    resetDone: "已恢复默认阅读版式。",
    remaining: (minutes) => `预计剩余 ${minutes} 分钟`,
    almostDone: "即将读完",
    finished: "已读至文末",
    lineHeights: {
      compact: "紧凑",
      editorial: "书页",
      relaxed: "舒朗",
    },
    measures: {
      narrow: "窄栏",
      book: "标准",
      wide: "宽幅",
    },
    typefaces: {
      serif: "宋体衬线",
      sans: "无衬线",
    },
    paperTones: {
      default: "原纸",
      sepia: "暖笺",
    },
  },
  citation: {
    toggleLabel: "引用与摘录",
    panelTitle: "文献引用与摘录卡",
    panelLead: "按规范生成学术与文学引用格式，或导出 BibTeX 与带出处摘录。",
    styleGroupLabel: "选择引用格式",
    styles: {
      gbt7714: "GB/T 7714",
      mla: "MLA 9",
      apa: "APA 7",
      chicago: "Chicago 17",
      bibtex: "BibTeX",
    },
    copyCitation: "复制引用",
    copiedCitation: "引用已复制到剪贴板。",
    downloadBib: "下载 .bib",
    downloadedBib: "已导出 BibTeX 文献文件。",
    excerptHeading: "快速摘录卡",
    excerptHint: "粘贴或编辑想要留存的段落，自动附带作品题名、作者与出处链接。",
    excerptPlaceholder: "输入或粘贴摘录句子……",
    copyMarkdownExcerpt: "复制 Markdown 摘录",
    copyPlainExcerpt: "复制纯文本摘录",
    copiedExcerpt: "带出处的摘录卡已复制。",
    copyFailed: "未能访问剪贴板，请手动选中复制。",
    previewLabel: "引用预览",
  },
  insights: {
    heading: "书架概览与文献导出",
    lead: "所有统计完全在本地浏览器计算，不向服务器上传你的阅读习惯。",
    empty: "书架还没有作品。将喜欢的篇目加入书架后，这里会汇总阅读进度与文体分布。",
    completionRate: "读完率",
    activeProgress: "在读平均进度",
    trackedCount: (tracked, total) => `已记录进度 ${tracked} / ${total} 篇`,
    editionSplit: "语种分布",
    chineseLabel: "中文版",
    englishLabel: "英文版",
    workTypeHeading: "文体结构",
    workTypes: {
      novel: "小说",
      poetry: "诗歌",
      other: "随笔与其他",
    },
    resumeHeading: "建议继续阅读",
    resumeAction: "继续阅读",
    startAction: "开始阅读",
    progressValue: (percent) => `已读 ${percent}%`,
    topAuthorLabel: "收藏最多作者",
    exportHeading: "导出书架文献",
    exportMarkdown: "导出 Markdown 书单",
    exportBibtex: "导出 BibTeX（.bib）",
    copyBibliography: "复制书单引用",
    copiedBibliography: "已复制书架文献目录。",
    downloadedDossier: "书架文献档案已下载。",
    copyFailed: "未能访问剪贴板，请改用下载导出。",
    filteredScopeNote: (shown, total) => `当前导出包含筛选后的 ${shown} 篇（书架共 ${total} 篇）。`,
  },
};

const EN_COPY: ReaderStudioCopy = {
  typography: {
    toggleLabel: "Typography & Focus",
    panelTitle: "Reading Typography Studio",
    panelLead: "Tune line height, column measure, typeface, and paper tone locally in this browser.",
    lineHeightLabel: "Line height",
    measureLabel: "Column width",
    typefaceLabel: "Typeface",
    paperToneLabel: "Paper tone",
    focusLabel: "Focus reading",
    focusActive: "Focus on",
    focusExit: "Exit focus (Esc)",
    focusShortcutHint: "Press Esc at any time to leave focus mode.",
    resetLabel: "Reset defaults",
    resetDone: "Reading typography reset to editorial defaults.",
    remaining: (minutes) => `${minutes} min left`,
    almostDone: "Less than 1 min left",
    finished: "End of work",
    lineHeights: {
      compact: "Compact",
      editorial: "Editorial",
      relaxed: "Airy",
    },
    measures: {
      narrow: "Narrow",
      book: "Book",
      wide: "Wide",
    },
    typefaces: {
      serif: "Serif",
      sans: "Sans",
    },
    paperTones: {
      default: "Paper",
      sepia: "Warm sepia",
    },
  },
  citation: {
    toggleLabel: "Cite & Excerpt",
    panelTitle: "Literary Citation & Excerpt Card",
    panelLead: "Generate standards-ready citations, download BibTeX, or copy an attributed excerpt.",
    styleGroupLabel: "Citation style",
    styles: {
      gbt7714: "GB/T 7714",
      mla: "MLA 9",
      apa: "APA 7",
      chicago: "Chicago 17",
      bibtex: "BibTeX",
    },
    copyCitation: "Copy citation",
    copiedCitation: "Citation copied to clipboard.",
    downloadBib: "Download .bib",
    downloadedBib: "BibTeX file downloaded.",
    excerptHeading: "Attributed Excerpt Card",
    excerptHint: "Edit or paste a passage to copy it with author, title, and canonical source link.",
    excerptPlaceholder: "Enter or paste a passage to quote...",
    copyMarkdownExcerpt: "Copy Markdown quote",
    copyPlainExcerpt: "Copy plain text",
    copiedExcerpt: "Attributed excerpt copied.",
    copyFailed: "Clipboard unavailable; select and copy the preview manually.",
    previewLabel: "Citation preview",
  },
  insights: {
    heading: "Shelf Insights & Bibliography",
    lead: "Computed locally in your browser; your reading pace and list never leave this device.",
    empty: "Your shelf is empty. Save works to track completion, genre balance, and export a bibliography.",
    completionRate: "Completion rate",
    activeProgress: "Active avg. progress",
    trackedCount: (tracked, total) => `${tracked} of ${total} works tracked`,
    editionSplit: "Editions",
    chineseLabel: "Chinese",
    englishLabel: "English",
    workTypeHeading: "Work types",
    workTypes: {
      novel: "Fiction",
      poetry: "Poetry",
      other: "Essays & Other",
    },
    resumeHeading: "Suggested next read",
    resumeAction: "Resume reading",
    startAction: "Start reading",
    progressValue: (percent) => `${percent}% read`,
    topAuthorLabel: "Most collected author",
    exportHeading: "Export bibliography",
    exportMarkdown: "Download Markdown dossier",
    exportBibtex: "Download BibTeX (.bib)",
    copyBibliography: "Copy bibliography",
    copiedBibliography: "Shelf bibliography copied to clipboard.",
    downloadedDossier: "Reading shelf dossier downloaded.",
    copyFailed: "Clipboard unavailable; use download export instead.",
    filteredScopeNote: (shown, total) => `Export includes ${shown} filtered works (${total} total on shelf).`,
  },
};

export function readerStudioCopy(locale: Locale): ReaderStudioCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
