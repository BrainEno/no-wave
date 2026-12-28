/**
 * Centralized UI copy for the Creator Writing Desk (cloud revision history,
 * originality & copyright rights drawer, and public book-colophon notice).
 * Kept under `lib/` per #346 so components remain translation-data driven.
 */

export const REVISIONS_COPY = {
  ariaSection: '云端历史版本',
  ariaTimeline: '版本时间轴',
  ariaDiff: '与当前稿件逐段对照',
  ariaCheckpointInput: '里程碑版本备注',
  title: '云端历史版本',
  subtitle: '每次保存与自动保存都会在云端留档，放心删改，随时能找回早前的段落。',
  unsavedHint: '首次保存草稿后，系统会自动为你留存云端历史版本，随时可逐段对照或回退。',
  checkpointPlaceholder: '可选备注，例如：一稿完成',
  defaultCheckpointLabel: '定稿留档',
  savingCheckpoint: '留档中……',
  saveCheckpoint: '存为里程碑版本',
  checkpointSavedNotice: '已为当前文稿留存一个里程碑版本，随时可以对照或回退。',
  loadingList: '正在载入历史版本……',
  emptyList: '尚无云端快照。按下保存或点击上方“存为里程碑版本”即可记录第一份档案。',
  loadingDetail: '正在读取版本对照……',
  selectPrompt: '在左侧点选任意历史版本，即可逐段对照改动或一键恢复。',
  restoreButton: '恢复此版本到编辑区',
  diffLegend: '与当前编辑区对照（红色为旧版有、当前已删；绿色为当前新增）：',
  emptyBody: '该版本正文为空。',
  untitled: '（无标题）',
  loadError: '历史版本暂时无法读取，请稍后重试。',
  loadFallbackError: '历史版本暂时无法读取。',
  detailError: '无法读取该版本的正文内容。',
  detailFallbackError: '无法读取该版本。',
  checkpointError: '里程碑版本保存失败，请稍后再试。',
  checkpointFallbackError: '保存里程碑失败。',
  restoreParseError: '该版本的正文结构无法解析，未能恢复。',
  versionNumber: (n: number) => `第 ${n} 版`,
  wordSuffix: '字',
  fingerprintLabel: '指纹',
  restoredNotice: (n: number) =>
    `已将第 ${n} 版恢复到编辑区（正文支持撤销，确认无误后按保存即可同步云端）。`,
} as const;

export const RIGHTS_PANEL_COPY = {
  ariaSection: '原创声明与创作权益',
  title: '原创声明与创作权益',
  subtitle:
    '明确标注作品的原创归属、许可协议与 AI 抓取边界；发布后将以书刊版权栏的形式呈现在文末。',
  unsavedHint:
    '新稿尚未首次保存云端：你可以现在就选好原创与版权约定，首次保存或发布时会自动一并写入；时间戳存证会在首次保存后开放签发。',
  declaredPrefix: '已声明 · ',
  stagedPrefix: '待随文稿保存 · ',
  loading: '正在读取权益设置……',
  originalityLabel: '原创性质',
  licenseLabel: '著作权与许可协议',
  aiOptOutLabel:
    '明确声明谢绝用于 AI 模型训练与商业数据抓取（同时在页面输出 noai 元标签）',
  allowReprintLabel: '允许非商业媒体在保留署名与原文链接的前提下全文转载',
  firstPublishedLabel: '首发或出处说明（选填）',
  firstPublishedPlaceholder: '例如：原载于《某某》2025 年秋季号',
  sourceAttributionLabel: '原作者 / 译本来源（选填）',
  sourceAttributionPlaceholder: '例如：原作 [法] 某某',
  rightsStatementLabel: '补充版权附言（选填）',
  rightsStatementPlaceholder:
    '例如：如需纸刊选用或影视改编授权，请通过站内私信联系。',
  saving: '保存中……',
  saveButton: '保存原创与版权声明',
  saveAsDefaults: '设为我的默认偏好',
  defaultsSavedNotice: '已记住你的默认原创与版权偏好，今后新建文稿会自动沿用。',
  defaultsSaveFailedNotice: '当前浏览器环境限制本地存储，未能记住默认偏好。',
  issuing: '正在生成指纹存证……',
  issueButton: '生成创作时间戳存证 (SHA-256)',
  issueUnsavedHint: '请先保存一次草稿，再签发不可篡改的时间戳存证。',
  saveError: '原创与版权声明保存失败，请稍后重试。',
  saveFallbackError: '保存失败。',
  savedNotice:
    '原创声明与版权约定已保存，作品发布后会在文末版权栏清晰呈现给读者。',
  emptyBeforeAttestError: '请先填写标题与正文，再签发创作时间戳存证。',
  attestError: '存证签发失败，请稍后重试。',
  attestFallbackError: '存证签发失败。',
  attestedNotice: (code: string) =>
    `已签发创作时间戳存证 ${code}，内容指纹已永久归档。`,
  attestationsHeading: (count: number) => `已签发的创作存证（${count}）`,
  issuedAtPrefix: '签发时间：',
  wordSuffix: '字',
  contentHashLabel: '内容指纹',
  downloadReceipt: '下载存证回执',
} as const;

export const COLOPHON_COPY = {
  ariaZh: '原创与版权声明',
  ariaEn: 'Originality and Copyright Notice',
  copyrightZh: (author: string, license: string) =>
    `著作权归作者「${author}」所有 · ${license}`,
  copyrightEn: (author: string, license: string) => `© ${author} · ${license}`,
  reprintAllowedZh: '允许在保留署名与原文链接的前提下作非商业转载。',
  reprintAllowedEn:
    'Non-commercial republication permitted with attribution and canonical link.',
  reprintDeniedZh: '未经作者许可，谢绝任何形式的转载或节选。',
  reprintDeniedEn: 'Unauthorized republication or excerpting is prohibited.',
  aiOptOutZh: ' 作者明确声明谢绝用于 AI 模型训练与商业抓取。',
  aiOptOutEn:
    ' Opted out of AI model training and automated dataset scraping (noai).',
  certificateZh: '创作时间戳存证：',
  certificateEn: 'Authorship Timestamp Certificate: ',
} as const;

export const WHISPER_BAR_COPY = {
  ariaBar: '写作状态与工具栏',
  autoSave: '自动保存',
  proseIndent: '首行缩进',
  tidyPunctuation: '标点整理',
  tidySuccess: (count: number) => `已整理 ${count} 处中文文学标点（支持撤销，记得保存）。`,
  tidyNoChanges: '正文标点已经很整洁，无需调整。',
  revisions: '历史版本',
  rights: '原创与版权',
  outline: '提纲',
  proofPreview: '预览',
  exitProofPreview: '返回写作',
  proofTitleMac: '切换成稿预览 (⌘⇧P)',
  proofTitleWin: '切换成稿预览 (Ctrl+Shift+P)',
  exitFocus: '退出专注',
  enterFocus: '专注写作',
  focusTitleMac: '切换专注模式 (⌘⇧F)',
  focusTitleWin: '切换专注模式 (Ctrl+Shift+F)',
  exportMarkdown: '导出 Markdown ↓',
  exportedMarkdownNotice: '已将当前文稿导出为纯净 Markdown 文件（仅下载到本机，不影响云端状态）。',
  newDraftCueText: (shortcut: string) =>
    `新稿尚未首次存入云端：按 ${shortcut} 可立即保存草稿，或开启个人设备本机防丢暂存。`,
  saveCloudDraftNow: '立即存为云端草稿',
  openLocalRecovery: '前往开启本机暂存',
  dismissCue: '知道了',
  publishRightsPrefix: '发布权益：',
  publishRightsAdjust: '调整声明',
  spotlight: '段落聚焦',
  spotlightTitle: '淡化非当前段落，聚焦正在书写的一段',
  wordGoal: '字数目标',
  wordGoalActive: (words: number, goal: number) =>
    `${words.toLocaleString()} / ${goal.toLocaleString()} 字`,
  wordGoalReached: (goal: number) => `已达 ${goal.toLocaleString()} 字目标`,
  shortcutsButton: '快捷键',
  shortcutsTitleMac: '快捷键与排版语法 (⌘/)',
  shortcutsTitleWin: '快捷键与排版语法 (Ctrl+/)',
  formatMetrics: (words: number, paragraphs: number, readingMinutes: number) =>
    `${words.toLocaleString()} 字 · ${paragraphs} 段${readingMinutes > 0 ? ` · 约 ${readingMinutes} 分钟` : ''}`,
  formatSelectionMetrics: (selectedWords: number, totalWords: number) =>
    `已选 ${selectedWords.toLocaleString()} 字 · 共 ${totalWords.toLocaleString()} 字`,
} as const;

export const FLOATING_TOOLBAR_COPY = {
  ariaLabel: '选区格式工具栏',
  bold: '选区粗体 B',
  italic: '选区斜体 I',
  underline: '选区下划线 U',
  strikethrough: '选区删除线 S',
  inlineCode: '选区行内代码',
  link: '选区链接',
  quote: '选区引用',
  h2: '选区二级标题 H2',
  h3: '选区三级标题 H3',
} as const;

export const SLASH_MENU_COPY = {
  ariaLabel: '插入内容块命令菜单',
  header: '输入 / 快速插入',
  empty: '没有匹配的内容块命令',
  footerHint: '↑↓ 选择 · Enter 确认 · Esc 关闭',
} as const;

export const WRITING_GOAL_COPY = {
  ariaSection: '文稿字数目标',
  title: '文稿字数目标',
  subtitle: '为当前文稿设一个安静的字数锚点，仅保存在本机浏览器中，不会公开显示。',
  customLabel: '自定义目标（100 – 200,000 字）',
  customPlaceholder: '例如 2000',
  apply: '设定',
  clear: '取消目标',
  close: '收起',
  presetLabel: (n: number) => `${n.toLocaleString()} 字`,
  progressSummary: (words: number, goal: number, percent: number, remaining: number) =>
    remaining === 0
      ? `已写 ${words.toLocaleString()} 字 · 已达成 ${goal.toLocaleString()} 字目标`
      : `已写 ${words.toLocaleString()} / ${goal.toLocaleString()} 字（${percent}% · 还差 ${remaining.toLocaleString()} 字）`,
  invalidHint: '请输入 100 至 200,000 之间的整数。',
} as const;

export const SHORTCUTS_SHEET_COPY = {
  ariaDialog: '快捷键与排版语法参考',
  title: '快捷键与排版语法',
  subtitle: '所有 Markdown 与斜杠命令均支持随时撤销，让双手留在键盘上完成整篇文稿。',
  close: '关闭',
  deskGroup: '写作台操作',
  formatGroup: '选中文本格式',
  markdownGroup: 'Markdown 即时排版',
  slashGroup: '空行斜杠命令（/）',
  rows: {
    save: '保存草稿 / 更新',
    focus: '切换专注写作模式',
    proof: '切换成稿清样预览',
    help: '打开 / 关闭本参考表',
    bold: '粗体',
    italic: '斜体',
    underline: '下划线',
    undo: '撤销',
    redo: '重做',
    mdH2: '二级 / 三级 / 四级标题',
    mdQuote: '引文块',
    mdUl: '无序列表',
    mdOl: '有序列表',
    mdCode: '代码块',
    mdBold: '粗体（输入闭合 ** 生效）',
    mdItalic: '斜体（输入闭合 * 生效）',
    mdInlineCode: '行内代码',
    mdStrike: '删除线',
    slashTrigger: '在空白段落行首输入 / 唤起命令菜单',
    slashFilter: '继续输入中英文关键词筛选（如 /引文 或 /quote）',
    slashNav: '上下键切换选项，Enter 确认，Esc 收起',
  },
} as const;

export const OUTLINE_COPY = {
  ariaSection: '文稿提纲',
  title: '文稿提纲',
  subtitle: '按标题层级定位正文小节，点击即可跳转。',
  empty: '正文中使用「二级 / 三级 / 四级标题」划分小节后，这里会列出可点击跳转的提纲。',
  sectionWords: (words: number) => `${words.toLocaleString()} 字`,
  close: '收起',
} as const;

export const PROOF_PREVIEW_COPY = {
  ariaSection: '成稿清样预览',
  kicker: '成稿清样预览 · Reading Proof',
  subtitle: '实时模拟作品发布后的书刊阅读排版与文末原创版权栏；不会修改或发布草稿。',
  backToWriting: '返回编辑区',
  untitled: '无题',
  anonymousAuthor: '署名待填写',
  emptyBody: '正文尚为空白。回到编辑区落笔后，可随时按清样预览核对排印效果。',
  draftBadge: '草稿清样',
  publishedBadge: '已发布稿清样',
  colophonDraftHint: '（预览示意：发布后将按当前「原创与版权」设置呈现在文末）',
} as const;

export const DESK_SIDEBAR_COPY = {
  filterAll: '全部',
  filterDrafts: '草稿',
  filterPublished: '已发布',
  searchPlaceholder: '筛选标题……',
  searchAriaLabel: '按标题筛选我的作品',
  noMatch: '没有匹配的作品。',
  clearFilter: '显示全部',
  saveAndSwitch: '先保存草稿并切换',
  saveAndSignOut: '先保存草稿并退出',
  savingBeforeLeave: '正在保存草稿……',
} as const;

