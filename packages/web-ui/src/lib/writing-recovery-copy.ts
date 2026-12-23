/**
 * Bilingual writer-facing copy for the local draft recovery banner and
 * navigation/uncertain-submit safeguards (issue #418).
 *
 * Kept in `packages/web-ui/src/lib/` so UI components stay free of inline
 * Chinese strings and respect `pnpm lint:inline-copy`.
 */

import type { Locale } from "./content.ts";

export type WritingRecoveryBannerCopy = Readonly<{
  regionLabel: string;
  detectedHeading: string;
  detectedSubcopy: string;
  savedAtLabel: string;
  wordCountLabel: string;
  deltaLabel: string;
  excerptHeading: string;
  emptyExcerpt: string;
  changedFieldsLabel: string;
  fieldTitle: string;
  fieldSummary: string;
  fieldBody: string;
  fieldTags: string;
  restoreButton: string;
  exportJsonButton: string;
  exportMarkdownButton: string;
  discardButton: string;
  boundaryNote: string;
  uncertainHeading: string;
  uncertainBody: string;
  acknowledgeUncertainButton: string;
  leavePromptDirty: string;
  leavePromptInFlight: string;
  leavePromptUncertain: string;
}>;

const ZH_COPY: WritingRecoveryBannerCopy = Object.freeze({
  regionLabel: "本机未保存草稿恢复预览",
  detectedHeading: "检测到此浏览器的本机未保存草稿",
  detectedSubcopy:
    "恢复前可先核对差异或导出备份；点击恢复仅填充编辑区，不会自动发布或向服务器重发请求。",
  savedAtLabel: "本机缓存时间",
  wordCountLabel: "恢复稿字数",
  deltaLabel: "与当前编辑区差值",
  excerptHeading: "正文片段预览",
  emptyExcerpt: "（正文为空）",
  changedFieldsLabel: "差异字段",
  fieldTitle: "标题",
  fieldSummary: "摘要",
  fieldBody: "正文",
  fieldTags: "标签",
  restoreButton: "恢复到编辑区",
  exportJsonButton: "导出 JSON 备份",
  exportMarkdownButton: "导出 Markdown",
  discardButton: "忽略并清除本机缓存",
  boundaryNote:
    "本机缓存仅保存在当前浏览器并按账号与语言隔离，退出登录时会自动清除，不替代服务器保存。",
  uncertainHeading: "上次提交结果尚未确认，已暂停自动重发",
  uncertainBody:
    "为防止重复创建文章，系统不会静默重放上次请求。请先在新标签页核对作品目录，或导出本机备份后再继续。",
  acknowledgeUncertainButton: "我已核对服务器状态，解除提交锁定",
  leavePromptDirty: "当前有未保存到服务器的修改，离开页面可能会丢失内容。",
  leavePromptInFlight: "文稿正在提交中，此时离开可能导致无法确认保存结果。",
  leavePromptUncertain: "上次保存结果尚未确认，建议先核对服务器或导出本机备份后再离开。",
});

const EN_COPY: WritingRecoveryBannerCopy = Object.freeze({
  regionLabel: "Local unsaved draft recovery preview",
  detectedHeading: "Local unsaved draft found on this browser",
  detectedSubcopy:
    "Preview changes or export a backup before restoring. Restoring fills the editor only and never auto-publishes or replays a server request.",
  savedAtLabel: "Cached locally",
  wordCountLabel: "Recovered words",
  deltaLabel: "Delta vs. current editor",
  excerptHeading: "Body excerpt",
  emptyExcerpt: "(Empty body)",
  changedFieldsLabel: "Changed fields",
  fieldTitle: "Title",
  fieldSummary: "Summary",
  fieldBody: "Body",
  fieldTags: "Tags",
  restoreButton: "Restore into editor",
  exportJsonButton: "Export JSON backup",
  exportMarkdownButton: "Export Markdown",
  discardButton: "Discard local cache",
  boundaryNote:
    "Local cache is scoped to this browser, account, and locale, cleared on sign-out, and is not a server autosave.",
  uncertainHeading: "Previous save outcome is unconfirmed — silent replay blocked",
  uncertainBody:
    "To prevent duplicate articles, the previous request will not be replayed automatically. Check your catalogue in another tab or export a local backup first.",
  acknowledgeUncertainButton: "I verified server state — unlock saving",
  leavePromptDirty: "You have unsaved edits that have not been confirmed by the server.",
  leavePromptInFlight: "A save request is currently in flight; leaving may obscure the result.",
  leavePromptUncertain:
    "Your previous save outcome is unconfirmed. Verify server state or export a backup before leaving.",
});

export function getWritingRecoveryBannerCopy(locale: Locale = "zh-CN"): WritingRecoveryBannerCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
