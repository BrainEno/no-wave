/**
 * Bilingual UI copy for the Submissions Intake, Blind Review & Serialization Desk.
 * English strings must contain zero Han characters.
 */

export type SubmissionsLocale = 'zh' | 'en';

export interface SubmissionsDeskCopy {
  kicker: string;
  heading: string;
  subtitle: string;
  tabBlindReview: string;
  tabDecisionLetter: string;
  tabSerialization: string;
  redactionHeading: string;
  redactionTotalLabel: string;
  consensusHeading: string;
  weightedScoreLabel: string;
  splitDecisionBadge: string;
  recommendedActionLabel: string;
  letterTemplateLabel: string;
  templateAccept: string;
  templateRevise: string;
  templateTieredDecline: string;
  templateStandardDecline: string;
  personalNotesLabel: string;
  personalNotesPlaceholder: string;
  letterSubjectLabel: string;
  copyLetterBtn: string;
  copiedLetterBtn: string;
  serialHeading: string;
  serialReadinessLabel: string;
  serialFinalDateLabel: string;
  serialWarningsHeading: string;
  serialNoWarnings: string;
  actionLabels: {
    accept: string;
    shortlist: string;
    revise_and_resubmit: string;
    decline: string;
    needs_tiebreaker: string;
  };
}

const ZH_COPY: SubmissionsDeskCopy = {
  kicker: '无浪潮 · 投稿双盲审稿与连载排期台',
  heading: '投稿审阅与连载出版工作台',
  subtitle: '自动生成去身份化双盲审稿包、汇总多审稿人加权评分、起草分级审稿函并编排连载章节释放节奏。',
  tabBlindReview: '双盲审稿包与共识',
  tabDecisionLetter: '审稿决定函起草',
  tabSerialization: '连载排期规划',
  redactionHeading: '双盲去身份化预览',
  redactionTotalLabel: '已脱敏敏感项',
  consensusHeading: '多审稿人加权共识',
  weightedScoreLabel: '加权均分',
  splitDecisionBadge: '存在评分分歧（需主编复核）',
  recommendedActionLabel: '系统建议去向',
  letterTemplateLabel: '决定函模板',
  templateAccept: '正式录用',
  templateRevise: '修改后复审 (R&R)',
  templateTieredDecline: '终审惜别（附意见）',
  templateStandardDecline: '常规退稿',
  personalNotesLabel: '编辑个性化意见',
  personalNotesPlaceholder: '补充具体文本层面的修改或赞赏建议...',
  letterSubjectLabel: '邮件主题',
  copyLetterBtn: '复制决定函全文',
  copiedLetterBtn: '已复制到剪贴板',
  serialHeading: '连载章节发布计划',
  serialReadinessLabel: '完稿就绪率',
  serialFinalDateLabel: '预计完结日',
  serialWarningsHeading: '连载节奏提示',
  serialNoWarnings: '当前连载节奏与开放策略均健康。',
  actionLabels: {
    accept: '建议录用',
    shortlist: '进入终审短名单',
    revise_and_resubmit: '建议修改复审',
    decline: '建议婉拒',
    needs_tiebreaker: '需第三位审稿人裁决',
  },
};

const EN_COPY: SubmissionsDeskCopy = {
  kicker: 'NO WAVE · BLIND PEER REVIEW & SERIALIZATION DESK',
  heading: 'Submissions & Serialization Desk',
  subtitle:
    'Generate redacted double-blind reading packets, aggregate weighted reader rubrics, draft editorial decision letters, and plan serialized chapter releases.',
  tabBlindReview: 'Blind Packet & Consensus',
  tabDecisionLetter: 'Decision Letter',
  tabSerialization: 'Serialization Schedule',
  redactionHeading: 'Redacted Blind Reading Packet',
  redactionTotalLabel: 'PII spans redacted',
  consensusHeading: 'Weighted Inter-Rater Consensus',
  weightedScoreLabel: 'Weighted mean',
  splitDecisionBadge: 'Split decision (tiebreaker needed)',
  recommendedActionLabel: 'Recommended decision',
  letterTemplateLabel: 'Letter template',
  templateAccept: 'Accept for publication',
  templateRevise: 'Revise & Resubmit',
  templateTieredDecline: 'Tiered shortlist decline',
  templateStandardDecline: 'Standard decline',
  personalNotesLabel: 'Personalized craft notes',
  personalNotesPlaceholder: 'Add specific structural or line-level editorial feedback...',
  letterSubjectLabel: 'Subject',
  copyLetterBtn: 'Copy decision letter',
  copiedLetterBtn: 'Copied to clipboard',
  serialHeading: 'Serialized Chapter Release Plan',
  serialReadinessLabel: 'Draft readiness',
  serialFinalDateLabel: 'Projected finale',
  serialWarningsHeading: 'Pacing Diagnostics',
  serialNoWarnings: 'Chapter pacing and access tiers look balanced.',
  actionLabels: {
    accept: 'Accept',
    shortlist: 'Shortlist',
    revise_and_resubmit: 'Revise & Resubmit',
    decline: 'Decline',
    needs_tiebreaker: 'Needs tiebreaker',
  },
};

export function getSubmissionsDeskCopy(locale: SubmissionsLocale): SubmissionsDeskCopy {
  return locale === 'en' ? EN_COPY : ZH_COPY;
}
