import type { WorkType } from "../content.ts";

export type CreatorStudioCopy = {
  pageTitle: string;
  eyebrow: string;
  heading: string;
  lead: string;
  backToDesk: string;
  openCatalogue: string;
  refreshData: string;
  loading: string;
  loadError: string;
  emptyTitle: string;
  emptyBody: string;
  emptyAction: string;
  tabs: {
    overview: string;
    preflight: string;
    series: string;
    syndication: string;
  };
  kpis: {
    totalWorks: string;
    publishedCount: string;
    draftCount: string;
    totalEditions: string;
    totalChars: string;
    readingHours: string;
    avgReadiness: string;
    activeStreak: string;
    streakUnit: string;
    hoursUnit: string;
    charsUnit: string;
  };
  velocity: {
    heading: string;
    subheading: string;
    empty: string;
    publishedLabel: string;
    draftLabel: string;
    charsLabel: string;
  };
  parity: {
    heading: string;
    subheading: string;
    workColumn: string;
    typeColumn: string;
    zhCnColumn: string;
    zhTwColumn: string;
    enColumn: string;
    gapColumn: string;
    present: string;
    draftOnly: string;
    missing: string;
    complete: string;
    missingCount: (count: number) => string;
    filterAll: string;
    filterGapsOnly: string;
    noGaps: string;
  };
  workTypes: {
    heading: string;
    subheading: string;
    labels: Record<WorkType, string>;
    shareLabel: (pct: number) => string;
  };
  preflight: {
    heading: string;
    subheading: string;
    selectLabel: string;
    scoreLabel: string;
    gradeReady: string;
    gradeReview: string;
    gradeDraft: string;
    passedCount: (passed: number, total: number) => string;
    statsParagraphs: string;
    statsAvgSentence: string;
    statsReadingTime: string;
    statsCjkRatio: string;
    severityPass: string;
    severityWarn: string;
    severityFail: string;
    minutesUnit: string;
    charsPerSentenceUnit: string;
    noSelection: string;
  };
  series: {
    heading: string;
    subheading: string;
    empty: string;
    chaptersCount: (count: number) => string;
    totalReading: (minutes: number) => string;
    publishedRatio: (published: number, total: number) => string;
    exportDossier: string;
    exportedNotice: string;
    prevNextHint: string;
    statusPublished: string;
    statusDraft: string;
  };
  syndication: {
    heading: string;
    subheading: string;
    atomUrlLabel: string;
    rssUrlLabel: string;
    enAtomUrlLabel: string;
    copyAction: string;
    copiedNotice: string;
    copyFailedNotice: string;
    exportOpml: string;
    exportMarkdownReport: string;
    exportCsvReport: string;
    exportJsonReport: string;
    exportedReportNotice: (format: string) => string;
    noUsernameHint: string;
  };
};

export const CREATOR_STUDIO_COPY: CreatorStudioCopy = {
  pageTitle: "创作洞察与出版体检 | 无浪潮",
  eyebrow: "Creator Insights Studio",
  heading: "创作洞察与出版体检",
  lead: "纵览已发表作品与草稿的产能节奏、多语言版本完整度、发稿前文学体检、连载辑录规划与个人订阅分发。",
  backToDesk: "返回写作台",
  openCatalogue: "打开作品目录",
  refreshData: "刷新数据",
  loading: "正在载入作品与版本数据……",
  loadError: "暂时无法读取作品数据，请稍后重试。",
  emptyTitle: "尚未检索到作品",
  emptyBody:
    "在写作台新建第一篇草稿或导入 Notion 文稿后，这里会自动生成出版洞察、版本矩阵与发稿前体检报告。",
  emptyAction: "前往写作台",
  tabs: {
    overview: "出版概览与节奏",
    preflight: "发稿前体检",
    series: "连载与辑录",
    syndication: "订阅分发与导出",
  },
  kpis: {
    totalWorks: "作品总数",
    publishedCount: "已发表",
    draftCount: "草稿储备",
    totalEditions: "语言版本",
    totalChars: "累计字数",
    readingHours: "总阅读时长",
    avgReadiness: "平均出版完备度",
    activeStreak: "连续创作月数",
    streakUnit: "个月",
    hoursUnit: "小时",
    charsUnit: "字",
  },
  velocity: {
    heading: "月度创作与发表节奏",
    subheading: "按最近 12 个月统计每月新建与更新的作品数量及字数规模",
    empty: "尚无带时间戳的作品记录。",
    publishedLabel: "已发表",
    draftLabel: "草稿",
    charsLabel: "字数",
  },
  parity: {
    heading: "多语言版本对照矩阵",
    subheading: "核对每篇作品在简体中文、繁體中文与英文三个版本之间的同步状态",
    workColumn: "作品",
    typeColumn: "体裁",
    zhCnColumn: "简体中文",
    zhTwColumn: "繁體中文",
    enColumn: "English",
    gapColumn: "状态",
    present: "已发表",
    draftOnly: "草稿",
    missing: "缺省",
    complete: "三语完备",
    missingCount: (count) => `缺 ${count} 个版本`,
    filterAll: "全部作品",
    filterGapsOnly: "仅看缺失版本",
    noGaps: "所有作品的多语言版本均已完备。",
  },
  workTypes: {
    heading: "体裁结构分布",
    subheading: "不同文学体裁的作品数量与篇幅占比",
    labels: {
      novel: "小说",
      poetry: "诗歌",
      other: "随笔与其他",
    },
    shareLabel: (pct) => `${pct}%`,
  },
  preflight: {
    heading: "发稿前文学与排版体检",
    subheading:
      "围绕标题、导语、Slug 规范、段落节奏、标题层级与空块风险进行十项静态核验",
    selectLabel: "选择要体检的作品版本",
    scoreLabel: "出版完备度评分",
    gradeReady: "适合发稿",
    gradeReview: "建议润色",
    gradeDraft: "尚在草拟",
    passedCount: (passed, total) => `通过 ${passed} / ${total} 项`,
    statsParagraphs: "有效段落",
    statsAvgSentence: "平均句长",
    statsReadingTime: "预计阅读",
    statsCjkRatio: "中文占比",
    severityPass: "通过",
    severityWarn: "提示",
    severityFail: "待修",
    minutesUnit: "分钟",
    charsPerSentenceUnit: "字/句",
    noSelection: "请先选择一篇作品。",
  },
  series: {
    heading: "连载与专题辑录规划",
    subheading:
      "自动识别带编号前缀或共享主题前缀的系列篇目，核算整辑阅读时长并导出目录稿",
    empty:
      "当前尚未检测到成系列的连载篇目。使用「系列名：章节标题」或共享前缀命名即可自动归辑。",
    chaptersCount: (count) => `共 ${count} 篇`,
    totalReading: (minutes) => `整辑约 ${minutes} 分钟`,
    publishedRatio: (published, total) => `已发表 ${published} / ${total}`,
    exportDossier: "导出辑录目录 (.md)",
    exportedNotice: "已导出连载辑录 Markdown 目录",
    prevNextHint: "已按章节序号与时间排序，可直接用于专栏索引页与出版目录。",
    statusPublished: "已发表",
    statusDraft: "草稿",
  },
  syndication: {
    heading: "个人订阅源与创作档案导出",
    subheading:
      "将你的作者 RSS / Atom 订阅地址分享给读者，或导出完整作品分析报告留档",
    atomUrlLabel: "中文 Atom 订阅地址",
    rssUrlLabel: "中文 RSS 订阅地址",
    enAtomUrlLabel: "英文 Atom 订阅地址",
    copyAction: "复制",
    copiedNotice: "已复制到剪贴板",
    copyFailedNotice: "无法写入剪贴板，请手动选中复制。",
    exportOpml: "导出个人 OPML 订阅文件",
    exportMarkdownReport: "导出创作月报 (.md)",
    exportCsvReport: "导出作品台账 (.csv)",
    exportJsonReport: "导出分析快照 (.json)",
    exportedReportNotice: (format) => `已生成并下载 ${format} 文件`,
    noUsernameHint: "当前会话未返回作者用户名，暂无法拼装公开订阅地址。",
  },
};
