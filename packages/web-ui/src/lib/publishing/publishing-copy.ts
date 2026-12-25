/**
 * Bilingual UI copy for the Issue & Anthology Curation Studio (`/write/issues`).
 * English copy contains zero Han characters; Chinese copy contains no stray
 * inline spaces around punctuation.
 */

import type { Locale } from "../content.ts";
import type { LiterarySectionKind } from "./issue-curation.ts";

export interface PublishingStudioCopy {
  readonly pageTitle: string;
  readonly kicker: string;
  readonly heading: string;
  readonly lead: string;
  readonly metadataSection: string;
  readonly titleLabel: string;
  readonly subtitleLabel: string;
  readonly volumeLabel: string;
  readonly issueLabel: string;
  readonly dateLabel: string;
  readonly issnLabel: string;
  readonly isbnLabel: string;
  readonly editorialNoteLabel: string;
  readonly colophonNoteLabel: string;
  readonly curationSection: string;
  readonly availableWorksHeading: string;
  readonly selectedWorksHeading: string;
  readonly addEntry: string;
  readonly removeEntry: string;
  readonly moveUp: string;
  readonly moveDown: string;
  readonly sectionLabel: string;
  readonly emptySelection: string;
  readonly auditSection: string;
  readonly readinessScoreLabel: string;
  readonly readyBadge: string;
  readonly blockedBadge: string;
  readonly totalEntriesLabel: string;
  readonly totalWordsLabel: string;
  readonly totalMinutesLabel: string;
  readonly contributorsLabel: string;
  readonly exportSection: string;
  readonly downloadEpub: string;
  readonly downloadPrintHtml: string;
  readonly downloadBibtex: string;
  readonly downloadColophonMd: string;
  readonly exportSuccessEpub: string;
  readonly exportSuccessPrint: string;
  readonly exportSuccessBibtex: string;
  readonly exportSuccessColophon: string;
  readonly loadingCatalogue: string;
  readonly loadError: string;
  readonly retry: string;
  readonly defaultEditorName: string;
  readonly defaultIssueTitle: string;
  readonly defaultPublisherName: string;
  readonly sectionNames: Record<LiterarySectionKind, string>;
}

const ZH_COPY: PublishingStudioCopy = {
  pageTitle: "辑刊与电子书工坊 — 无浪潮",
  kicker: "PUBLISHING · ISSUE STUDIO",
  heading: "辑刊编选与电子书工坊",
  lead: "将多篇已发表或待定稿作品编排为完整文学辑刊，实时核验书号与双语齐备度，并一键生成符合 EPUB 3.3 标准的电子书、印刷排版专号与 BibTeX 文献记录。",
  metadataSection: "卷期与出版信息",
  titleLabel: "辑刊名称",
  subtitleLabel: "副标题",
  volumeLabel: "卷号",
  issueLabel: "期号",
  dateLabel: "出版日期",
  issnLabel: "ISSN（可选）",
  isbnLabel: "ISBN（可选）",
  editorialNoteLabel: "卷首语",
  colophonNoteLabel: "版权页说明",
  curationSection: "篇目编选与栏目排序",
  availableWorksHeading: "可选作品目录",
  selectedWorksHeading: "本期收录篇目",
  addEntry: "收入本期",
  removeEntry: "移出",
  moveUp: "上移",
  moveDown: "下移",
  sectionLabel: "栏目",
  emptySelection: "尚未收录篇目。请从左侧目录挑选作品加入本期辑刊。",
  auditSection: "发刊质检与结构平衡",
  readinessScoreLabel: "出版就绪度",
  readyBadge: "可发刊",
  blockedBadge: "待补全",
  totalEntriesLabel: "收录篇数",
  totalWordsLabel: "总字数",
  totalMinutesLabel: "预计通读（分钟）",
  contributorsLabel: "作者与编者",
  exportSection: "多格式出版物导出",
  downloadEpub: "导出 EPUB 3.3 电子书",
  downloadPrintHtml: "导出印刷排版专号（HTML）",
  downloadBibtex: "导出 BibTeX 文献集",
  downloadColophonMd: "导出 Markdown 目录与版权页",
  exportSuccessEpub: "已生成 EPUB 3.3 电子书包裹。",
  exportSuccessPrint: "已生成印刷排版专号文档。",
  exportSuccessBibtex: "已生成 BibTeX 文献集。",
  exportSuccessColophon: "已生成 Markdown 目录与版权页。",
  loadingCatalogue: "正在载入作品目录……",
  loadError: "无法载入作品目录，请稍后重试。",
  retry: "重新载入",
  defaultEditorName: "无浪潮编辑部",
  defaultIssueTitle: "无浪潮文学辑刊",
  defaultPublisherName: "无浪潮文学社",
  sectionNames: {
    preface: "卷首语",
    essay: "散文与随笔",
    fiction: "小说",
    poetry: "诗歌",
    criticism: "文学批评",
    translation: "译介",
    interview: "访谈",
    dossier: "专题辑录",
  },
};

const EN_COPY: PublishingStudioCopy = {
  pageTitle: "Issue & EPUB Studio — No Wave",
  kicker: "PUBLISHING · ISSUE STUDIO",
  heading: "Issue Curation & EPUB Studio",
  lead: "Curate multi-piece literary issues and anthologies, validate ISBN/ISSN checksums and bilingual balance, and export standards-compliant EPUB 3.3 packages, print-ready monographs, and BibTeX records.",
  metadataSection: "Issue & Publication Metadata",
  titleLabel: "Issue Title",
  subtitleLabel: "Subtitle",
  volumeLabel: "Volume",
  issueLabel: "Issue",
  dateLabel: "Publication Date",
  issnLabel: "ISSN (optional)",
  isbnLabel: "ISBN (optional)",
  editorialNoteLabel: "Editorial Preface",
  colophonNoteLabel: "Colophon Note",
  curationSection: "Entry Curation & Section Ordering",
  availableWorksHeading: "Available Catalogue",
  selectedWorksHeading: "Selected Entries",
  addEntry: "Add to Issue",
  removeEntry: "Remove",
  moveUp: "Move up",
  moveDown: "Move down",
  sectionLabel: "Section",
  emptySelection:
    "No entries selected yet. Pick works from your catalogue to assemble this issue.",
  auditSection: "Pre-Publication Audit & Balance",
  readinessScoreLabel: "Readiness Score",
  readyBadge: "Ready to Publish",
  blockedBadge: "Needs Attention",
  totalEntriesLabel: "Entries",
  totalWordsLabel: "Total Words",
  totalMinutesLabel: "Est. Reading (min)",
  contributorsLabel: "Contributors",
  exportSection: "Multi-Format Edition Export",
  downloadEpub: "Export EPUB 3.3 (.epub)",
  downloadPrintHtml: "Export Print Monograph (.html)",
  downloadBibtex: "Export BibTeX (.bib)",
  downloadColophonMd: "Export Colophon & TOC (.md)",
  exportSuccessEpub: "Generated EPUB 3.3 archive.",
  exportSuccessPrint: "Generated print-ready monograph HTML.",
  exportSuccessBibtex: "Generated BibTeX bibliography.",
  exportSuccessColophon: "Generated Markdown colophon and TOC.",
  loadingCatalogue: "Loading authoring catalogue...",
  loadError: "Could not load your authoring catalogue.",
  retry: "Retry",
  defaultEditorName: "Editorial Desk",
  defaultIssueTitle: "No Wave Literary Issue",
  defaultPublisherName: "No Wave Press",
  sectionNames: {
    preface: "Preface",
    essay: "Essays",
    fiction: "Fiction",
    poetry: "Poetry",
    criticism: "Criticism",
    translation: "Translations",
    interview: "Interviews",
    dossier: "Dossier",
  },
};

export const PUBLISHING_STUDIO_COPY = ZH_COPY;

export function getPublishingStudioCopy(locale: Locale): PublishingStudioCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
