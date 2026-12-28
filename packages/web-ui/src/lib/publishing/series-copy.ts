/**
 * Bilingual UI copy for the Serialized Works Progress Banner & Chapter Directory.
 */

import type { Locale } from "../content.ts";
import type { SeriesStatus } from "./series-engine.ts";

export interface SeriesCopy {
  readonly regionLabel: string;
  readonly kicker: string;
  readonly statusLabel: Record<SeriesStatus, string>;
  readonly positionLabel: (current: number, total: number) => string;
  readonly progressSummary: (completed: number, total: number, remainingMinutes: number) => string;
  readonly markRead: string;
  readonly markedRead: string;
  readonly toggleDirectoryOpen: string;
  readonly toggleDirectoryClose: string;
  readonly compileEpub: string;
  readonly epubReadyStatus: (filename: string) => string;
  readonly epubErrorStatus: string;
  readonly prevChapter: string;
  readonly nextChapter: string;
  readonly chapterNumberLabel: (n: number) => string;
  readonly chapterReadTag: string;
  readonly chapterCurrentTag: string;
}

const ZH_COPY: SeriesCopy = {
  regionLabel: "连载目录与阅读进度",
  kicker: "SERIALIZED WORK",
  statusLabel: {
    ongoing: "连载中",
    completed: "已完结",
    hiatus: "休刊中",
  },
  positionLabel: (current, total) => `第 ${current} / ${total} 章`,
  progressSummary: (completed, total, remainingMinutes) =>
    remainingMinutes > 0
      ? `已读 ${completed}/${total} 章 · 剩余约 ${remainingMinutes} 分钟`
      : `已全部读完 ${completed}/${total} 章`,
  markRead: "标记本章已读",
  markedRead: "本章已读 ✓",
  toggleDirectoryOpen: "展开全部章节",
  toggleDirectoryClose: "收起章节目录",
  compileEpub: "合辑导出 EPUB",
  epubReadyStatus: (filename) => `已打包整部连载 EPUB：${filename}`,
  epubErrorStatus: "打包连载 EPUB 失败，请重试。",
  prevChapter: "上一章",
  nextChapter: "下一章",
  chapterNumberLabel: (n) => `第 ${n} 章`,
  chapterReadTag: "已读",
  chapterCurrentTag: "正在阅读",
};

const EN_COPY: SeriesCopy = {
  regionLabel: "Serialized chapters and reading progress",
  kicker: "SERIALIZED WORK",
  statusLabel: {
    ongoing: "Ongoing",
    completed: "Completed",
    hiatus: "On Hiatus",
  },
  positionLabel: (current, total) => `Chapter ${current} of ${total}`,
  progressSummary: (completed, total, remainingMinutes) =>
    remainingMinutes > 0
      ? `${completed}/${total} read · ~${remainingMinutes} min remaining`
      : `Completed all ${completed}/${total} chapters`,
  markRead: "Mark chapter read",
  markedRead: "Chapter read ✓",
  toggleDirectoryOpen: "Show all chapters",
  toggleDirectoryClose: "Hide chapter list",
  compileEpub: "Compile Series EPUB",
  epubReadyStatus: (filename) => `Compiled full series EPUB: ${filename}`,
  epubErrorStatus: "Could not compile series EPUB. Please try again.",
  prevChapter: "Previous chapter",
  nextChapter: "Next chapter",
  chapterNumberLabel: (n) => `Ch. ${n}`,
  chapterReadTag: "Read",
  chapterCurrentTag: "Reading now",
};

export function seriesCopy(locale: Locale): SeriesCopy {
  return locale === "zh-CN" ? ZH_COPY : EN_COPY;
}
