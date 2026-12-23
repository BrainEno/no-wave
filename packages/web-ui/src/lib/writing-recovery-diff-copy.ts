/**
 * Centralized bilingual copy for the read-only writing recovery diff viewer (#418).
 */

import type { RecoveryConflictRelation } from "./writing-recovery-diff.ts";

export type RecoveryDiffViewLocale = "zh-CN" | "en";

export type RecoveryDiffViewCopy = Readonly<{
  heading: string;
  fieldSectionTitle: string;
  paragraphSectionTitle: string;
  localLabel: string;
  serverLabel: string;
  truncatedNotice: string;
  noDiffNotice: string;
  relations: Record<RecoveryConflictRelation, string>;
  fields: Record<"title" | "excerpt" | "locale" | "tags", string>;
  hunkKinds: Record<"unchanged" | "added" | "removed" | "modified", string>;
}>;

const DIFF_LABELS: Record<RecoveryDiffViewLocale, RecoveryDiffViewCopy> = {
  "zh-CN": {
    heading: "本机快照与服务器差异（只读）",
    fieldSectionTitle: "元信息字段差异",
    paragraphSectionTitle: "正文段落差异",
    localLabel: "本机快照",
    serverLabel: "服务器当前版本",
    truncatedNotice: "差异段落过多，仅展示前段摘要；请下载 JSON 备份完整核对。",
    noDiffNotice: "本机快照与服务器当前版本内容一致。",
    relations: {
      equivalent: "内容等价",
      local_ahead: "本机较新",
      server_ahead: "服务器版本回退，请核对",
      diverged: "两端已分叉（服务器有更新）",
      unlinked_local_draft: "未关联服务器作品的本地新稿",
    },
    fields: {
      title: "标题",
      excerpt: "摘要",
      locale: "语言",
      tags: "标签",
    },
    hunkKinds: {
      unchanged: "未变",
      added: "本机新增",
      removed: "本机删除",
      modified: "本机修改",
    },
  },
  en: {
    heading: "Local Snapshot vs. Server Diff (Read-only)",
    fieldSectionTitle: "Metadata Field Deltas",
    paragraphSectionTitle: "Body Paragraph Diff",
    localLabel: "Local Snapshot",
    serverLabel: "Current Server Version",
    truncatedNotice:
      "Diff output truncated to stay within preview budget; download JSON for full comparison.",
    noDiffNotice: "Local snapshot matches the current server version.",
    relations: {
      equivalent: "Equivalent",
      local_ahead: "Local ahead",
      server_ahead: "Server revision lower — verify rollback",
      diverged: "Diverged (server has newer revision)",
      unlinked_local_draft: "Unlinked local draft",
    },
    fields: {
      title: "Title",
      excerpt: "Excerpt",
      locale: "Locale",
      tags: "Tags",
    },
    hunkKinds: {
      unchanged: "Unchanged",
      added: "Added locally",
      removed: "Removed locally",
      modified: "Modified locally",
    },
  },
};

export function getRecoveryDiffCopy(
  locale: RecoveryDiffViewLocale = "zh-CN",
): RecoveryDiffViewCopy {
  return DIFF_LABELS[locale] ?? DIFF_LABELS["zh-CN"];
}
