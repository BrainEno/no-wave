import type { CraftLocale } from "./storage.ts";

export type CraftStudioTab = "storyboard" | "diagnostics" | "branches" | "submissions";

export interface AuthoringCraftStudioCopy {
  readonly eyebrow: string;
  readonly heading: string;
  readonly lead: string;
  readonly localeToggleLabel: string;
  readonly workKeyLabel: string;
  readonly manuscriptLabel: string;
  readonly manuscriptPlaceholder: string;
  readonly loadSampleButton: string;
  readonly clearManuscriptButton: string;
  readonly wordsStatLabel: string;
  readonly paragraphsStatLabel: string;
  readonly readingTimeStatLabel: string;
  readonly minutesSuffix: string;
  readonly fingerprintStatLabel: string;
  readonly tabs: Record<CraftStudioTab, { readonly label: string; readonly hint: string }>;
  readonly storyboard: {
    readonly syncFromManuscript: string;
    readonly addScene: string;
    readonly exportOutline: string;
    readonly scenesHeading: string;
    readonly auditHeading: string;
    readonly emptyScenes: string;
    readonly noAuditIssues: string;
    readonly titleLabel: string;
    readonly povLabel: string;
    readonly tensionLabel: string;
    readonly statusLabel: string;
    readonly setupsLabel: string;
    readonly payoffsLabel: string;
    readonly moveUp: string;
    readonly moveDown: string;
    readonly removeScene: string;
  };
  readonly diagnostics: {
    readonly exportReport: string;
    readonly echoWindowLabel: string;
    readonly ignoredTermsLabel: string;
    readonly ignoredTermsPlaceholder: string;
    readonly overallScoreLabel: string;
    readonly rhythmLabel: string;
    readonly freshnessLabel: string;
    readonly economyLabel: string;
    readonly dialogueLabel: string;
    readonly histogramHeading: string;
    readonly findingsHeading: string;
    readonly echoesHeading: string;
    readonly paragraphsHeading: string;
    readonly emptyFindings: string;
    readonly emptyEchoes: string;
  };
  readonly branches: {
    readonly activeBranchLabel: string;
    readonly newBranchPlaceholder: string;
    readonly forkBranchButton: string;
    readonly deleteBranchButton: string;
    readonly snapshotLabelPlaceholder: string;
    readonly commitSnapshotButton: string;
    readonly exportArchiveButton: string;
    readonly snapshotsHeading: string;
    readonly diffHeading: string;
    readonly compareBaseLabel: string;
    readonly compareTargetLabel: string;
    readonly currentBufferOption: string;
    readonly cherryPickButton: string;
    readonly restoreSnapshotButton: string;
    readonly pinButton: string;
    readonly unpinButton: string;
    readonly deleteSnapshotButton: string;
    readonly selectForCherryPick: string;
    readonly noChanges: string;
  };
  readonly submissions: {
    readonly profileHeading: string;
    readonly preflightHeading: string;
    readonly compileHeading: string;
    readonly trackerHeading: string;
    readonly titleLabel: string;
    readonly subtitleLabel: string;
    readonly authorLegalNameLabel: string;
    readonly penNameLabel: string;
    readonly emailLabel: string;
    readonly locationLabel: string;
    readonly genreLabel: string;
    readonly rightsLabel: string;
    readonly coverNoteLabel: string;
    readonly bioLabel: string;
    readonly minWordsLabel: string;
    readonly maxWordsLabel: string;
    readonly blindReviewLabel: string;
    readonly formatLabel: string;
    readonly downloadButton: string;
    readonly copyBundleButton: string;
    readonly copiedNotice: string;
    readonly preflightReady: string;
    readonly preflightBlocked: string;
    readonly journalNameLabel: string;
    readonly journalNamePlaceholder: string;
    readonly simultaneousLabel: string;
    readonly notesPlaceholder: string;
    readonly addLogButton: string;
    readonly exportCsvButton: string;
    readonly removeLogButton: string;
    readonly emptyLog: string;
    readonly statsTotalLabel: string;
    readonly statsActiveLabel: string;
    readonly statsAcceptedLabel: string;
    readonly statsAvgDaysLabel: string;
  };
  readonly sampleManuscript: string;
  readonly sampleTitle: string;
  readonly sampleAuthor: string;
  readonly sampleEmail: string;
}

const ZH_STUDIO_COPY: AuthoringCraftStudioCopy = {
  eyebrow: "LOCAL-FIRST LITERARY CRAFT",
  heading: "文学创作工坊",
  lead: "脱离服务端依赖的本机长文精修台：叙事结构与伏笔审计、文体节奏与回声诊断、多分支快照时光机与期刊标准投稿编纂。",
  localeToggleLabel: "Switch to English",
  workKeyLabel: "文稿档案键",
  manuscriptLabel: "当前工作稿本（实时同步至下方四个工坊模块）",
  manuscriptPlaceholder: "在此粘贴或撰写你的小说、散文或长篇章节（支持 Markdown 标题与 *** 场景分隔）…",
  loadSampleButton: "载入示例短篇",
  clearManuscriptButton: "清空稿本",
  wordsStatLabel: "字词统计",
  paragraphsStatLabel: "段落数",
  readingTimeStatLabel: "预计阅读",
  minutesSuffix: "分钟",
  fingerprintStatLabel: "文稿指纹",
  tabs: {
    storyboard: { label: "1. 叙事分场与伏笔", hint: "章节张力曲线、视角配比与未回收伏笔审计" },
    diagnostics: { label: "2. 文体节奏诊断", hint: "近距词汇回声、句长节奏、翻译腔与对话密度" },
    branches: { label: "3. 分支时光机", hint: "多分支快照、段落行内比对与选择性段落合并" },
    submissions: { label: "4. 期刊投稿编纂", hint: "Shunn/华语稿纸排版、盲审体检与一稿多投追踪" },
  },
  storyboard: {
    syncFromManuscript: "从正文重新解析场景",
    addScene: "新增场景卡",
    exportOutline: "下载大纲 Markdown",
    scenesHeading: "场景卡片序列",
    auditHeading: "结构与伏笔审计",
    emptyScenes: "尚未解析到场景，请先在上方输入正文或点击“新增场景卡”。",
    noAuditIssues: "未发现悬空伏笔、孤立回收或严重视角失衡。",
    titleLabel: "场景标题",
    povLabel: "叙事视角",
    tensionLabel: "戏剧张力 (1-5)",
    statusLabel: "稿件状态",
    setupsLabel: "埋设伏笔（逗号分隔）",
    payoffsLabel: "回收伏笔（逗号分隔）",
    moveUp: "上移",
    moveDown: "下移",
    removeScene: "移除",
  },
  diagnostics: {
    exportReport: "下载诊断报告 Markdown",
    echoWindowLabel: "回声窗口（字词）",
    ignoredTermsLabel: "豁免专名/人名（逗号分隔）",
    ignoredTermsPlaceholder: "例如：林船长, 基隆港",
    overallScoreLabel: "综合文体分",
    rhythmLabel: "节奏变化",
    freshnessLabel: "词汇新鲜度",
    economyLabel: "行文精炼度",
    dialogueLabel: "对话平衡",
    histogramHeading: "句长分布直方图",
    findingsHeading: "修辞与节奏提示",
    echoesHeading: "近距词汇回声",
    paragraphsHeading: "段落节奏概览",
    emptyFindings: "当前文稿未触发显著的文体修辞告警。",
    emptyEchoes: "未检测到明显的近距词汇回声。",
  },
  branches: {
    activeBranchLabel: "当前分支",
    newBranchPlaceholder: "输入新实验分支名称（如：暗黑结局）",
    forkBranchButton: "分叉新分支",
    deleteBranchButton: "删除当前分支",
    snapshotLabelPlaceholder: "快照备注（如：删减第二段形容词）",
    commitSnapshotButton: "保存当前快照",
    exportArchiveButton: "导出分支归档 JSON",
    snapshotsHeading: "分支快照时间线",
    diffHeading: "段落比对与选择性合并",
    compareBaseLabel: "基准版本",
    compareTargetLabel: "对比目标",
    currentBufferOption: "当前编辑器实时稿本",
    cherryPickButton: "合并选中的段落改动至正文",
    restoreSnapshotButton: "恢复此版本",
    pinButton: "置顶里程碑",
    unpinButton: "取消置顶",
    deleteSnapshotButton: "删除",
    selectForCherryPick: "选中合并",
    noChanges: "两个版本内容完全一致，没有段落差异。",
  },
  submissions: {
    profileHeading: "投稿元数据与权利声明",
    preflightHeading: "发稿前合规体检",
    compileHeading: "标准稿本编译与导出",
    trackerHeading: "期刊投递与一稿多投追踪",
    titleLabel: "作品标题",
    subtitleLabel: "副标题",
    authorLegalNameLabel: "作者实名",
    penNameLabel: "笔名",
    emailLabel: "联系邮箱",
    locationLabel: "常驻城市",
    genreLabel: "体裁 / 栏目",
    rightsLabel: "权利声明",
    coverNoteLabel: "投稿附信",
    bioLabel: "作者简介",
    minWordsLabel: "字数下限",
    maxWordsLabel: "字数上限",
    blindReviewLabel: "启用匿名盲审模式（自动剥离姓名、邮箱与简介）",
    formatLabel: "导出稿本制式",
    downloadButton: "下载编译稿本",
    copyBundleButton: "复制编译全文",
    copiedNotice: "已复制到剪贴板。",
    preflightReady: "体检通过：满足基础投稿合规要求",
    preflightBlocked: "存在阻塞项：请先修复标红错误再投稿",
    journalNameLabel: "目标期刊 / 出版物",
    journalNamePlaceholder: "例如：收获 / 十月 / The Paris Review",
    simultaneousLabel: "该期刊允许同时投稿（一稿多投）",
    notesPlaceholder: "审稿周期、编辑偏好或退修备注…",
    addLogButton: "登记投递记录",
    exportCsvButton: "导出记录 CSV",
    removeLogButton: "删除",
    emptyLog: "尚未登记任何期刊投递记录。",
    statsTotalLabel: "总投递",
    statsActiveLabel: "在审中",
    statsAcceptedLabel: "已录用",
    statsAvgDaysLabel: "平均回复(天)",
  },
  sampleTitle: "冬港与未寄出的信",
  sampleAuthor: "林沉",
  sampleEmail: "lin.chen@example.com",
  sampleManuscript: [
    "# 第一章 寒雾里的铁锚",
    "<!-- nw:pov=林沉; tension=3; setup=未寄出的信, 生锈钥匙; status=draft -->",
    "",
    "十一月的码头总在天亮前结出一层薄霜。林沉站在防波堤尽头，把那封未寄出的信折成四方，按进大衣最深处的内袋。远处货轮的汽笛低沉地滚过海面，像一声迟到的叹息。",
    "",
    "「船要到午后才靠岸。」守闸的老周没有抬头，只把一串生锈钥匙放在木桌边缘。",
    "",
    "***",
    "<!-- nw:pov=老周; tension=4; payoff=生锈钥匙; setup=灯塔旧账本; status=revised -->",
    "",
    "在海风骤冷的背景下，老周对那串生锈钥匙进行了一次漫长的端详。他打开值班室最底层的抽屉，取出那本泛黄的灯塔旧账本。",
    "",
    "港口的铁锚被潮水一遍遍拍打，铁锚上的红漆剥落得像干涸的血痂，远处的吊机正缓缓吊起另一只沉重的铁锚。",
  ].join("\n"),
};

const EN_STUDIO_COPY: AuthoringCraftStudioCopy = {
  eyebrow: "LOCAL-FIRST LITERARY CRAFT",
  heading: "Literary Authoring Craft Studio",
  lead: "Offline-first long-form revision desk: narrative storyboard & foreshadowing audit, prose cadence & echo diagnostics, multi-branch snapshot time-machine, and journal submission compiler.",
  localeToggleLabel: "切换至中文",
  workKeyLabel: "Work Archive Key",
  manuscriptLabel: "Active Manuscript Buffer (live-synced across all 4 craft modules)",
  manuscriptPlaceholder: "Paste or write your short story, essay, or novel chapter here (Markdown headings & *** scene breaks supported)...",
  loadSampleButton: "Load Sample Story",
  clearManuscriptButton: "Clear Draft",
  wordsStatLabel: "Words",
  paragraphsStatLabel: "Paragraphs",
  readingTimeStatLabel: "Est. Read",
  minutesSuffix: "min",
  fingerprintStatLabel: "Fingerprint",
  tabs: {
    storyboard: { label: "1. Storyboard & Arcs", hint: "Scene cards, tension curve, POV share & foreshadowing audit" },
    diagnostics: { label: "2. Prose Diagnostics", hint: "Lexical echoes, sentence cadence, filter words & dialogue balance" },
    branches: { label: "3. Branch Time-Machine", hint: "Multi-branch snapshots, inline diff & selective cherry-pick merge" },
    submissions: { label: "4. Journal Submissions", hint: "Shunn/CJK manuscript compiler, blind preflight & submission log" },
  },
  storyboard: {
    syncFromManuscript: "Re-parse Scenes from Draft",
    addScene: "Add Scene Card",
    exportOutline: "Download Outline Markdown",
    scenesHeading: "Scene Sequence",
    auditHeading: "Narrative & Foreshadowing Audit",
    emptyScenes: "No scenes parsed yet. Enter text above or add a scene card.",
    noAuditIssues: "No dangling setups, orphan payoffs, or severe POV imbalances detected.",
    titleLabel: "Scene Title",
    povLabel: "POV",
    tensionLabel: "Tension (1-5)",
    statusLabel: "Status",
    setupsLabel: "Setups (comma-separated)",
    payoffsLabel: "Payoffs (comma-separated)",
    moveUp: "Up",
    moveDown: "Down",
    removeScene: "Remove",
  },
  diagnostics: {
    exportReport: "Download Report Markdown",
    echoWindowLabel: "Echo Window (words)",
    ignoredTermsLabel: "Ignored Proper Nouns (comma-separated)",
    ignoredTermsPlaceholder: "e.g. Captain Lin, Harbor",
    overallScoreLabel: "Craft Health",
    rhythmLabel: "Rhythm",
    freshnessLabel: "Freshness",
    economyLabel: "Economy",
    dialogueLabel: "Dialogue",
    histogramHeading: "Sentence Length Distribution",
    findingsHeading: "Stylistic & Rhythm Findings",
    echoesHeading: "Proximity Lexical Echoes",
    paragraphsHeading: "Paragraph Pacing",
    emptyFindings: "No notable prose craft warnings triggered.",
    emptyEchoes: "No close-range lexical echoes detected.",
  },
  branches: {
    activeBranchLabel: "Active Branch",
    newBranchPlaceholder: "New branch name (e.g. alternate-ending)",
    forkBranchButton: "Fork Branch",
    deleteBranchButton: "Delete Branch",
    snapshotLabelPlaceholder: "Snapshot label (e.g. tightened opening)",
    commitSnapshotButton: "Commit Snapshot",
    exportArchiveButton: "Export Archive JSON",
    snapshotsHeading: "Snapshot Timeline",
    diffHeading: "Paragraph Diff & Cherry-Pick Merge",
    compareBaseLabel: "Base Revision",
    compareTargetLabel: "Target Revision",
    currentBufferOption: "Current Live Manuscript",
    cherryPickButton: "Merge Selected Hunks into Draft",
    restoreSnapshotButton: "Restore",
    pinButton: "Pin",
    unpinButton: "Unpin",
    deleteSnapshotButton: "Delete",
    selectForCherryPick: "Select",
    noChanges: "Both revisions are identical.",
  },
  submissions: {
    profileHeading: "Submission Metadata & Rights",
    preflightHeading: "Preflight Compliance Audit",
    compileHeading: "Standard Manuscript Compiler",
    trackerHeading: "Journal Submission Tracker",
    titleLabel: "Work Title",
    subtitleLabel: "Subtitle",
    authorLegalNameLabel: "Legal Name",
    penNameLabel: "Pen Name",
    emailLabel: "Contact Email",
    locationLabel: "Location",
    genreLabel: "Genre",
    rightsLabel: "Rights Statement",
    coverNoteLabel: "Cover Note",
    bioLabel: "Author Bio",
    minWordsLabel: "Min Words",
    maxWordsLabel: "Max Words",
    blindReviewLabel: "Enable Blind-Review Mode (strips name, email, and bio)",
    formatLabel: "Output Format",
    downloadButton: "Download Compiled File",
    copyBundleButton: "Copy Compiled Output",
    copiedNotice: "Copied to clipboard.",
    preflightReady: "Preflight Passed: ready for submission",
    preflightBlocked: "Blocking issues found: resolve errors before submitting",
    journalNameLabel: "Journal / Publication",
    journalNamePlaceholder: "e.g. Granta / The Paris Review",
    simultaneousLabel: "Simultaneous submissions allowed",
    notesPlaceholder: "Reading window, editor notes, or revision requests...",
    addLogButton: "Log Submission",
    exportCsvButton: "Export Log CSV",
    removeLogButton: "Delete",
    emptyLog: "No journal submissions logged yet.",
    statsTotalLabel: "Total",
    statsActiveLabel: "Active",
    statsAcceptedLabel: "Accepted",
    statsAvgDaysLabel: "Avg Days",
  },
  sampleTitle: "Winter Harbor",
  sampleAuthor: "Lin Chen",
  sampleEmail: "lin.chen@example.com",
  sampleManuscript: [
    "# Chapter One: Frost on the Breakwater",
    "<!-- nw:pov=Lin; tension=3; setup=unmailed letter, rusted key; status=draft -->",
    "",
    "November fog settled across the breakwater before dawn. Lin saw the lantern swaying softly above the pier and tucked the unmailed letter deeper into his coat pocket.",
    "",
    "\"The ferry will not dock until noon,\" Zhou said, setting a rusted key beside the ledger.",
    "",
    "***",
    "<!-- nw:pov=Zhou; tension=4; payoff=rusted key; setup=lighthouse ledger; status=revised -->",
    "",
    "The door was opened quietly in the dead of night. Zhou unlocked the lower drawer with the rusted key and lifted out the lighthouse ledger.",
  ].join("\n"),
};

export function getAuthoringCraftStudioCopy(locale: CraftLocale): AuthoringCraftStudioCopy {
  return locale === "en" ? EN_STUDIO_COPY : ZH_STUDIO_COPY;
}
