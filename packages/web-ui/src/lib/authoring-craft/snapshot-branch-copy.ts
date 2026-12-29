import type { CraftLocale } from "./storage.ts";

export interface SnapshotBranchCopy {
  readonly defaultMainBranchName: string;
  readonly defaultMainBranchDescription: string;
  readonly initialSnapshotLabel: string;
  readonly forkSnapshotLabel: (sourceBranch: string) => string;
  readonly autoSnapshotLabel: string;
  readonly duplicateSkippedNote: string;
  readonly snapshotCreatedNote: string;
  readonly branchForkedNote: (name: string) => string;
  readonly cherryPickAppliedNote: (count: number) => string;
  readonly diffSummaryHeading: string;
  readonly addedLabel: string;
  readonly removedLabel: string;
  readonly modifiedLabel: string;
  readonly unchangedLabel: string;
  readonly wordDeltaLabel: string;
  readonly fallbackNotice: string;
  readonly archiveInvalidError: string;
}

const ZH_COPY: SnapshotBranchCopy = {
  defaultMainBranchName: "主线定稿 (main)",
  defaultMainBranchDescription: "默认主干稿本分支，用于保存稳定的修订里程碑。",
  initialSnapshotLabel: "初始基线快照",
  forkSnapshotLabel: (source) => `自「${source}」分叉`,
  autoSnapshotLabel: "修订快照",
  duplicateSkippedNote: "文稿内容与该分支最新快照完全一致，已跳过重复保存。",
  snapshotCreatedNote: "已保存新快照。",
  branchForkedNote: (name) => `已创建实验分支「${name}」。`,
  cherryPickAppliedNote: (count) => `已将 ${count} 处选定段落改动合并至当前文稿。`,
  diffSummaryHeading: "版本差异摘要",
  addedLabel: "新增段落",
  removedLabel: "删除段落",
  modifiedLabel: "改写段落",
  unchangedLabel: "未变段落",
  wordDeltaLabel: "净字词变化",
  fallbackNotice: "文稿体量较大，已自动切换至线性哈希对齐模式以保证流畅对比。",
  archiveInvalidError: "导入的分支归档 JSON 结构无效或版本不兼容。",
};

const EN_COPY: SnapshotBranchCopy = {
  defaultMainBranchName: "Main Draft (main)",
  defaultMainBranchDescription: "Primary manuscript trunk for stable revision milestones.",
  initialSnapshotLabel: "Initial baseline snapshot",
  forkSnapshotLabel: (source) => `Forked from "${source}"`,
  autoSnapshotLabel: "Revision snapshot",
  duplicateSkippedNote: "Content matches the latest snapshot on this branch; skipped duplicate.",
  snapshotCreatedNote: "Saved new snapshot.",
  branchForkedNote: (name) => `Created experimental branch "${name}".`,
  cherryPickAppliedNote: (count) => `Merged ${count} selected paragraph change(s) into current draft.`,
  diffSummaryHeading: "Revision Diff Summary",
  addedLabel: "Added paragraphs",
  removedLabel: "Removed paragraphs",
  modifiedLabel: "Modified paragraphs",
  unchangedLabel: "Unchanged paragraphs",
  wordDeltaLabel: "Net word delta",
  fallbackNotice: "Large manuscript detected; switched to linear hash alignment for OOM-safe diffing.",
  archiveInvalidError: "Imported branch archive JSON is malformed or unsupported.",
};

export function getSnapshotBranchCopy(locale: CraftLocale): SnapshotBranchCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
