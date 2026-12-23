/**
 * Client-side moderation capability state machine, copy catalog, and guards (#415 / ADR 0026).
 *
 * Strict invariant: moderation UI is OFF by default (`enabled: false`).
 * When disabled, report triggers and appeal controls render nothing and
 * never leak unapproved endpoints. All bilingual UI copy is centralized here
 * so React components remain free of inline copy strings.
 */

export type ModerationTargetKind = "article" | "comment" | "profile" | "message";

export type ModerationReasonCategory =
  | "harassment"
  | "spam"
  | "copyright"
  | "impersonation"
  | "self_harm"
  | "other";

export type ModerationLocale = "zh-CN" | "zh-TW" | "en";

export type ModerationCapabilitySnapshot = Readonly<{
  /** Server-advertised capability flag. Always defaults to `false`. */
  enabled: boolean;
  /** Whether the current viewer is authenticated. */
  viewerAuthenticated: boolean;
  /** Current viewer's stable userId, if signed in. */
  viewerUserId: string | null;
  /** Whether the viewer is in the server's active admin reviewer allowlist. */
  viewerIsAdmin: boolean;
  /** Appeal window duration in hours advertised by the API (default 168h / 7 days). */
  appealWindowHours: number;
}>;

export type ReportEligibility = Readonly<{
  canReport: boolean;
  reason:
    | "eligible"
    | "feature_disabled"
    | "unauthenticated"
    | "self_target"
    | "already_held";
}>;

export type AppealEligibility = Readonly<{
  canAppeal: boolean;
  reason:
    | "eligible"
    | "feature_disabled"
    | "not_subject"
    | "not_held"
    | "window_expired"
    | "already_appealed";
  expiresAtIso: string | null;
  remainingHours: number;
}>;

export type ModerationUiCopy = Readonly<{
  reportButtonLabel: string;
  dialogTitle: string;
  dialogSubtitle: string;
  reasonLabel: string;
  detailsLabel: string;
  detailsPlaceholder: string;
  submitLabel: string;
  submittingLabel: string;
  cancelLabel: string;
  submittedBanner: string;
  errorFallback: string;
  heldPlaceholder: Record<ModerationTargetKind, string>;
  reasons: Record<ModerationReasonCategory, string>;
}>;

export const DEFAULT_MODERATION_CAPABILITY: ModerationCapabilitySnapshot =
  Object.freeze({
    enabled: false,
    viewerAuthenticated: false,
    viewerUserId: null,
    viewerIsAdmin: false,
    appealWindowHours: 168,
  });

export const MODERATION_REASON_CATEGORIES: readonly ModerationReasonCategory[] =
  Object.freeze([
    "harassment",
    "spam",
    "copyright",
    "impersonation",
    "self_harm",
    "other",
  ]);

const COPY_TABLE: Record<ModerationLocale, ModerationUiCopy> = {
  "zh-CN": {
    reportButtonLabel: "举报",
    dialogTitle: "提交内容举报",
    dialogSubtitle: "举报内容仅对审核员可见，不会向被举报作者公开你的身份。",
    reasonLabel: "举报原因",
    detailsLabel: "补充说明（可选，最多 500 字）",
    detailsPlaceholder: "请简述需要审核员关注的具体位置或上下文……",
    submitLabel: "提交举报",
    submittingLabel: "正在提交……",
    cancelLabel: "取消",
    submittedBanner: "举报已提交，感谢你协助维护社区秩序。",
    errorFallback: "提交失败，请稍后重试。",
    heldPlaceholder: {
      article: "该作品目前因审核暂不可见。",
      comment: "该评论目前因审核暂不可见。",
      profile: "该作者简介目前因审核暂不可见。",
      message: "该消息目前因审核暂不可见。",
    },
    reasons: {
      harassment: "骚扰或人身攻击",
      spam: "垃圾广告或恶意刷屏",
      copyright: "抄袭或版权侵犯",
      impersonation: "冒充他人身份",
      self_harm: "自残或危险引导",
      other: "其他违规情形",
    },
  },
  "zh-TW": {
    reportButtonLabel: "檢舉",
    dialogTitle: "提交內容檢舉",
    dialogSubtitle: "檢舉內容僅對審核員可見，不會向被檢舉作者公開你的身分。",
    reasonLabel: "檢舉原因",
    detailsLabel: "補充說明（選填，最多 500 字）",
    detailsPlaceholder: "請簡述需要審核員關注的具體位置或脈絡……",
    submitLabel: "提交檢舉",
    submittingLabel: "正在提交……",
    cancelLabel: "取消",
    submittedBanner: "檢舉已提交，感謝你協助維護社群秩序。",
    errorFallback: "提交失敗，請稍後重試。",
    heldPlaceholder: {
      article: "此作品目前因審核暫不可見。",
      comment: "此評論目前因審核暫不可見。",
      profile: "此作者簡介目前因審核暫不可見。",
      message: "此訊息目前因審核暫不可見。",
    },
    reasons: {
      harassment: "騷擾或人身攻擊",
      spam: "垃圾廣告或惡意洗版",
      copyright: "抄襲或著作權侵害",
      impersonation: "冒充他人身分",
      self_harm: "自傷或危險引導",
      other: "其他違規情形",
    },
  },
  en: {
    reportButtonLabel: "Report",
    dialogTitle: "Report content",
    dialogSubtitle:
      "Reports are visible only to moderation reviewers. Your identity is never disclosed to the author.",
    reasonLabel: "Reason",
    detailsLabel: "Additional details (optional, max 500 characters)",
    detailsPlaceholder:
      "Briefly describe what reviewers should look at or any relevant context...",
    submitLabel: "Submit report",
    submittingLabel: "Submitting...",
    cancelLabel: "Cancel",
    submittedBanner:
      "Report submitted. Thank you for helping keep the community safe.",
    errorFallback: "Could not submit the report. Please try again later.",
    heldPlaceholder: {
      article: "This work is temporarily hidden while under moderation review.",
      comment: "This comment is temporarily hidden while under review.",
      profile: "This profile bio is temporarily hidden while under review.",
      message: "This message is temporarily hidden while under review.",
    },
    reasons: {
      harassment: "Harassment or abuse",
      spam: "Spam or unsolicited promotion",
      copyright: "Plagiarism or copyright infringement",
      impersonation: "Impersonation",
      self_harm: "Self-harm or dangerous content",
      other: "Other policy concern",
    },
  },
};

export function getModerationCopy(locale: ModerationLocale = "zh-CN"): ModerationUiCopy {
  return COPY_TABLE[locale] ?? COPY_TABLE["zh-CN"];
}

export function normalizeModerationCapability(
  raw: Partial<ModerationCapabilitySnapshot> | null | undefined,
): ModerationCapabilitySnapshot {
  if (!raw || raw.enabled !== true) {
    return DEFAULT_MODERATION_CAPABILITY;
  }
  const viewerUserId =
    typeof raw.viewerUserId === "string" && raw.viewerUserId.trim().length > 0
      ? raw.viewerUserId.trim()
      : null;
  const viewerAuthenticated = Boolean(raw.viewerAuthenticated && viewerUserId);
  const appealWindowHours =
    typeof raw.appealWindowHours === "number" &&
    Number.isFinite(raw.appealWindowHours) &&
    raw.appealWindowHours > 0
      ? Math.min(720, Math.max(24, Math.floor(raw.appealWindowHours)))
      : 168;

  return Object.freeze({
    enabled: true,
    viewerAuthenticated,
    viewerUserId,
    viewerIsAdmin: Boolean(viewerAuthenticated && raw.viewerIsAdmin),
    appealWindowHours,
  });
}

export function evaluateReportEligibility(params: {
  capability: ModerationCapabilitySnapshot;
  targetAuthorId: string;
  targetIsHeld?: boolean;
}): ReportEligibility {
  if (!params.capability.enabled) {
    return { canReport: false, reason: "feature_disabled" };
  }
  if (!params.capability.viewerAuthenticated || !params.capability.viewerUserId) {
    return { canReport: false, reason: "unauthenticated" };
  }
  if (params.capability.viewerUserId === params.targetAuthorId) {
    return { canReport: false, reason: "self_target" };
  }
  if (params.targetIsHeld) {
    return { canReport: false, reason: "already_held" };
  }
  return { canReport: true, reason: "eligible" };
}

export function evaluateAppealEligibility(params: {
  capability: ModerationCapabilitySnapshot;
  subjectUserId: string;
  decisionAction: "no_action" | "visibility_hold";
  decidedAtIso: string;
  alreadyAppealed: boolean;
  nowMs?: number;
}): AppealEligibility {
  if (!params.capability.enabled) {
    return {
      canAppeal: false,
      reason: "feature_disabled",
      expiresAtIso: null,
      remainingHours: 0,
    };
  }
  if (
    !params.capability.viewerAuthenticated ||
    params.capability.viewerUserId !== params.subjectUserId
  ) {
    return {
      canAppeal: false,
      reason: "not_subject",
      expiresAtIso: null,
      remainingHours: 0,
    };
  }
  if (params.decisionAction !== "visibility_hold") {
    return {
      canAppeal: false,
      reason: "not_held",
      expiresAtIso: null,
      remainingHours: 0,
    };
  }
  if (params.alreadyAppealed) {
    return {
      canAppeal: false,
      reason: "already_appealed",
      expiresAtIso: null,
      remainingHours: 0,
    };
  }

  const decidedMs = Date.parse(params.decidedAtIso);
  if (!Number.isFinite(decidedMs)) {
    return {
      canAppeal: false,
      reason: "window_expired",
      expiresAtIso: null,
      remainingHours: 0,
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const expiresMs = decidedMs + params.capability.appealWindowHours * 3_600_000;
  const expiresAtIso = new Date(expiresMs).toISOString();
  const remainingMs = expiresMs - nowMs;

  if (remainingMs <= 0) {
    return {
      canAppeal: false,
      reason: "window_expired",
      expiresAtIso,
      remainingHours: 0,
    };
  }

  return {
    canAppeal: true,
    reason: "eligible",
    expiresAtIso,
    remainingHours: Math.ceil(remainingMs / 3_600_000),
  };
}

export function sanitizeReportDetails(raw: string, maxChars = 500): string {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars).trimEnd();
}

export function buildReportIdempotencyKey(params: {
  targetKind: ModerationTargetKind;
  targetId: string;
  reasonCategory: ModerationReasonCategory;
  nonce: string;
}): string {
  const cleanTarget = params.targetId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  const cleanNonce = params.nonce.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  return `mod-report:${params.targetKind}:${cleanTarget}:${params.reasonCategory}:${cleanNonce}`;
}
