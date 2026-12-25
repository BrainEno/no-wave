/**
 * Bilingual UI copy for the Editorial Proofread & Redline Workbench (`/write/proofread`).
 */

import type { Locale } from "../content.ts";
import type { StylePresetId } from "./literary-style-linter.ts";
import type { MarginNoteCategory, MarginNoteStatus } from "./editorial-review-model.ts";

export interface EditorialWorkbenchCopy {
  readonly pageTitle: string;
  readonly kicker: string;
  readonly heading: string;
  readonly lead: string;
  readonly baseLabel: string;
  readonly revisedLabel: string;
  readonly presetLabel: string;
  readonly localeLabel: string;
  readonly runAutoFix: string;
  readonly exportRedline: string;
  readonly exportNotes: string;
  readonly diffSection: string;
  readonly linterSection: string;
  readonly notesSection: string;
  readonly similarityLabel: string;
  readonly charDeltaLabel: string;
  readonly styleScoreLabel: string;
  readonly noDiffChanges: string;
  readonly noLintIssues: string;
  readonly addNoteHeading: string;
  readonly quoteLabel: string;
  readonly commentLabel: string;
  readonly categoryLabel: string;
  readonly addNoteButton: string;
  readonly signOffReady: string;
  readonly signOffBlocked: string;
  readonly sampleBaseDraft: string;
  readonly sampleRevisedDraft: string;
  readonly defaultReviewerName: string;
  readonly presets: Record<StylePresetId, string>;
  readonly categories: Record<MarginNoteCategory, string>;
  readonly statuses: Record<MarginNoteStatus, string>;
}

const ZH_COPY: EditorialWorkbenchCopy = {
  pageTitle: "审校红线与文体体检 — 无浪潮",
  kicker: "EDITORIAL · PROOFREAD & REDLINE",
  heading: "审校红线与文体体检工坊",
  lead: "以中英混排词元级 Myers 算法比对两稿差异，按无浪潮文学规范检测标点、引号、层级与节奏，并记录可随改稿自动重锚的页边审校批注。",
  baseLabel: "基线原稿",
  revisedLabel: "修订新稿",
  presetLabel: "审校规范",
  localeLabel: "文稿语种",
  runAutoFix: "一键应用安全排版修复",
  exportRedline: "导出红线比对报告（MD）",
  exportNotes: "导出审校批注单（MD）",
  diffSection: "逐段与词元红线比对",
  linterSection: "文学排版与文体体检",
  notesSection: "页边审校批注与签发状态",
  similarityLabel: "两稿相似度",
  charDeltaLabel: "净字数变动",
  styleScoreLabel: "文体规范得分",
  noDiffChanges: "两份文稿完全一致，暂无差异。",
  noLintIssues: "未检出排版或文体规范问题。",
  addNoteHeading: "新增页边批注",
  quoteLabel: "摘录原句",
  commentLabel: "批注意见",
  categoryLabel: "问题类型",
  addNoteButton: "添加批注",
  signOffReady: "可签发",
  signOffBlocked: "存在阻塞项",
  sampleBaseDraft: "细雨落在旧码头的石阶上。\n\n未寄出的信件仍然折在铁抽屉里。",
  sampleRevisedDraft: "秋雨静静落在旧码头的石阶上。\n\n未寄出的信件仍然折在雪松抽屉里。",
  defaultReviewerName: "审校人",
  presets: {
    "nowave-literary": "无浪潮文学标准",
    "academic-essay": "学术与评论体",
    "poetry-verse": "诗歌分行体",
    "translation-strict": "译文严校模式",
  },
  categories: {
    typo: "错别字",
    style: "文体与节奏",
    "fact-check": "事实核查",
    structure: "结构调整",
    copyright: "引文与版权",
  },
  statuses: {
    open: "待处理",
    accepted: "已采纳",
    deferred: "暂缓",
    wontfix: "保留原样",
  },
};

const EN_COPY: EditorialWorkbenchCopy = {
  pageTitle: "Editorial Redline & Proofread Studio — No Wave",
  kicker: "EDITORIAL · PROOFREAD & REDLINE",
  heading: "Editorial Redline & Proofread Studio",
  lead: "Compare manuscript revisions with CJK- and Latin-aware Myers diffing, lint typography and prose cadence against house presets, and track anchored margin notes across edits.",
  baseLabel: "Baseline Manuscript",
  revisedLabel: "Revised Manuscript",
  presetLabel: "House Style Preset",
  localeLabel: "Manuscript Locale",
  runAutoFix: "Apply Safe Typography Fixes",
  exportRedline: "Export Redline Report (.md)",
  exportNotes: "Export Proofreading Sheet (.md)",
  diffSection: "Block & Inline Redline Diff",
  linterSection: "Literary Style & Typography Linter",
  notesSection: "Anchored Margin Notes & Sign-Off",
  similarityLabel: "Similarity",
  charDeltaLabel: "Net Character Delta",
  styleScoreLabel: "Style Score",
  noDiffChanges: "Both manuscripts are identical.",
  noLintIssues: "No typography or style issues detected.",
  addNoteHeading: "Add Margin Note",
  quoteLabel: "Quoted Passage",
  commentLabel: "Editorial Comment",
  categoryLabel: "Category",
  addNoteButton: "Add Note",
  signOffReady: "Ready for Sign-Off",
  signOffBlocked: "Blocking Notes Open",
  sampleBaseDraft: "Rain fell on the old pier.\n\nThe unsent letter remained folded inside the iron drawer.",
  sampleRevisedDraft: "Autumn rain fell gently on the old pier.\n\nThe unsent letter remained folded inside the cedar drawer.",
  defaultReviewerName: "Editor",
  presets: {
    "nowave-literary": "No Wave Literary Standard",
    "academic-essay": "Academic & Criticism",
    "poetry-verse": "Poetry & Verse",
    "translation-strict": "Strict Translation",
  },
  categories: {
    typo: "Typo",
    style: "Style & Cadence",
    "fact-check": "Fact-Check",
    structure: "Structure",
    copyright: "Citation & Rights",
  },
  statuses: {
    open: "Open",
    accepted: "Accepted",
    deferred: "Deferred",
    wontfix: "Keep Original",
  },
};

export const EDITORIAL_WORKBENCH_COPY = ZH_COPY;

export function getEditorialWorkbenchCopy(
  locale: Locale,
): EditorialWorkbenchCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
