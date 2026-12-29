import type { Locale } from "../content.ts";

export interface WritingJournalCopy {
  readonly sprintHeading: string;
  readonly sprintSubtitle: string;
  readonly presetMinutes: (min: number) => string;
  readonly startLabel: string;
  readonly pauseLabel: string;
  readonly resumeLabel: string;
  readonly finishAndLogLabel: string;
  readonly resetLabel: string;
  readonly netWordsLabel: (words: number) => string;
  readonly paceLabel: (wpm: number) => string;
  readonly completedBanner: (words: number, minutes: number) => string;
  readonly loggedStatus: string;
  readonly storageError: string;
  readonly heatmapHeading: string;
  readonly heatmapCellTitle: (
    dateKey: string,
    words: number,
    minutes: number,
  ) => string;
  readonly stats: {
    readonly currentStreak: string;
    readonly longestStreak: string;
    readonly totalWords: string;
    readonly totalSessions: string;
    readonly activeLast30: string;
    readonly peakHour: string;
    readonly dayUnit: string;
    readonly hourFormat: (hour: number) => string;
    readonly noPeakYet: string;
  };
  readonly recentHeading: string;
  readonly recentEmpty: string;
  readonly untitledDraft: string;
  readonly deleteSessionLabel: string;
  readonly exportJsonLabel: string;
  readonly exportCsvLabel: string;
  readonly importJsonLabel: string;
  readonly importSuccess: (count: number) => string;
  readonly importError: string;
}

const ZH_COPY: WritingJournalCopy = {
  sprintHeading: "安静写作冲刺",
  sprintSubtitle:
    "无打扰计时，只记录净增字数与专注时长，全部保存于本地浏览器。",
  presetMinutes: (min) => `${min} 分钟`,
  startLabel: "开始冲刺",
  pauseLabel: "暂停",
  resumeLabel: "继续",
  finishAndLogLabel: "结束并记入日志",
  resetLabel: "重置",
  netWordsLabel: (words) => `本次净增 ${words} 字`,
  paceLabel: (wpm) => `约 ${wpm} 字/分`,
  completedBanner: (words, minutes) =>
    `冲刺完成：专注 ${minutes} 分钟，净增 ${words} 字，已记入写作日志。`,
  loggedStatus: "已记入本地写作日志。",
  storageError: "本地存储空间不足或不可用，未能写入写作日志。",
  heatmapHeading: "近 12 周写作热力图",
  heatmapCellTitle: (dateKey, words, minutes) =>
    `${dateKey}：净增 ${words} 字 · ${minutes} 分钟`,
  stats: {
    currentStreak: "当前连击",
    longestStreak: "最长连击",
    totalWords: "累计净增",
    totalSessions: "冲刺次数",
    activeLast30: "近 30 日动笔",
    peakHour: "高产时段",
    dayUnit: "天",
    hourFormat: (hour) => `${String(hour).padStart(2, "0")}:00`,
    noPeakYet: "待积累",
  },
  recentHeading: "近期写作记录",
  recentEmpty: "完成一次写作冲刺后，这里会自动沉淀你的创作节律。",
  untitledDraft: "未命名草稿",
  deleteSessionLabel: "删除记录",
  exportJsonLabel: "导出 JSON 备份",
  exportCsvLabel: "导出 CSV",
  importJsonLabel: "导入 JSON 备份",
  importSuccess: (count) => `已合并导入 ${count} 条写作记录。`,
  importError: "备份文件格式无效或为空，未能导入。",
};

const EN_COPY: WritingJournalCopy = {
  sprintHeading: "Quiet Writing Sprint",
  sprintSubtitle:
    "Distraction-free timer tracking net words and focus minutes locally in your browser.",
  presetMinutes: (min) => `${min} min`,
  startLabel: "Start Sprint",
  pauseLabel: "Pause",
  resumeLabel: "Resume",
  finishAndLogLabel: "Finish & Log",
  resetLabel: "Reset",
  netWordsLabel: (words) => `+${words} net words`,
  paceLabel: (wpm) => `${wpm} wpm`,
  completedBanner: (words, minutes) =>
    `Sprint complete: ${minutes} min focused, +${words} net words logged.`,
  loggedStatus: "Saved to local writing journal.",
  storageError:
    "Local storage is unavailable or full; session could not be persisted.",
  heatmapHeading: "12-Week Writing Heatmap",
  heatmapCellTitle: (dateKey, words, minutes) =>
    `${dateKey}: +${words} words · ${minutes} min`,
  stats: {
    currentStreak: "Current Streak",
    longestStreak: "Longest Streak",
    totalWords: "Total Net Words",
    totalSessions: "Sprints",
    activeLast30: "Active (30d)",
    peakHour: "Peak Hour",
    dayUnit: "d",
    hourFormat: (hour) => `${String(hour).padStart(2, "0")}:00`,
    noPeakYet: "—",
  },
  recentHeading: "Recent Sessions",
  recentEmpty:
    "Complete a writing sprint to build your private writing cadence.",
  untitledDraft: "Untitled Draft",
  deleteSessionLabel: "Remove session",
  exportJsonLabel: "Export JSON",
  exportCsvLabel: "Export CSV",
  importJsonLabel: "Import JSON",
  importSuccess: (count) => `Merged ${count} writing sessions from backup.`,
  importError: "Backup file is invalid or empty.",
};

export function getWritingJournalCopy(locale: Locale): WritingJournalCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
