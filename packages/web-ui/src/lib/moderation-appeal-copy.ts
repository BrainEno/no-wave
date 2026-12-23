/**
 * Centralized bilingual copy & idempotency helpers for moderation appeals (#415 / ADR 0026).
 *
 * Keeps all Chinese/English copy out of TSX components so `lint:inline-copy`
 * stays strictly below baseline.
 */

import type { ModerationLocale } from "./moderation-capability.ts";

export type AppealPanelCopy = Readonly<{
  heading: string;
  holdNotice: string;
  windowRemainingPrefix: string;
  windowRemainingSuffix: string;
  statementLabel: string;
  statementPlaceholder: string;
  submitLabel: string;
  submittingLabel: string;
  submittedBanner: string;
  errorFallback: string;
  validationMinChars: string;
}>;

const APPEAL_COPY: Record<ModerationLocale, AppealPanelCopy> = {
  "zh-CN": {
    heading: "提交可见性限制申诉",
    holdNotice:
      "该内容当前处于可见性限制状态（原文已保留，未被删除）。申诉将由另一位独立审核员复核；若撤销限制，作品将以草稿形式返还由你自行决定是否重新发布。",
    windowRemainingPrefix: "申诉窗口剩余约 ",
    windowRemainingSuffix: " 小时",
    statementLabel: "申诉说明（至少 10 字，最多 1000 字）",
    statementPlaceholder: "请说明你认为该处理有误的理由或补充上下文……",
    submitLabel: "提交申诉",
    submittingLabel: "正在提交申诉……",
    submittedBanner: "申诉已提交，将由独立审核员复核。",
    errorFallback: "申诉提交失败，请稍后重试。",
    validationMinChars: "请至少输入 10 个字以说明申诉理由。",
  },
  "zh-TW": {
    heading: "提交可見性限制申訴",
    holdNotice:
      "此內容目前處於可見性限制狀態（原文已保留，未被刪除）。申訴將由另一位獨立審核員覆核；若撤銷限制，作品將以草稿形式返還由你自行決定是否重新發布。",
    windowRemainingPrefix: "申訴窗口剩餘約 ",
    windowRemainingSuffix: " 小時",
    statementLabel: "申訴說明（至少 10 字，最多 1000 字）",
    statementPlaceholder: "請說明你認為此處置有誤的理由或補充脈絡……",
    submitLabel: "提交申訴",
    submittingLabel: "正在提交申訴……",
    submittedBanner: "申訴已提交，將由獨立審核員覆核。",
    errorFallback: "申訴提交失敗，請稍後重試。",
    validationMinChars: "請至少輸入 10 個字以說明申訴理由。",
  },
  en: {
    heading: "Appeal Visibility Hold",
    holdNotice:
      "This content is temporarily hidden (your copy has not been deleted). Appeals are reviewed by a different administrator; if reversed, a held work returns as a draft so you choose whether to republish.",
    windowRemainingPrefix: "Appeal window remaining: ~",
    windowRemainingSuffix: " hours",
    statementLabel: "Appeal statement (10 to 1000 characters)",
    statementPlaceholder:
      "Explain why you believe this decision should be reconsidered...",
    submitLabel: "Submit appeal",
    submittingLabel: "Submitting appeal...",
    submittedBanner:
      "Appeal submitted for independent review by a second reviewer.",
    errorFallback: "Could not submit your appeal. Please try again later.",
    validationMinChars: "Please enter at least 10 characters for your appeal.",
  },
};

export function getAppealPanelCopy(
  locale: ModerationLocale = "zh-CN",
): AppealPanelCopy {
  return APPEAL_COPY[locale] ?? APPEAL_COPY["zh-CN"];
}

export function sanitizeAppealStatement(raw: string, maxChars = 1000): string {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars).trimEnd();
}

export function buildAppealIdempotencyKey(caseId: string, nonce: string): string {
  const cleanCase = caseId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  const cleanNonce = nonce.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  return `mod-appeal:${cleanCase}:${cleanNonce}`;
}
