import type {
  GovernanceEscalationKind,
  GovernanceEscalationStatus,
  GovernanceLocale,
} from "./governance-types.ts";

export interface GovernanceCopy {
  readonly transparencyKicker: string;
  readonly transparencyTitle: string;
  readonly transparencySubtitle: string;
  readonly transparencyZeroPiiNotice: string;
  readonly transparencyUnavailable: string;
  readonly transparencyModerationDisabled: string;
  readonly policySectionTitle: string;
  readonly policyVersionBadge: (version: number) => string;
  readonly brightLinesTitle: string;
  readonly slaParametersTitle: string;
  readonly liveMetricsTitle: string;
  readonly snapshotsTitle: string;
  readonly snapshotsEmpty: string;
  readonly metricTotalReports: string;
  readonly metricTotalCases: string;
  readonly metricOpenCases: string;
  readonly metricHoldRate: string;
  readonly metricActiveHolds: string;
  readonly metricAppealReversalRate: string;
  readonly metricMedianDecisionHours: string;
  readonly metricReassessments: string;
  readonly breakdownByReason: string;
  readonly breakdownByTarget: string;
  readonly breakdownByCategory: string;
  readonly noDataLabel: string;
  readonly adminKicker: string;
  readonly adminTitle: string;
  readonly adminSubtitle: string;
  readonly adminLinkModerationQueue: string;
  readonly adminLinkTransparency: string;
  readonly adminForbiddenNotice: string;
  readonly adminUnauthenticatedNotice: string;
  readonly adminLoadError: string;
  readonly refreshLabel: string;
  readonly tabEscalations: string;
  readonly tabHolds: string;
  readonly tabAudit: string;
  readonly tabPolicy: string;
  readonly tabSnapshots: string;
  readonly sweepButton: string;
  readonly sweepingLabel: string;
  readonly sweepResultNotice: (created: number, open: number) => string;
  readonly slaBucketsTitle: string;
  readonly slaUnder7d: string;
  readonly sla7To14d: string;
  readonly sla14To180d: string;
  readonly slaOver180d: string;
  readonly escalationsEmpty: string;
  readonly acknowledgeAction: string;
  readonly resolveAction: string;
  readonly resolutionNotePlaceholder: string;
  readonly holdsEmpty: string;
  readonly holdOverdueBadge: string;
  readonly holdActiveBadge: string;
  readonly holdReleasedBadge: string;
  readonly reassessRenewLabel: string;
  readonly reassessReleaseLabel: string;
  readonly reassessRationalePlaceholder: string;
  readonly reassessNextDaysLabel: string;
  readonly reassessSubmitLabel: string;
  readonly reassessSuccessRenewed: string;
  readonly reassessSuccessReleased: string;
  readonly auditFilterActorPlaceholder: string;
  readonly auditFilterActionPlaceholder: string;
  readonly auditFilterCasePlaceholder: string;
  readonly auditFilterApply: string;
  readonly auditEmpty: string;
  readonly policyFormTitle: string;
  readonly policyPublishButton: string;
  readonly policyPublishedNotice: (version: number) => string;
  readonly snapshotFormTitle: string;
  readonly snapshotPeriodLabel: string;
  readonly snapshotStartLabel: string;
  readonly snapshotEndLabel: string;
  readonly snapshotPublishButton: string;
  readonly snapshotPublishedNotice: string;
  readonly escalationKinds: Readonly<Record<GovernanceEscalationKind, string>>;
  readonly escalationStatuses: Readonly<Record<GovernanceEscalationStatus, string>>;
  readonly selfServiceMyDecisionsTitle: string;
  readonly selfServiceMyReportsTitle: string;
  readonly selfServiceDecisionsEmpty: string;
  readonly selfServiceReportsEmpty: string;
  readonly selfServiceInspectDecision: string;
  readonly selfServiceHoldActiveLabel: string;
  readonly selfServiceAppealStatusPrefix: string;
  readonly hoursSuffix: string;
  readonly paramHoldInterval: string;
  readonly paramSlaWarning: string;
  readonly paramSlaCritical: string;
  readonly paramAppealWindow: string;
  readonly paramEvidenceRetention: string;
  readonly paramAuditRetention: string;
  readonly tablePeriodCol: string;
  readonly tableWindowCol: string;
  readonly cancelLabel: string;
}

const ZH_COPY: GovernanceCopy = {
  transparencyKicker: "ADR 0026 · 零隐私透明度报告",
  transparencyTitle: "平台治理与透明度报告",
  transparencySubtitle:
    "实时聚合数据与不可变季度快照。所有公开指标均严格剔除举报人、当事人身份与正文证据，只呈现制度执行率、处理时效与申诉纠偏率。",
  transparencyZeroPiiNotice:
    "零隐私边界：本页不披露任何个体案件编号、举报内容、证据原文或用户标识。如需查询您本人的处理决定或提交申诉，请前往「处理决定与申诉」。",
  transparencyUnavailable: "暂时无法读取实时治理数据，请稍后刷新重试。",
  transparencyModerationDisabled:
    "当前部署未开启内容治理流水线（MODERATION_ENABLED=false），以下展示生效中的平台准则基线。",
  policySectionTitle: "现行治理准则与红线（版本化留痕）",
  policyVersionBadge: (v) => `准则 v${v}`,
  brightLinesTitle: "五项清晰红线（文学创作与尖锐批评受保护）",
  slaParametersTitle: "时效与留存参数",
  liveMetricsTitle: "实时治理运行指标",
  snapshotsTitle: "历史透明度快照档案",
  snapshotsEmpty: "尚未发布定期冻结快照。",
  metricTotalReports: "累计举报",
  metricTotalCases: "治理案件",
  metricOpenCases: "待复核案件",
  metricHoldRate: "可见性限制占比",
  metricActiveHolds: "生效中可见性限制",
  metricAppealReversalRate: "申诉改判率",
  metricMedianDecisionHours: "中位初审耗时",
  metricReassessments: "定期复评次数",
  breakdownByReason: "按举报类型分布",
  breakdownByTarget: "按对象类型分布",
  breakdownByCategory: "按裁决类别分布",
  noDataLabel: "暂无统计数据",
  adminKicker: "ADR 0026 · 平台治理闭环控制台",
  adminTitle: "平台治理中枢",
  adminSubtitle:
    "覆盖可见性限制定期复评、SLA 超期与单管理员申诉僵局升级、全局零隐私审计检索、治理准则版本化以及透明度快照发布。",
  adminLinkModerationQueue: "返回案件复核队列",
  adminLinkTransparency: "查看公开透明度报告",
  adminForbiddenNotice: "当前账号不在平台管理员白名单（ADMIN_USER_IDS）中，无法访问治理中枢。",
  adminUnauthenticatedNotice: "请先登录后再访问平台治理中枢。",
  adminLoadError: "无法加载治理中枢数据，请检查治理服务状态后重试。",
  refreshLabel: "刷新数据",
  tabEscalations: "SLA 与僵局升级",
  tabHolds: "可见性限制复评",
  tabAudit: "全局零隐私审计",
  tabPolicy: "治理准则版本",
  tabSnapshots: "透明度快照",
  sweepButton: "执行 SLA / 僵局巡检",
  sweepingLabel: "巡检中…",
  sweepResultNotice: (created, open) =>
    `巡检完成：新增 ${created} 条升级记录，当前未关闭升级共 ${open} 条。`,
  slaBucketsTitle: "未结案件账龄分布",
  slaUnder7d: "7 天内",
  sla7To14d: "7–14 天",
  sla14To180d: "14–180 天（预警）",
  slaOver180d: "180 天以上（严重超期）",
  escalationsEmpty: "当前没有未处理的治理升级或僵局告警。",
  acknowledgeAction: "确认接手",
  resolveAction: "标记解决",
  resolutionNotePlaceholder: "填写处置说明（可选，不含举报原文）",
  holdsEmpty: "当前没有需要复评的可见性限制记录。",
  holdOverdueBadge: "已到期需复评",
  holdActiveBadge: "限制生效中",
  holdReleasedBadge: "已解除",
  reassessRenewLabel: "续期限制（定期复评）",
  reassessReleaseLabel: "解除限制（作品退回草稿）",
  reassessRationalePlaceholder: "填写客观复评理由（8–1000 字，记录至审计日志）",
  reassessNextDaysLabel: "下次复评间隔（7–180 天）",
  reassessSubmitLabel: "提交复评裁决",
  reassessSuccessRenewed: "已完成复评并续期，下次复评日期已更新。",
  reassessSuccessReleased: "已解除可见性限制；若关联作品已发布，已自动降级为草稿状态。",
  auditFilterActorPlaceholder: "按操作者 ID 筛选",
  auditFilterActionPlaceholder: "按动作名称筛选（如 governance.hold.reassess）",
  auditFilterCasePlaceholder: "按案件 ID 筛选",
  auditFilterApply: "检索审计日志",
  auditEmpty: "当前筛选条件下没有审计记录。",
  policyFormTitle: "发布新版治理准则（仅追加版本，历史不可覆盖）",
  policyPublishButton: "发布新版本",
  policyPublishedNotice: (v) => `已发布治理准则 v${v}，公开透明度报告已同步生效。`,
  snapshotFormTitle: "冻结并发布公开透明度快照",
  snapshotPeriodLabel: "周期标签（如 2026-Q4）",
  snapshotStartLabel: "开始时间（ISO 8601）",
  snapshotEndLabel: "结束时间（ISO 8601）",
  snapshotPublishButton: "发布冻结快照",
  snapshotPublishedNotice: "透明度快照已冻结并公开展示。",
  escalationKinds: {
    case_sla_warning: "案件超期预警（≥14 天）",
    case_180d_overdue: "案件严重超期（≥180 天）",
    appeal_no_independent_reviewer: "申诉缺乏独立复核人（僵局）",
    hold_reassessment_due: "可见性限制到期未复评",
  },
  escalationStatuses: {
    open: "待处理",
    acknowledged: "已确认",
    resolved: "已解决",
  },
  selfServiceMyDecisionsTitle: "与我相关的处理决定",
  selfServiceMyReportsTitle: "我提交的举报记录",
  selfServiceDecisionsEmpty: "暂无与您相关的处理决定。",
  selfServiceReportsEmpty: "您尚未提交过举报记录。",
  selfServiceInspectDecision: "查看详情与申诉",
  selfServiceHoldActiveLabel: "可见性限制中",
  selfServiceAppealStatusPrefix: "申诉状态：",
  hoursSuffix: " 小时",
  paramHoldInterval: "可见性限制复评周期",
  paramSlaWarning: "案件超期预警阈值",
  paramSlaCritical: "案件严重超期阈值",
  paramAppealWindow: "当事人申诉窗口",
  paramEvidenceRetention: "举报原文留存期",
  paramAuditRetention: "零隐私审计留存期",
  tablePeriodCol: "周期",
  tableWindowCol: "统计区间",
  cancelLabel: "取消",
};

const EN_COPY: GovernanceCopy = {
  transparencyKicker: "ADR 0026 · Zero-PII Transparency Report",
  transparencyTitle: "Platform Governance & Transparency Report",
  transparencySubtitle:
    "Live SQL aggregates and immutable periodic snapshots. All public metrics strictly exclude reporter identities, subject PII, and report body text.",
  transparencyZeroPiiNotice:
    "Zero-PII boundary: this report never discloses case IDs, report narratives, evidence excerpts, or user identifiers. To inspect your own decisions or file an appeal, visit Moderation Decisions.",
  transparencyUnavailable:
    "Live governance telemetry is temporarily unavailable. Please try again shortly.",
  transparencyModerationDisabled:
    "Content moderation is currently disabled in this deployment (MODERATION_ENABLED=false). The active policy baseline is shown below.",
  policySectionTitle: "Active Governance Rubric & Bright-Lines",
  policyVersionBadge: (v) => `Policy v${v}`,
  brightLinesTitle: "Five Bright-Lines (Fiction & Sharp Criticism Protected)",
  slaParametersTitle: "SLA & Retention Parameters",
  liveMetricsTitle: "Live Governance Metrics",
  snapshotsTitle: "Published Snapshot Archive",
  snapshotsEmpty: "No periodic snapshots have been published yet.",
  metricTotalReports: "Total Reports",
  metricTotalCases: "Cases Opened",
  metricOpenCases: "Open Cases",
  metricHoldRate: "Visibility Hold Rate",
  metricActiveHolds: "Active Holds",
  metricAppealReversalRate: "Appeal Reversal Rate",
  metricMedianDecisionHours: "Median Decision Time",
  metricReassessments: "Hold Reassessments",
  breakdownByReason: "Reports by Reason",
  breakdownByTarget: "Reports by Target Type",
  breakdownByCategory: "Decisions by Category",
  noDataLabel: "No recorded data yet",
  adminKicker: "ADR 0026 · Governance Closed-Loop Console",
  adminTitle: "Platform Governance Hub",
  adminSubtitle:
    "Manage periodic visibility hold reassessments, SLA & single-admin appeal deadlock escalations, global zero-PII audit logs, versioned policy rubrics, and transparency snapshots.",
  adminLinkModerationQueue: "Back to Moderation Queue",
  adminLinkTransparency: "View Public Transparency Report",
  adminForbiddenNotice:
    "Your account is not listed in ADMIN_USER_IDS and cannot access the governance console.",
  adminUnauthenticatedNotice: "Please sign in to access the governance console.",
  adminLoadError: "Unable to load governance console data. Please retry.",
  refreshLabel: "Refresh",
  tabEscalations: "SLA & Escalations",
  tabHolds: "Hold Reassessment",
  tabAudit: "Global Zero-PII Audit",
  tabPolicy: "Policy Rubric",
  tabSnapshots: "Transparency Snapshots",
  sweepButton: "Run SLA / Deadlock Sweep",
  sweepingLabel: "Sweeping…",
  sweepResultNotice: (created, open) =>
    `Sweep complete: ${created} new escalation(s) created, ${open} open total.`,
  slaBucketsTitle: "Open Case Aging Buckets",
  slaUnder7d: "< 7 days",
  sla7To14d: "7–14 days",
  sla14To180d: "14–180 days (Warning)",
  slaOver180d: "180+ days (Critical)",
  escalationsEmpty: "No open escalations or appeal deadlocks.",
  acknowledgeAction: "Acknowledge",
  resolveAction: "Resolve",
  resolutionNotePlaceholder: "Optional resolution note (never include report body PII)",
  holdsEmpty: "No visibility holds recorded.",
  holdOverdueBadge: "Reassessment Due",
  holdActiveBadge: "Active Hold",
  holdReleasedBadge: "Released",
  reassessRenewLabel: "Renew Hold (Periodic Reassessment)",
  reassessReleaseLabel: "Release Hold (Demote Published Article to Draft)",
  reassessRationalePlaceholder: "Objective reassessment rationale (8–1000 chars)",
  reassessNextDaysLabel: "Next Review Interval (7–180 days)",
  reassessSubmitLabel: "Record Reassessment",
  reassessSuccessRenewed: "Hold renewed and next review deadline updated.",
  reassessSuccessReleased:
    "Hold released. If linked to a published article, it has been demoted to draft.",
  auditFilterActorPlaceholder: "Filter by actor ID",
  auditFilterActionPlaceholder: "Filter by action (e.g. governance.hold.reassess)",
  auditFilterCasePlaceholder: "Filter by case ID",
  auditFilterApply: "Search Audit Log",
  auditEmpty: "No audit records match the current filters.",
  policyFormTitle: "Publish New Policy Version (Append-Only)",
  policyPublishButton: "Publish Policy Version",
  policyPublishedNotice: (v) =>
    `Published governance policy v${v}. Public transparency report updated.`,
  snapshotFormTitle: "Freeze & Publish Transparency Snapshot",
  snapshotPeriodLabel: "Period Label (e.g. 2026-Q4)",
  snapshotStartLabel: "Period Start (ISO 8601)",
  snapshotEndLabel: "Period End (ISO 8601)",
  snapshotPublishButton: "Publish Snapshot",
  snapshotPublishedNotice: "Transparency snapshot frozen and published.",
  escalationKinds: {
    case_sla_warning: "Case SLA Warning (≥14d)",
    case_180d_overdue: "Case Critical Overdue (≥180d)",
    appeal_no_independent_reviewer: "Appeal Deadlock (No Independent Reviewer)",
    hold_reassessment_due: "Visibility Hold Reassessment Due",
  },
  escalationStatuses: {
    open: "Open",
    acknowledged: "Acknowledged",
    resolved: "Resolved",
  },
  selfServiceMyDecisionsTitle: "Moderation Decisions Affecting You",
  selfServiceMyReportsTitle: "Reports You Submitted",
  selfServiceDecisionsEmpty: "No moderation decisions are associated with your account.",
  selfServiceReportsEmpty: "You have not submitted any moderation reports.",
  selfServiceInspectDecision: "Inspect & Appeal",
  selfServiceHoldActiveLabel: "Visibility Hold Active",
  selfServiceAppealStatusPrefix: "Appeal: ",
  hoursSuffix: "h",
  paramHoldInterval: "Hold reassessment interval",
  paramSlaWarning: "Case SLA warning",
  paramSlaCritical: "Case critical escalation",
  paramAppealWindow: "Appeal window",
  paramEvidenceRetention: "Evidence retention",
  paramAuditRetention: "Audit log retention",
  tablePeriodCol: "Period",
  tableWindowCol: "Window",
  cancelLabel: "Cancel",
};

export function getGovernanceCopy(locale: GovernanceLocale = "zh-CN"): GovernanceCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
