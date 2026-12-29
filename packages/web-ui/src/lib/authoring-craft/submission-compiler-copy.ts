import type { CraftLocale } from "./storage.ts";

export type SubmissionFormat = "shunn_html" | "cjk_journal_html" | "clean_markdown";

export type SubmissionStatus =
  | "drafting"
  | "submitted"
  | "under_review"
  | "shortlisted"
  | "accepted"
  | "rejected"
  | "withdrawn";

export type PreflightSeverity = "error" | "warning" | "info";

export interface SubmissionCompilerCopy {
  readonly formatLabels: Record<SubmissionFormat, string>;
  readonly statusLabels: Record<SubmissionStatus, string>;
  readonly rightsPresets: readonly string[];
  readonly blindReviewAuthorLabel: string;
  readonly wordCountApprox: (rounded: number) => string;
  readonly endMarkerShunn: string;
  readonly endMarkerCjk: string;
  readonly coverLetterHeading: string;
  readonly bioHeading: string;
  readonly rightsHeading: string;
  readonly preflightMessages: {
    readonly missingTitle: string;
    readonly missingAuthorContact: string;
    readonly emptyBody: string;
    readonly belowMinWords: (actual: number, min: number) => string;
    readonly aboveMaxWords: (actual: number, max: number) => string;
    readonly unresolvedPlaceholders: (samples: string) => string;
    readonly missingRights: string;
    readonly unclosedQuotes: string;
    readonly blindReviewNotice: string;
  };
  readonly conflictMessage: (journalA: string, journalB: string) => string;
}

const ZH_COPY: SubmissionCompilerCopy = {
  formatLabels: {
    shunn_html: "Shunn 国际标准投稿稿 (HTML/打印 PDF)",
    cjk_journal_html: "华语文学期刊审稿排版稿 (HTML/打印 PDF)",
    clean_markdown: "纯净 Markdown 投稿包 (含附信与作者简介)",
  },
  statusLabels: {
    drafting: "筹备中",
    submitted: "已投出",
    under_review: "审稿中",
    shortlisted: "入围/复审",
    accepted: "已录用",
    rejected: "退稿",
    withdrawn: "已撤稿",
  },
  rightsPresets: [
    "授予首次中文纸质/数字首发权，作者保留其余全部著作权。",
    "仅限本期审稿使用，未经作者书面许可不得转载或用于模型训练。",
    "First Serial Rights (English) — All other rights retained by author.",
  ],
  blindReviewAuthorLabel: "匿名盲审稿（已隐藏作者姓名与联系方式）",
  wordCountApprox: (rounded) => `约 ${rounded} 字`,
  endMarkerShunn: "###",
  endMarkerCjk: "— 全文完 —",
  coverLetterHeading: "投稿附信",
  bioHeading: "作者简介",
  rightsHeading: "权利声明",
  preflightMessages: {
    missingTitle: "缺少作品标题，期刊编辑部无法归档来稿。",
    missingAuthorContact: "非盲审模式下缺少作者署名或联系邮箱。",
    emptyBody: "正文为空，无法编译投稿稿本。",
    belowMinWords: (actual, min) => `当前字数为 ${actual}，低于目标期刊下限 ${min}。`,
    aboveMaxWords: (actual, max) => `当前字数为 ${actual}，超出目标期刊上限 ${max}。`,
    unresolvedPlaceholders: (samples) => `正文中仍残留未清理的草稿占位符：${samples}。`,
    missingRights: "尚未填写权利声明，建议注明首发权与授权范围。",
    unclosedQuotes: "检测到可能未成对闭合的引号，建议终校核对。",
    blindReviewNotice: "已启用匿名盲审模式：导出稿本将自动剥离作者姓名、邮箱与简介。",
  },
  conflictMessage: (a, b) =>
    `一稿多投冲突：「${a}」不允许同时投稿，但该作品当前仍在「${b}」处于在审状态。`,
};

const EN_COPY: SubmissionCompilerCopy = {
  formatLabels: {
    shunn_html: "Shunn Standard Manuscript Format (HTML / Print PDF)",
    cjk_journal_html: "CJK Literary Journal Manuscript Sheet (HTML / Print PDF)",
    clean_markdown: "Clean Markdown Submission Bundle (Cover + Bio)",
  },
  statusLabels: {
    drafting: "Drafting",
    submitted: "Submitted",
    under_review: "Under Review",
    shortlisted: "Shortlisted",
    accepted: "Accepted",
    rejected: "Rejected",
    withdrawn: "Withdrawn",
  },
  rightsPresets: [
    "First Serial Rights — All other rights retained by the author.",
    "First North American Serial Rights (FNASR) — Author retains book & translation rights.",
    "Reading copy only; no reproduction or AI training without written consent.",
  ],
  blindReviewAuthorLabel: "Anonymous Blind-Review Manuscript (PII stripped)",
  wordCountApprox: (rounded) => `Approx. ${rounded} words`,
  endMarkerShunn: "###",
  endMarkerCjk: "— END —",
  coverLetterHeading: "Cover Letter",
  bioHeading: "Author Bio",
  rightsHeading: "Rights Statement",
  preflightMessages: {
    missingTitle: "Manuscript title is missing.",
    missingAuthorContact: "Author name or contact email is missing (required for non-blind submissions).",
    emptyBody: "Manuscript body is empty.",
    belowMinWords: (actual, min) => `Word count (${actual}) is below the journal minimum (${min}).`,
    aboveMaxWords: (actual, max) => `Word count (${actual}) exceeds the journal maximum (${max}).`,
    unresolvedPlaceholders: (samples) => `Unresolved draft placeholders remain in text: ${samples}.`,
    missingRights: "Rights statement is blank; specify serial or print rights clearly.",
    unclosedQuotes: "Detected potentially unclosed quotation marks; verify before sending.",
    blindReviewNotice: "Blind-review mode enabled: author name, email, and bio are stripped from output.",
  },
  conflictMessage: (a, b) =>
    `Simultaneous submission conflict: "${a}" forbids simultaneous submissions while "${b}" is still active.`,
};

export function getSubmissionCompilerCopy(locale: CraftLocale): SubmissionCompilerCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
