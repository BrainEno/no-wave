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
  tabIntake: string;
  tabDecisionLetter: string;
  tabSerialization: string;
  queueScopeEditorial: string;
  queueScopeAssigned: string;
  queueScopeMine: string;
  emptyQueueHeading: string;
  emptyQueueBody: string;
  forbiddenHeading: string;
  forbiddenBody: string;
  notFoundHeading: string;
  notFoundBody: string;
  unavailableHeading: string;
  unavailableBody: string;
  statTotal: string;
  statUnderReview: string;
  statAccepted: string;
  statSlaAlerts: string;
  redactionHeading: string;
  redactionTotalLabel: string;
  consensusHeading: string;
  weightedScoreLabel: string;
  quorumLabel: string;
  splitDecisionBadge: string;
  recommendedActionLabel: string;
  assignHeading: string;
  readerUserIdLabel: string;
  readerRoleLabel: string;
  readerAffiliationLabel: string;
  assignBtn: string;
  ballotHeading: string;
  scoreVoice: string;
  scoreStructure: string;
  scoreOriginality: string;
  scoreCraft: string;
  scoreThematicFit: string;
  voteLabel: string;
  confidentialNoteLabel: string;
  authorFeedbackLabel: string;
  submitBallotBtn: string;
  decisionHeading: string;
  decisionSelectLabel: string;
  decisionNoteLabel: string;
  recordDecisionBtn: string;
  revisionHeading: string;
  revisionBodyLabel: string;
  submitRevisionBtn: string;
  withdrawBtn: string;
  auditHeading: string;
  intakeHeading: string;
  titleLabel: string;
  genreLabel: string;
  languageLabel: string;
  authorNameLabel: string;
  authorEmailLabel: string;
  authorHandleLabel: string;
  authorAffiliationLabel: string;
  requiredReadersLabel: string;
  simultaneousLabel: string;
  manuscriptBodyLabel: string;
  submitManuscriptBtn: string;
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
  serialEmptyBody: string;
  serialSlugLabel: string;
  serialTitleLabel: string;
  serialAuthorLabel: string;
  serialCadenceLabel: string;
  serialLaunchDateLabel: string;
  serialAddChapterBtn: string;
  serialSaveBtn: string;
  serialDeleteBtn: string;
  serialReadinessLabel: string;
  serialFinalDateLabel: string;
  serialWarningsHeading: string;
  serialNoWarnings: string;
  savingLabel: string;
  statusLabels: {
    received: string;
    under_review: string;
    revision_requested: string;
    accepted: string;
    declined: string;
    withdrawn: string;
  };
  actionLabels: {
    accept: string;
    shortlist: string;
    revise_and_resubmit: string;
    decline: string;
    needs_tiebreaker: string;
    pending_quorum: string;
  };
}

const ZH_COPY: SubmissionsDeskCopy = {
  kicker: '无浪潮 · 投稿双盲审稿与连载排期台',
  heading: '投稿审阅与连载出版工作台',
  subtitle: '实时持久化管理投稿队列、自动脱敏双盲审稿包、利益冲突校验分配、加权评审共识、审稿决定函与连载章节排期。',
  tabBlindReview: '审稿队列与双盲评审',
  tabIntake: '新稿件投递',
  tabDecisionLetter: '审稿决定函起草',
  tabSerialization: '连载排期规划',
  queueScopeEditorial: '刊物审稿队列',
  queueScopeAssigned: '指派给我的双盲评审',
  queueScopeMine: '我投递的稿件',
  emptyQueueHeading: '当前视图暂无稿件',
  emptyQueueBody: '可切换至「新稿件投递」提交真实稿件，系统将自动生成双盲脱敏审稿包并写入数据库。',
  forbiddenHeading: '无权访问该刊物审稿台',
  forbiddenBody: '你不是该刊物的所有者或编辑，无法查看其审稿队列。',
  notFoundHeading: '未找到指定刊物',
  notFoundBody: '请检查 publicationId 参数或返回默认刊物审稿台。',
  unavailableHeading: '审稿服务暂不可用',
  unavailableBody: '无法连接后端审稿持久化服务，请稍后刷新重试。',
  statTotal: '队列总稿件',
  statUnderReview: '双盲评审中',
  statAccepted: '已录用',
  statSlaAlerts: 'SLA 预警/超时',
  redactionHeading: '双盲去身份化审稿包',
  redactionTotalLabel: '已脱敏敏感项',
  consensusHeading: '多审稿人加权共识',
  weightedScoreLabel: '加权均分',
  quorumLabel: '有效票数 / 法定人数',
  splitDecisionBadge: '存在评分分歧（需主编复核）',
  recommendedActionLabel: '系统建议去向',
  assignHeading: '指派双盲审稿人（自动校验 COI）',
  readerUserIdLabel: '审稿人用户 ID',
  readerRoleLabel: '审稿角色',
  readerAffiliationLabel: '审稿人所属机构（用于利益冲突校验）',
  assignBtn: '保存指派',
  ballotHeading: '提交本轮双盲评分票',
  scoreVoice: '声音与文气 (1-5)',
  scoreStructure: '结构与推进 (1-5)',
  scoreOriginality: '原创性 (1-5)',
  scoreCraft: '语言工艺 (1-5)',
  scoreThematicFit: '刊物契合度 (1-5)',
  voteLabel: '评审表决',
  confidentialNoteLabel: '仅编辑部可见的保密评语',
  authorFeedbackLabel: '可匿名转交作者的修改意见',
  submitBallotBtn: '提交评分票',
  decisionHeading: '记录编辑部正式决定',
  decisionSelectLabel: '最终决定',
  decisionNoteLabel: '决定说明与编辑意见',
  recordDecisionBtn: '保存决定',
  revisionHeading: '作者提交修订稿',
  revisionBodyLabel: '修订后正文（提交后将重新生成双盲脱敏文本并进入下一轮评审）',
  submitRevisionBtn: '提交修订稿',
  withdrawBtn: '撤回该投稿',
  auditHeading: '审稿审计轨迹',
  intakeHeading: '投递新稿件',
  titleLabel: '稿件标题',
  genreLabel: '文类（如 小说 / 随笔 / 诗歌 / 评论）',
  languageLabel: '语言版本',
  authorNameLabel: '作者署名',
  authorEmailLabel: '联系邮箱',
  authorHandleLabel: '社交账号（如 @handle）',
  authorAffiliationLabel: '作者所属机构（用于 COI 避嫌）',
  requiredReadersLabel: '法定审稿人数 (1-7)',
  simultaneousLabel: '同时向其他刊物投稿（Simultaneous Submission）',
  manuscriptBodyLabel: '稿件正文（系统将自动脱敏作者姓名、邮箱、账号与机构）',
  submitManuscriptBtn: '提交并持久化入库',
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
  serialEmptyBody: '当前刊物尚未保存任何连载排期，可在下方新建并持久化保存。',
  serialSlugLabel: '连载标识 (slug)',
  serialTitleLabel: '连载标题',
  serialAuthorLabel: '作者名',
  serialCadenceLabel: '更新节奏',
  serialLaunchDateLabel: '首发日期 (YYYY-MM-DD)',
  serialAddChapterBtn: '新增章节',
  serialSaveBtn: '保存连载排期',
  serialDeleteBtn: '删除排期',
  serialReadinessLabel: '完稿就绪率',
  serialFinalDateLabel: '预计完结日',
  serialWarningsHeading: '连载节奏提示',
  serialNoWarnings: '当前连载节奏与开放策略均健康。',
  savingLabel: '处理中...',
  statusLabels: {
    received: '已收稿',
    under_review: '双盲评审中',
    revision_requested: '待修改复审',
    accepted: '已录用',
    declined: '已退稿',
    withdrawn: '已撤稿',
  },
  actionLabels: {
    accept: '建议录用',
    shortlist: '进入终审短名单',
    revise_and_resubmit: '建议修改复审',
    decline: '建议婉拒',
    needs_tiebreaker: '需第三位审稿人裁决',
    pending_quorum: '等待凑齐法定审稿人数',
  },
};

const EN_COPY: SubmissionsDeskCopy = {
  kicker: 'NO WAVE · BLIND PEER REVIEW & SERIALIZATION DESK',
  heading: 'Submissions & Serialization Desk',
  subtitle:
    'Persist manuscript intake queues, auto-redacted double-blind packets, COI-checked reader assignments, weighted ballots, decision letters, and chapter release schedules.',
  tabBlindReview: 'Queue & Blind Review',
  tabIntake: 'Submit Manuscript',
  tabDecisionLetter: 'Decision Letter',
  tabSerialization: 'Serialization Schedule',
  queueScopeEditorial: 'Editorial Queue',
  queueScopeAssigned: 'Assigned Blind Reviews',
  queueScopeMine: 'My Submissions',
  emptyQueueHeading: 'No manuscripts in this view yet',
  emptyQueueBody:
    'Switch to Submit Manuscript to persist a live submission with automatic double-blind PII redaction.',
  forbiddenHeading: 'Editorial access denied',
  forbiddenBody: 'You do not have editorial ownership of this publication.',
  notFoundHeading: 'Publication not found',
  notFoundBody: 'Verify the publicationId parameter or return to your default desk.',
  unavailableHeading: 'Submissions desk unavailable',
  unavailableBody: 'Unable to reach the persistent submissions backend. Retry shortly.',
  statTotal: 'Total Manuscripts',
  statUnderReview: 'Under Review',
  statAccepted: 'Accepted',
  statSlaAlerts: 'SLA Warnings / Breaches',
  redactionHeading: 'Redacted Blind Reading Packet',
  redactionTotalLabel: 'PII spans redacted',
  consensusHeading: 'Weighted Inter-Rater Consensus',
  weightedScoreLabel: 'Weighted mean',
  quorumLabel: 'Ballots / Quorum',
  splitDecisionBadge: 'Split decision (tiebreaker needed)',
  recommendedActionLabel: 'Recommended decision',
  assignHeading: 'Assign Blind Readers (COI Checked)',
  readerUserIdLabel: 'Reader User ID',
  readerRoleLabel: 'Reader Role',
  readerAffiliationLabel: 'Reader Affiliation (COI check)',
  assignBtn: 'Save Assignment',
  ballotHeading: 'Submit Round Ballot',
  scoreVoice: 'Voice (1-5)',
  scoreStructure: 'Structure (1-5)',
  scoreOriginality: 'Originality (1-5)',
  scoreCraft: 'Craft (1-5)',
  scoreThematicFit: 'Thematic Fit (1-5)',
  voteLabel: 'Vote',
  confidentialNoteLabel: 'Confidential editorial note (editors only)',
  authorFeedbackLabel: 'Anonymous craft feedback for author',
  submitBallotBtn: 'Submit Ballot',
  decisionHeading: 'Record Editorial Decision',
  decisionSelectLabel: 'Decision',
  decisionNoteLabel: 'Editorial decision note',
  recordDecisionBtn: 'Save Decision',
  revisionHeading: 'Submit Revised Manuscript',
  revisionBodyLabel: 'Revised body text (re-redacted automatically for next review round)',
  submitRevisionBtn: 'Submit Revision',
  withdrawBtn: 'Withdraw Submission',
  auditHeading: 'Audit Trail',
  intakeHeading: 'New Manuscript Submission',
  titleLabel: 'Manuscript Title',
  genreLabel: 'Genre (e.g. Fiction / Essay / Poetry)',
  languageLabel: 'Language',
  authorNameLabel: 'Author Name',
  authorEmailLabel: 'Author Email',
  authorHandleLabel: 'Author Handle (e.g. @handle)',
  authorAffiliationLabel: 'Author Affiliation (COI check)',
  requiredReadersLabel: 'Required Readers (1-7)',
  simultaneousLabel: 'Simultaneous submission elsewhere',
  manuscriptBodyLabel: 'Manuscript Body (author name, email, handle & affiliation auto-redacted)',
  submitManuscriptBtn: 'Persist Submission',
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
  serialEmptyBody: 'No serialization plans saved for this publication yet. Create one below.',
  serialSlugLabel: 'Series Slug',
  serialTitleLabel: 'Series Title',
  serialAuthorLabel: 'Author Name',
  serialCadenceLabel: 'Release Cadence',
  serialLaunchDateLabel: 'Launch Date (YYYY-MM-DD)',
  serialAddChapterBtn: 'Add Chapter',
  serialSaveBtn: 'Save Serialization Plan',
  serialDeleteBtn: 'Delete Plan',
  serialReadinessLabel: 'Draft readiness',
  serialFinalDateLabel: 'Projected finale',
  serialWarningsHeading: 'Pacing Diagnostics',
  serialNoWarnings: 'Chapter pacing and access tiers look balanced.',
  savingLabel: 'Saving...',
  statusLabels: {
    received: 'Received',
    under_review: 'Under Review',
    revision_requested: 'Revision Requested',
    accepted: 'Accepted',
    declined: 'Declined',
    withdrawn: 'Withdrawn',
  },
  actionLabels: {
    accept: 'Accept',
    shortlist: 'Shortlist',
    revise_and_resubmit: 'Revise & Resubmit',
    decline: 'Decline',
    needs_tiebreaker: 'Needs tiebreaker',
    pending_quorum: 'Pending quorum',
  },
};

export function getSubmissionsDeskCopy(locale: SubmissionsLocale): SubmissionsDeskCopy {
  return locale === 'en' ? EN_COPY : ZH_COPY;
}
