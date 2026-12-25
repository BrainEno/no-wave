/**
 * Bilingual UI copy for the Newsletter Digest, Analytics & Editorial Calendar Studio.
 * English copy must contain zero Han characters.
 */

export type NewsletterStudioLocale = 'zh' | 'en';

export interface NewsletterStudioCopy {
  kicker: string;
  heading: string;
  subtitle: string;
  tabComposer: string;
  tabAnalytics: string;
  tabCalendar: string;
  subjectLabel: string;
  preheaderLabel: string;
  introLabel: string;
  issueNumberLabel: string;
  segmentLabel: string;
  previewHtmlTab: string;
  previewTextTab: string;
  preflightHeading: string;
  preflightScoreLabel: string;
  preflightReady: string;
  preflightBlocked: string;
  htmlSizeLabel: string;
  downloadHtmlBtn: string;
  downloadTextBtn: string;
  downloadIcsBtn: string;
  saveDraftBtn: string;
  enqueueCampaignBtn: string;
  dispatchOutboxBtn: string;
  savingLabel: string;
  draftSavedMsg: string;
  campaignEnqueuedMsg: string;
  dispatchCompletedMsg: string;
  actionFailedPrefix: string;
  mailUnconfiguredBanner: string;
  mailReadyPrefix: string;
  errorForbiddenTitle: string;
  errorForbiddenBody: string;
  errorNotFoundTitle: string;
  errorNotFoundBody: string;
  errorUnavailableTitle: string;
  errorUnavailableBody: string;
  emptyDraftsMsg: string;
  emptySubscribersMsg: string;
  emptySuppressionsMsg: string;
  emptyDeliveriesMsg: string;
  emptyCalendarMsg: string;
  draftsHeading: string;
  subscribersHeading: string;
  suppressionsHeading: string;
  deliveriesHeading: string;
  optInOutboxHeading: string;
  statTotalSubscribers: string;
  statActiveSubscribers: string;
  statPendingOptIn: string;
  statSuppressed: string;
  statQueuedDeliveries: string;
  statRetryingDeliveries: string;
  statAcceptedDeliveries: string;
  statDeliveredCount: string;
  statFailedDeliveries: string;
  calendarAddTitleLabel: string;
  calendarAddDateLabel: string;
  calendarAddKindLabel: string;
  calendarAddBtn: string;
  calendarDeleteBtn: string;
  deliverabilityHeading: string;
  gradeHealthy: string;
  gradeWarning: string;
  gradeCircuitOpen: string;
  metricDeliveryRate: string;
  metricOpenRate: string;
  metricClickRate: string;
  metricHardBounce: string;
  metricComplaintRate: string;
  segmentsHeading: string;
  cohortsHeading: string;
  calendarHeading: string;
  conflictsHeading: string;
  noConflictsLabel: string;
  segmentLabels: {
    active_core: string;
    casual: string;
    new_reader: string;
    at_risk: string;
    dormant: string;
    suppressed: string;
  };
}

const ZH_COPY: NewsletterStudioCopy = {
  kicker: '无浪潮 · 邮件通讯与编辑日历工作台',
  heading: '通讯期刊编排与投递健康中心',
  subtitle: '连接真实后端持久化与发信队列：管理期刊草稿、订阅者、退订抑制列表、投递重试状态与编辑日历。',
  tabComposer: '通讯编排与派发',
  tabAnalytics: '订阅者、队列与抑制',
  tabCalendar: '编辑日历 (.ics)',
  subjectLabel: '邮件主题',
  preheaderLabel: '预览摘要 (Preheader)',
  introLabel: '正文 Markdown',
  issueNumberLabel: '期号',
  segmentLabel: '目标分层',
  previewHtmlTab: 'HTML 源码预览',
  previewTextTab: '纯文本 MIME 回退',
  preflightHeading: '投递前合规预检',
  preflightScoreLabel: '预检评分',
  preflightReady: '可安全投递',
  preflightBlocked: '存在阻断项，暂不可投递',
  htmlSizeLabel: 'HTML 体积',
  downloadHtmlBtn: '导出 HTML 邮件',
  downloadTextBtn: '导出纯文本 (.txt)',
  downloadIcsBtn: '导出编辑日历 (.ics)',
  saveDraftBtn: '保存草稿到后端',
  enqueueCampaignBtn: '创建并入队群发任务',
  dispatchOutboxBtn: '执行一次队列派发',
  savingLabel: '正在提交…',
  draftSavedMsg: '草稿已持久化保存到数据库。',
  campaignEnqueuedMsg: '群发任务已入队（自动跳过已退订/抑制地址）。',
  dispatchCompletedMsg: '已完成一轮队列派发检查。',
  actionFailedPrefix: '操作失败：',
  mailUnconfiguredBanner:
    '当前部署尚未配置真实邮件服务商凭据（MAIL_ENABLED / MAIL_PROVIDER）。系统采用失败关闭策略，不会伪造发送成功。',
  mailReadyPrefix: '当前邮件服务商就绪：',
  errorForbiddenTitle: '无权访问该专栏的通讯工作台',
  errorForbiddenBody: '您只能管理自己拥有权限的 Publication，服务端已拒绝跨专栏访问。',
  errorNotFoundTitle: '未找到指定的专栏配置',
  errorNotFoundBody: '请求的 Publication 不存在或尚未初始化。',
  errorUnavailableTitle: '通讯后端或数据库暂时不可用',
  errorUnavailableBody: '无法从服务端加载真实数据。为防止数据失真，工作台不会回退到本地模拟数据，请稍后重试。',
  emptyDraftsMsg: '当前专栏尚无已保存的通讯草稿，请在下方填写并保存第一期。',
  emptySubscribersMsg: '当前尚无订阅者记录。读者完成双确认订阅后将显示于此。',
  emptySuppressionsMsg: '当前抑制列表为空（无退订、硬退信或投诉地址）。',
  emptyDeliveriesMsg: '当前尚无群发投递记录。',
  emptyCalendarMsg: '当前编辑日历为空，可新增期刊排期或解禁节点。',
  draftsHeading: '已保存草稿列表',
  subscribersHeading: '真实订阅者列表',
  suppressionsHeading: '退订与抑制列表 (Suppression)',
  deliveriesHeading: '发送队列、失败与重试状态',
  optInOutboxHeading: '双确认邮件发送队列 (Opt-In Outbox)',
  statTotalSubscribers: '总订阅记录',
  statActiveSubscribers: '活跃已确认',
  statPendingOptIn: '待双确认',
  statSuppressed: '已抑制/退订',
  statQueuedDeliveries: '待发送',
  statRetryingDeliveries: '重试中',
  statAcceptedDeliveries: '服务商已受理',
  statDeliveredCount: 'Webhook 确认送达',
  statFailedDeliveries: '失败/死信',
  calendarAddTitleLabel: '节点标题',
  calendarAddDateLabel: '日期 (YYYY-MM-DD)',
  calendarAddKindLabel: '类型',
  calendarAddBtn: '保存到编辑日历',
  calendarDeleteBtn: '删除',
  deliverabilityHeading: '投递健康与熔断状态',
  gradeHealthy: '健康',
  gradeWarning: '预警',
  gradeCircuitOpen: '熔断暂停',
  metricDeliveryRate: '送达率',
  metricOpenRate: '打开率',
  metricClickRate: '点击率',
  metricHardBounce: '硬退信率',
  metricComplaintRate: '垃圾投诉率',
  segmentsHeading: '订阅者生命周期分层',
  cohortsHeading: '月度留存队列 (M+0 ~ M+5)',
  calendarHeading: '编辑排期与解禁节点',
  conflictsHeading: '排期冲突检查',
  noConflictsLabel: '当前排期无冲突，可正常执行。',
  segmentLabels: {
    active_core: '核心活跃读者',
    casual: '常规读者',
    new_reader: '新订阅读者',
    at_risk: '流失预警',
    dormant: '沉睡读者',
    suppressed: '已退订/抑制',
  },
};

const EN_COPY: NewsletterStudioCopy = {
  kicker: 'NO WAVE · NEWSLETTER & EDITORIAL CALENDAR STUDIO',
  heading: 'Newsletter Digest & Deliverability Desk',
  subtitle:
    'Backed by persistent database storage and durable mail outbox queues for drafts, subscribers, suppressions, retries, and editorial schedules.',
  tabComposer: 'Composer & Dispatch',
  tabAnalytics: 'Subscribers, Queue & Suppressions',
  tabCalendar: 'Editorial Calendar (.ics)',
  subjectLabel: 'Subject line',
  preheaderLabel: 'Preheader text',
  introLabel: 'Issue body (Markdown)',
  issueNumberLabel: 'Issue number',
  segmentLabel: 'Audience segment',
  previewHtmlTab: 'HTML source',
  previewTextTab: 'Plain-text MIME',
  preflightHeading: 'Deliverability Pre-Flight',
  preflightScoreLabel: 'Readiness score',
  preflightReady: 'Ready to dispatch',
  preflightBlocked: 'Blocked by errors',
  htmlSizeLabel: 'HTML payload',
  downloadHtmlBtn: 'Export HTML',
  downloadTextBtn: 'Export plain text',
  downloadIcsBtn: 'Export calendar (.ics)',
  saveDraftBtn: 'Save draft',
  enqueueCampaignBtn: 'Create & enqueue campaign',
  dispatchOutboxBtn: 'Run outbox dispatch',
  savingLabel: 'Submitting...',
  draftSavedMsg: 'Draft persisted to the database.',
  campaignEnqueuedMsg: 'Campaign enqueued (suppressed addresses skipped automatically).',
  dispatchCompletedMsg: 'Outbox dispatch pass completed.',
  actionFailedPrefix: 'Action failed: ',
  mailUnconfiguredBanner:
    'Production mail credentials (MAIL_ENABLED / MAIL_PROVIDER) are not configured. Dispatch fails closed and never fabricates delivery.',
  mailReadyPrefix: 'Mail provider ready: ',
  errorForbiddenTitle: 'Access denied for this publication',
  errorForbiddenBody: 'You can only manage publications owned by your account.',
  errorNotFoundTitle: 'Publication not found',
  errorNotFoundBody: 'The requested publication does not exist or has not been initialized.',
  errorUnavailableTitle: 'Newsletter backend is currently unavailable',
  errorUnavailableBody:
    'Unable to load live data from the server. Demo fallback data is disabled to preserve truthfulness.',
  emptyDraftsMsg: 'No saved drafts yet. Compose and save your first issue below.',
  emptySubscribersMsg: 'No subscribers yet. Readers appear here after requesting double opt-in.',
  emptySuppressionsMsg: 'No suppressed addresses recorded.',
  emptyDeliveriesMsg: 'No campaign deliveries recorded yet.',
  emptyCalendarMsg: 'No editorial calendar milestones scheduled yet.',
  draftsHeading: 'Saved drafts',
  subscribersHeading: 'Persisted subscribers',
  suppressionsHeading: 'Suppression list',
  deliveriesHeading: 'Delivery queue, retries & failures',
  optInOutboxHeading: 'Double opt-in email outbox',
  statTotalSubscribers: 'Total subscribers',
  statActiveSubscribers: 'Active confirmed',
  statPendingOptIn: 'Pending opt-in',
  statSuppressed: 'Suppressed',
  statQueuedDeliveries: 'Queued',
  statRetryingDeliveries: 'Retrying',
  statAcceptedDeliveries: 'Provider accepted',
  statDeliveredCount: 'Webhook delivered',
  statFailedDeliveries: 'Failed / dead-letter',
  calendarAddTitleLabel: 'Milestone title',
  calendarAddDateLabel: 'Date (YYYY-MM-DD)',
  calendarAddKindLabel: 'Kind',
  calendarAddBtn: 'Save milestone',
  calendarDeleteBtn: 'Delete',
  deliverabilityHeading: 'Deliverability & Circuit Breaker',
  gradeHealthy: 'Healthy',
  gradeWarning: 'Warning',
  gradeCircuitOpen: 'Circuit Open',
  metricDeliveryRate: 'Delivery rate',
  metricOpenRate: 'Open rate',
  metricClickRate: 'Click rate',
  metricHardBounce: 'Hard bounce',
  metricComplaintRate: 'Complaint rate',
  segmentsHeading: 'Subscriber Lifecycle Segments',
  cohortsHeading: 'Monthly Retention Cohorts (M+0 to M+5)',
  calendarHeading: 'Editorial Milestones & Embargoes',
  conflictsHeading: 'Schedule Conflict Audit',
  noConflictsLabel: 'No scheduling conflicts detected.',
  segmentLabels: {
    active_core: 'Active core',
    casual: 'Casual readers',
    new_reader: 'New readers',
    at_risk: 'At risk',
    dormant: 'Dormant',
    suppressed: 'Suppressed',
  },
};

export function getNewsletterStudioCopy(locale: NewsletterStudioLocale): NewsletterStudioCopy {
  return locale === 'en' ? EN_COPY : ZH_COPY;
}
