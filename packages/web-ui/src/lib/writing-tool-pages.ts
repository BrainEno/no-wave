/**
 * The stand-alone local proofreading pages. They are listed in two places — at
 * the end of the open tool panel and in the desk's own navigation — and both
 * read this list, so a tool added here cannot be reachable from one and not the
 * other. Each opens in a new tab: the editor's unsaved input lives only in this
 * page, and leaving it would discard what the author has not saved yet.
 */
export const DEEP_WRITING_TOOLS = [
  {
    href: "/write/craft",
    label: "文学创作工坊",
    hint: "叙事分场与伏笔审计、文体节奏诊断、多分支快照时光机与期刊标准投稿编纂",
  },
  {
    href: "/write/insights",
    label: "创作洞察",
    hint: "作品产能、多语对照、发稿体检与连载辑录",
  },
  {
    href: "/write/issues",
    label: "期刊编纂与 EPUB",
    hint: "编排期刊合集、校验 ISBN/ISSN 并导出 EPUB 3.3 与印刷单行本",
  },
  {
    href: "/write/proofread",
    label: "修订校对台",
    hint: "段落/行内红线比对、双语体例检查与边注签发",
  },
  {
    href: "/write/newsletter",
    label: "通讯与排期",
    hint: "邮件通讯双轨渲染、投递健康监控与编辑日历导出",
  },
  {
    href: "/write/submissions",
    label: "投稿与双盲审稿",
    hint: "稿件脱敏盲审、多审稿人共识与连载发布规划",
  },
  {
    href: "/write/translate",
    label: "双语译校与引文工坊",
    hint: "中英平行对齐、TMX 导出、术语脚注审计与学术引文",
  },
  {
    href: "/write/overlap",
    label: "段落审阅",
    hint: "在备份中找出重复与近似的段落",
  },
  {
    href: "/write/terms",
    label: "术语审阅",
    hint: "核对偏好词与变体在各篇的分布",
  },
  {
    href: "/write/cadence",
    label: "标点与节奏",
    hint: "检查配对、隐形字符与停顿长度",
  },
  {
    href: "/write/parallel",
    label: "双语对照",
    hint: "对齐多语言或多修订版本的结构",
  },
  {
    href: "/write/collections",
    label: "文稿集合",
    hint: "检查、拆分与核对本机备份",
  },
  { href: "/write/merge", label: "三方合并", hint: "以共同基线核对两份改稿" },
  { href: "/write/vault", label: "加密备份", hint: "为备份做加密副本，或解密" },
] as const;
