import type {
  ModerationAppealOutcome,
  ModerationCaseStatus,
  ModerationDecisionAction,
  ModerationReasonCategory,
  ModerationReasonCode,
  ModerationTargetType,
} from "@no-wave/web-http";

export type ModerationLocale = "zh-CN" | "en";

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
  nonEmergencyBanner: string;
  urgentSafetyBanner: string;
  reasonLegend: string;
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
  caseStatuses: Record<ModerationCaseStatus, string>;
  decisionActions: Record<ModerationDecisionAction, string>;
  reasonCategories: Record<ModerationReasonCategory, string>;
  appealOutcomes: Record<ModerationAppealOutcome, string>;
};

const ZH_COPY: ModerationCopyBundle = {
  reportTriggerLabel: "举报此内容",
  dialogTitle: "提交内容举报",
  dialogSubtitle: "举报不会自动触发隐藏或处罚，所有案件均由审核员依据记录逐一人工复核。",
  nonEmergencyBanner:
    "非紧急求助提示：站内举报用于事后人工复核，无法替代紧急救援。如你或他人正面临即时人身危险，请立即联系当地急救、报警或专业危机干预热线。",
  urgentSafetyBanner:
    "如果你或他人正在经历自伤、自杀念头或即时暴力威胁，请立刻联系当地紧急救援服务或 24 小时心理危机干预热线；站内审核无法提供即时救助。",
  reasonLegend: "选择最符合的举报原因",
  noteLabel: "补充说明（可选）",
  notePlaceholder: "可补充具体段落、时间或上下文。此说明仅供审核员阅读，不会向被举报方公开。",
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
  appealNotePlaceholder: "说明上下文、修正情况或你认为该决定有误的理由。申诉将由独立审核员复核。",
  appealSubmitLabel: "提交申诉",
  appealSubmittedNotice: "申诉已提交，将由与原决定无利益冲突的独立审核员复核。",
  appealWindowClosedNotice: "该决定的申诉窗口已关闭或当前不可申诉。",
  appealWindowRemaining: (days) => `申诉窗口剩余约 ${days} 天`,
  adminQueueTitle: "内容治理人工复核队列",
  adminQueueSubtitle: "按状态筛选待复核案件；每次查看案件与记录决定均写入不可篡改审计日志。",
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
      code: "spam",
      label: "垃圾信息或恶意刷屏",
      description: "重复广告、自动化灌水或与阅读交流无关的引流内容。",
    },
    {
      code: "harassment",
      label: "骚扰或人身攻击",
      description: "针对特定个人的持续滋扰、辱骂、威胁或孤立行为。",
    },
    {
      code: "hate",
      label: "仇恨言论",
      description: "基于受保护特征煽动仇恨、歧视或贬损特定群体。",
    },
    {
      code: "sexual_content",
      label: "不当性内容",
      description: "未经同意的露骨性内容或明显违反社区边界的色情信息。",
    },
    {
      code: "violence",
      label: "暴力或威胁",
      description: "煽动、美化真实暴力，或对他人发出具体伤害威胁。",
      urgentSafetyNotice: true,
    },
    {
      code: "self_harm",
      label: "自伤或自杀风险",
      description: "鼓励、教唆自伤自杀，或表达即时自我伤害意图。",
      urgentSafetyNotice: true,
    },
    {
      code: "misinformation",
      label: "严重失实或伪造信息",
      description: "恶意伪造事实、冒充他人身份或可能造成现实损害的虚假内容。",
    },
    {
      code: "copyright_or_privacy",
      label: "侵权或隐私侵犯",
      description: "未经授权搬运作品、抄袭或披露他人不公开隐私。",
    },
    {
      code: "personal_data",
      label: "敏感个人信息泄露",
      description: "公开他人真实住址、证件号、联系方式等可识别个人数据。",
    },
    {
      code: "other",
      label: "其他需要人工复核的问题",
      description: "上述分类未覆盖但确需审核员核查的情形。",
    },
  ],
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
    harmful_content: "有害内容",
    harassment: "骚扰或人身攻击",
    hate: "仇恨言论",
    sexual_content: "不当性内容",
    violence: "暴力或威胁",
    self_harm: "自伤风险",
    misinformation: "严重失实信息",
    privacy_or_copyright: "隐私或版权问题",
    spam: "垃圾信息",
  },
  appealOutcomes: {
    upheld: "维持原决定",
    reversed: "撤销原决定并恢复可见性",
  },
};

const EN_COPY: ModerationCopyBundle = {
  reportTriggerLabel: "Report content",
  dialogTitle: "Submit a moderation report",
  dialogSubtitle:
    "Reports never hide or remove content automatically. Every case is reviewed by a human reviewer.",
  nonEmergencyBanner:
    "Non-emergency notice: Moderation reports are reviewed asynchronously and are not an emergency service. If someone is in immediate danger, contact local emergency services right away.",
  urgentSafetyBanner:
    "If you or someone else is facing imminent violence or self-harm risk, please contact local emergency services or a 24/7 crisis helpline immediately.",
  reasonLegend: "Select the closest reason",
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
  decisionEmpty: "Enter the decision ID from your notice to inspect details and appeal eligibility.",
  appealFormTitle: "Request an independent appeal",
  appealNoteLabel: "Appeal explanation (optional)",
  appealNotePlaceholder:
    "Provide context or explain why the decision should be reconsidered. Appeals are resolved by an independent reviewer.",
  appealSubmitLabel: "Submit appeal",
  appealSubmittedNotice:
    "Your appeal has been submitted for review by an independent administrator.",
  appealWindowClosedNotice: "The appeal window for this decision is closed or not applicable.",
  appealWindowRemaining: (days) => `Approximately ${days} days left to appeal`,
  adminQueueTitle: "Moderation review queue",
  adminQueueSubtitle:
    "Filter cases by status. Every case inspection and decision is written to the audit log.",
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
      code: "spam",
      label: "Spam or repetitive promotion",
      description: "Unsolicited advertisements, automated flooding, or off-topic solicitation.",
    },
    {
      code: "harassment",
      label: "Harassment or personal abuse",
      description: "Targeted intimidation, sustained insults, or abusive conduct.",
    },
    {
      code: "hate",
      label: "Hate speech",
      description: "Content promoting hatred or discrimination against protected groups.",
    },
    {
      code: "sexual_content",
      label: "Inappropriate sexual content",
      description: "Non-consensual or explicit sexual material outside platform guidelines.",
    },
    {
      code: "violence",
      label: "Violence or credible threats",
      description: "Incitement to violence or direct threats of physical harm.",
      urgentSafetyNotice: true,
    },
    {
      code: "self_harm",
      label: "Self-harm or suicide risk",
      description: "Encouraging self-harm or expressing immediate risk of self-injury.",
      urgentSafetyNotice: true,
    },
    {
      code: "misinformation",
      label: "Harmful misinformation",
      description: "Fabricated claims or impersonation likely to cause real-world harm.",
    },
    {
      code: "copyright_or_privacy",
      label: "Copyright or privacy violation",
      description: "Unauthorized reposting, plagiarism, or non-public privacy intrusion.",
    },
    {
      code: "personal_data",
      label: "Exposed personal data",
      description: "Publishing private addresses, IDs, or sensitive contact details.",
    },
    {
      code: "other",
      label: "Other issue for human review",
      description: "Concerns not covered above that still warrant human review.",
    },
  ],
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
    harmful_content: "Harmful content",
    harassment: "Harassment",
    hate: "Hate speech",
    sexual_content: "Sexual content",
    violence: "Violence or threats",
    self_harm: "Self-harm risk",
    misinformation: "Misinformation",
    privacy_or_copyright: "Privacy or copyright",
    spam: "Spam",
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
