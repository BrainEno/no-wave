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
  subtitle: '统一完成通讯 HTML/纯文本双轨渲染、投递合规预检、订阅者留存分析与 RFC 5545 编辑排期导出。',
  tabComposer: '通讯编排与预检',
  tabAnalytics: '订阅者与投递健康',
  tabCalendar: '编辑日历 (.ics)',
  subjectLabel: '邮件主题',
  preheaderLabel: '预览摘要 (Preheader)',
  introLabel: '卷首编者按',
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
    'Compose email-safe HTML and plain-text digests, run RFC 8058 pre-flight audits, inspect cohort retention, and export RFC 5545 editorial calendars.',
  tabComposer: 'Digest Composer',
  tabAnalytics: 'Subscribers & Health',
  tabCalendar: 'Editorial Calendar (.ics)',
  subjectLabel: 'Subject line',
  preheaderLabel: 'Preheader text',
  introLabel: 'Editorial intro',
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
