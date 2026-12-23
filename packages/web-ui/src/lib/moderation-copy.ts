import type {
  ModerationAppealOutcome,
  ModerationCaseStatus,
  ModerationDecisionAction,
  ModerationReasonCategory,
  ModerationReasonCode,
  ModerationTargetType,
} from "@no-wave/web-http";

export type ModerationLocale = "zh-CN" | "en";

export type PlagiarismClaimantRole = "author" | "authorized_agent" | "reader_tip";

/**
 * Primary report reasons surfaced in the literary-platform ReportDialog
 * (ADR 0026 P1, owner decision 2026-12-23).
 *
 * Inspired by writer-first platforms (e.g. Substack): plagiarism and copyright
 * infringement come first, followed by concrete malicious abuse and urgent
 * safety notices. Subjective speech-policing categories remain schema-compatible
 * in `reasonLabels` for historical records, but are intentionally excluded from
 * the primary literary reporting dialog.
 */
export const LITERARY_PRIMARY_REASON_CODES = [
  "copyright_or_privacy",
  "spam",
  "personal_data",
  "harassment",
  "violence",
  "self_harm",
  "other",
] as const satisfies readonly ModerationReasonCode[];

export type ReasonCopyEntry = {
  code: ModerationReasonCode;
  label: string;
  description: string;
  urgentSafetyNotice?: boolean;
};

export type ModerationCopyBundle = {
  reportTriggerLabel: string;
  dialogTitle: string;
  dialogSubtitle: string;
  literaryExpressionNotice: string;
  nonEmergencyBanner: string;
  urgentSafetyBanner: string;
  reasonLegend: string;
  plagiarismSectionTitle: string;
  plagiarismSectionHint: string;
  plagiarismClaimantRoleLabel: string;
  plagiarismClaimantRoles: Record<PlagiarismClaimantRole, string>;
  plagiarismOriginalTitleLabel: string;
  plagiarismOriginalTitlePlaceholder: string;
  plagiarismOriginalSourceLabel: string;
  plagiarismOriginalSourcePlaceholder: string;
  plagiarismNoteLabel: string;
  plagiarismNotePlaceholder: string;
  plagiarismEvidenceTitle: string;
  plagiarismSourceLinkLabel: string;
  noteLabel: string;
  notePlaceholder: string;
  noteCounterLabel: (remaining: number) => string;
  submitLabel: string;
  submittingLabel: string;
  cancelLabel: string;
  receiptTitle: string;
  receiptBody: string;
  receiptReportIdLabel: string;
  receiptCaseIdLabel: string;
  receiptDoneLabel: string;
  disabledNotice: string;
  unauthenticatedNotice: string;
  decisionSectionTitle: string;
  decisionEmpty: string;
  appealFormTitle: string;
  appealNoteLabel: string;
  appealNotePlaceholder: string;
  appealSubmitLabel: string;
  appealSubmittedNotice: string;
  appealWindowClosedNotice: string;
  appealWindowRemaining: (days: number) => string;
  adminQueueTitle: string;
  adminQueueSubtitle: string;
  adminFilterAll: string;
  adminEmptyQueue: string;
  adminConflictReminder: string;
  adminDecisionSubmitLabel: string;
  adminAppealResolveTitle: string;
  targetTypes: Record<ModerationTargetType, string>;
  reasons: readonly ReasonCopyEntry[];
  reasonLabels: Record<ModerationReasonCode, string>;
  caseStatuses: Record<ModerationCaseStatus, string>;
  decisionActions: Record<ModerationDecisionAction, string>;
  reasonCategories: Record<ModerationReasonCategory, string>;
  appealOutcomes: Record<ModerationAppealOutcome, string>;
};

const ZH_COPY: ModerationCopyBundle = {
  reportTriggerLabel: "举报剽窃或恶意行为",
  dialogTitle: "提交剽窃或恶意行为举报",
  dialogSubtitle:
    "举报不会自动隐藏或下架作品，所有案件均由人工审核员依据著作权与事实证据逐一复核。",
  literaryExpressionNotice:
    "文学表达保护原则：无浪潮是严肃文学平台。虚构叙事、暗黑题材、讽刺或尖锐的文学批评均受保护，不构成删文或隐藏理由；本入口仅处理剽窃抄袭、侵犯著作权及明确的恶意行为。",
  nonEmergencyBanner:
    "非紧急求助提示：站内举报用于事后人工复核，无法替代紧急救援。如你或他人正面临即时人身危险，请立即联系当地急救、报警或专业危机干预热线。",
  urgentSafetyBanner:
    "如果你或他人正在经历自伤、自杀念头或即时暴力威胁，请立刻联系当地紧急救援服务或 24 小时心理危机干预热线；站内审核无法提供即时救助。",
  reasonLegend: "选择举报类别",
  plagiarismSectionTitle: "著作权与原创出处核验信息",
  plagiarismSectionHint:
    "请尽量提供原作链接、发表刊物或雷同段落说明，以便审核员快速核对发表时间与著作权归属。",
  plagiarismClaimantRoleLabel: "举报人与原作关系",
  plagiarismClaimantRoles: {
    author: "本人为原作作者 / 著作权人",
    authorized_agent: "原作作者或出版方授权代表",
    reader_tip: "读者发现疑似剽窃或未经授权搬运",
  },
  plagiarismOriginalTitleLabel: "原作标题或原作者（可选）",
  plagiarismOriginalTitlePlaceholder: "例如：《长夜纪事》 / 作者名",
  plagiarismOriginalSourceLabel: "原作链接或发表出处（推荐填写）",
  plagiarismOriginalSourcePlaceholder:
    "例如：https://... 或《收获》2024 年第 3 期 / 个人出版物",
  plagiarismNoteLabel: "剽窃段落比对与侵权说明",
  plagiarismNotePlaceholder:
    "请指出疑似抄袭或未经授权搬运的具体段落、首发时间先后或其他可供核验的线索。此说明仅供审核员阅读，不会向被举报方公开。",
  plagiarismEvidenceTitle: "版权 / 剽窃线索摘要",
  plagiarismSourceLinkLabel: "核验原作链接",
  noteLabel: "补充说明（可选）",
  notePlaceholder:
    "可补充具体段落、时间或上下文。此说明仅供审核员阅读，不会向被举报方公开。",
  noteCounterLabel: (remaining) => `还可输入 ${remaining} 字`,
  submitLabel: "提交举报",
  submittingLabel: "正在提交……",
  cancelLabel: "取消",
  receiptTitle: "已收到你的举报",
  receiptBody:
    "我们已生成独立回执并纳入人工复核队列。出于隐私与安全原则，回执不会透露他人的身份或处分细节。",
  receiptReportIdLabel: "举报编号",
  receiptCaseIdLabel: "关联案件",
  receiptDoneLabel: "完成",
  disabledNotice: "当前站点尚未开启内容治理举报链路。",
  unauthenticatedNotice: "请先登录后再提交举报或查看处理通知。",
  decisionSectionTitle: "处理决定与申诉",
  decisionEmpty: "输入通知中的决定编号以查看详情与申诉期限。",
  appealFormTitle: "提交复核申诉",
  appealNoteLabel: "申诉说明（可选）",
  appealNotePlaceholder:
    "说明原创证明、授权依据、上下文或你认为该决定有误的理由。申诉将由独立审核员复核。",
  appealSubmitLabel: "提交申诉",
  appealSubmittedNotice: "申诉已提交，将由与原决定无利益冲突的独立审核员复核。",
  appealWindowClosedNotice: "该决定的申诉窗口已关闭或当前不可申诉。",
  appealWindowRemaining: (days) => `申诉窗口剩余约 ${days} 天`,
  adminQueueTitle: "内容治理人工复核队列",
  adminQueueSubtitle:
    "优先核验剽窃侵权与明确恶意行为案件；每次查看案件与记录决定均写入不可篡改审计日志。",
  adminFilterAll: "全部状态",
  adminEmptyQueue: "当前筛选条件下没有案件。",
  adminConflictReminder:
    "独立复核原则：举报人、当事主体与原决定审核员均不得裁决同一案件的申诉。",
  adminDecisionSubmitLabel: "记录审核决定",
  adminAppealResolveTitle: "独立申诉裁决",
  targetTypes: {
    article: "文章",
    comment: "评论",
    profile: "个人资料",
    message: "私信",
  },
  reasons: [
    {
      code: "copyright_or_privacy",
      label: "原创作品剽窃 / 侵犯著作权",
      description:
        "盗用他人文章、未经授权全文或大段搬运、洗稿抄袭，或冒名发表他人原创作品。",
    },
    {
      code: "spam",
      label: "垃圾广告、诈骗或恶意刷屏",
      description:
        "重复商业广告、钓鱼诈骗、自动化灌水或与文学阅读无关的恶意引流。",
    },
    {
      code: "personal_data",
      label: "人肉搜索或未经同意泄露隐私",
      description:
        "未经许可公开他人真实住址、证件号码、私人联系方式等敏感个人资料。",
    },
    {
      code: "harassment",
      label: "针对个人的恶意骚扰或冒充",
      description:
        "冒充他人身份、持续尾随滋扰或针对特定个人的恶意恐吓（不含正常文学批评或观点争鸣）。",
    },
    {
      code: "violence",
      label: "真实世界的暴力威胁",
      description:
        "对现实中的个人发出具体人身伤害威胁（不含虚构文学作品中的情节描写）。",
      urgentSafetyNotice: true,
    },
    {
      code: "self_harm",
      label: "即时自伤或自杀危机",
      description: "鼓励、教唆自伤自杀，或表达即时自我伤害意图。",
      urgentSafetyNotice: true,
    },
    {
      code: "other",
      label: "其他恶意破坏或违法行为",
      description: "上述分类未涵盖的恶意破坏平台秩序或明确违法的行为。",
    },
  ],
  reasonLabels: {
    copyright_or_privacy: "原创作品剽窃 / 侵犯著作权",
    spam: "垃圾广告、诈骗或恶意刷屏",
    personal_data: "人肉搜索或未经同意泄露隐私",
    harassment: "针对个人的恶意骚扰或冒充",
    violence: "真实世界的暴力威胁",
    self_harm: "即时自伤或自杀危机",
    other: "其他恶意破坏或违法行为",
    hate: "仇恨言论（历史兼容分类）",
    sexual_content: "不当性内容（历史兼容分类）",
    misinformation: "严重失实或伪造信息（历史兼容分类）",
  },
  caseStatuses: {
    open: "待复核",
    decided: "已决定",
    appealed: "申诉中",
    closed: "已结案",
  },
  decisionActions: {
    no_action: "维持原状（不采取措施）",
    visibility_hold: "暂时隐藏可见性（可逆）",
  },
  reasonCategories: {
    no_action: "经核查无需采取限制",
    privacy_or_copyright: "剽窃 / 侵犯著作权或隐私",
    spam: "垃圾广告或恶意刷屏",
    harassment: "针对个人的恶意骚扰或冒充",
    violence: "真实暴力威胁",
    self_harm: "自伤危机风险",
    harmful_content: "其他恶意破坏或有害内容",
    hate: "仇恨言论",
    sexual_content: "不当性内容",
    misinformation: "严重失实或伪造信息",
  },
  appealOutcomes: {
    upheld: "维持原决定",
    reversed: "撤销原决定并恢复可见性",
  },
};

const EN_COPY: ModerationCopyBundle = {
  reportTriggerLabel: "Report plagiarism or abuse",
  dialogTitle: "Report plagiarism or malicious abuse",
  dialogSubtitle:
    "Reports never hide or remove writing automatically. Every case is reviewed by a human reviewer against evidence.",
  literaryExpressionNotice:
    "Literary expression notice: No Wave is a serious literature platform. Fiction, dark themes, satire, and sharp literary criticism are protected and not grounds for removal. Use this form for plagiarism, copyright theft, or concrete malicious abuse.",
  nonEmergencyBanner:
    "Non-emergency notice: Moderation reports are reviewed asynchronously and are not an emergency service. If someone is in immediate danger, contact local emergency services right away.",
  urgentSafetyBanner:
    "If you or someone else is facing imminent violence or self-harm risk, please contact local emergency services or a 24/7 crisis helpline immediately.",
  reasonLegend: "Select a report category",
  plagiarismSectionTitle: "Plagiarism & copyright verification details",
  plagiarismSectionHint:
    "Share the original work URL, publication reference, or copied passages so a reviewer can verify authorship and publication order.",
  plagiarismClaimantRoleLabel: "Your relationship to the original work",
  plagiarismClaimantRoles: {
    author: "I am the original author / rights holder",
    authorized_agent: "Authorized representative of the author or publisher",
    reader_tip: "Reader flagging suspected plagiarism or unauthorized repost",
  },
  plagiarismOriginalTitleLabel: "Original title or author (optional)",
  plagiarismOriginalTitlePlaceholder: "e.g. The Long Night / Author Name",
  plagiarismOriginalSourceLabel: "Original URL or publication source (recommended)",
  plagiarismOriginalSourcePlaceholder:
    "e.g. https://... or Literary Journal Issue 3 (2024)",
  plagiarismNoteLabel: "Copied passages & claim details",
  plagiarismNotePlaceholder:
    "Point out matching passages, original publication date, or other verifiable evidence. Notes are only visible to reviewers.",
  plagiarismEvidenceTitle: "Plagiarism / Copyright Claim Summary",
  plagiarismSourceLinkLabel: "Verify original source link",
  noteLabel: "Additional context (optional)",
  notePlaceholder:
    "Share specific passages or context for the reviewer. Notes are never shown to the reported account.",
  noteCounterLabel: (remaining) => `${remaining} characters left`,
  submitLabel: "Submit report",
  submittingLabel: "Submitting...",
  cancelLabel: "Cancel",
  receiptTitle: "Report received",
  receiptBody:
    "Your report has been logged for human review. To protect privacy, receipts do not disclose actions taken on other accounts.",
  receiptReportIdLabel: "Report ID",
  receiptCaseIdLabel: "Case ID",
  receiptDoneLabel: "Done",
  disabledNotice: "Moderation reporting is currently disabled on this deployment.",
  unauthenticatedNotice: "Sign in to submit a report or view your moderation notices.",
  decisionSectionTitle: "Moderation decision and appeal",
  decisionEmpty:
    "Enter the decision ID from your notice to inspect details and appeal eligibility.",
  appealFormTitle: "Request an independent appeal",
  appealNoteLabel: "Appeal explanation (optional)",
  appealNotePlaceholder:
    "Provide proof of authorship, authorization, or context explaining why the decision should be reconsidered. Appeals are resolved by an independent reviewer.",
  appealSubmitLabel: "Submit appeal",
  appealSubmittedNotice:
    "Your appeal has been submitted for review by an independent administrator.",
  appealWindowClosedNotice: "The appeal window for this decision is closed or not applicable.",
  appealWindowRemaining: (days) => `Approximately ${days} days left to appeal`,
  adminQueueTitle: "Moderation review queue",
  adminQueueSubtitle:
    "Prioritize plagiarism/copyright claims and concrete malicious abuse. Every inspection and decision is written to the audit log.",
  adminFilterAll: "All statuses",
  adminEmptyQueue: "No moderation cases match this filter.",
  adminConflictReminder:
    "Independence rule: reporters, subjects, and the original decision-maker cannot resolve an appeal on the same case.",
  adminDecisionSubmitLabel: "Record decision",
  adminAppealResolveTitle: "Independent appeal resolution",
  targetTypes: {
    article: "Article",
    comment: "Comment",
    profile: "Profile",
    message: "Direct message",
  },
  reasons: [
    {
      code: "copyright_or_privacy",
      label: "Plagiarism or copyright infringement",
      description:
        "Stolen articles, unauthorized reposting, uncredited copying, or publishing another writer's work as one's own.",
    },
    {
      code: "spam",
      label: "Spam, scams, or malicious flooding",
      description:
        "Unsolicited commercial promotion, phishing scams, automated flooding, or off-topic solicitation.",
    },
    {
      code: "personal_data",
      label: "Doxxing or non-consensual private info",
      description:
        "Publishing private home addresses, government IDs, or non-public personal contact details.",
    },
    {
      code: "harassment",
      label: "Targeted harassment or impersonation",
      description:
        "Impersonating another person, sustained stalking, or targeted intimidation (not literary criticism or debate).",
    },
    {
      code: "violence",
      label: "Credible threats of real-world violence",
      description:
        "Direct threats of real-world physical harm against a person (not fictional depictions in literature).",
      urgentSafetyNotice: true,
    },
    {
      code: "self_harm",
      label: "Imminent self-harm crisis",
      description: "Encouraging self-harm or expressing immediate risk of self-injury.",
      urgentSafetyNotice: true,
    },
    {
      code: "other",
      label: "Other malicious abuse or illegal conduct",
      description:
        "Concrete malicious disruption or clearly unlawful conduct not covered above.",
    },
  ],
  reasonLabels: {
    copyright_or_privacy: "Plagiarism or copyright infringement",
    spam: "Spam, scams, or malicious flooding",
    personal_data: "Doxxing or non-consensual private info",
    harassment: "Targeted harassment or impersonation",
    violence: "Credible threats of real-world violence",
    self_harm: "Imminent self-harm crisis",
    other: "Other malicious abuse or illegal conduct",
    hate: "Hate speech (legacy compatibility code)",
    sexual_content: "Inappropriate sexual content (legacy compatibility code)",
    misinformation: "Harmful misinformation (legacy compatibility code)",
  },
  caseStatuses: {
    open: "Open",
    decided: "Decided",
    appealed: "Appealed",
    closed: "Closed",
  },
  decisionActions: {
    no_action: "No action",
    visibility_hold: "Reversible visibility hold",
  },
  reasonCategories: {
    no_action: "No restriction warranted",
    privacy_or_copyright: "Plagiarism, copyright, or privacy",
    spam: "Spam or malicious flooding",
    harassment: "Targeted harassment or impersonation",
    violence: "Credible real-world violence threats",
    self_harm: "Self-harm crisis risk",
    harmful_content: "Other malicious abuse or harmful conduct",
    hate: "Hate speech",
    sexual_content: "Sexual content",
    misinformation: "Misinformation",
  },
  appealOutcomes: {
    upheld: "Uphold original decision",
    reversed: "Reverse decision and lift hold",
  },
};

export function getModerationCopy(locale: ModerationLocale = "zh-CN"): ModerationCopyBundle {
  return locale === "en" ? EN_COPY : ZH_COPY;
}

export function isUrgentSafetyReason(reason: ModerationReasonCode | null): boolean {
  return reason === "self_harm" || reason === "violence";
}
