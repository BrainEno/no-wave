import {
  computeFingerprint,
  countLiteraryWords,
  createLocalStorageAdapter,
  escapeHtmlStrict,
  readJsonStorage,
  sanitizeStorageSegment,
  stripHtmlComments,
  writeJsonStorage,
  type CraftLocale,
  type StorageLike,
} from "./storage.ts";
import {
  getSubmissionCompilerCopy,
  type PreflightSeverity,
  type SubmissionFormat,
  type SubmissionStatus,
} from "./submission-compiler-copy.ts";

export interface SubmissionProfile {
  readonly title: string;
  readonly subtitle?: string;
  readonly authorLegalName: string;
  readonly penName?: string;
  readonly email: string;
  readonly location?: string;
  readonly genre?: string;
  readonly rightsStatement: string;
  readonly coverNote?: string;
  readonly bio?: string;
  readonly anonymousReview?: boolean;
  readonly minWords?: number | null;
  readonly maxWords?: number | null;
}

export interface PreflightIssue {
  readonly id: string;
  readonly severity: PreflightSeverity;
  readonly code:
    | "missing_title"
    | "missing_contact"
    | "empty_body"
    | "below_min_words"
    | "above_max_words"
    | "placeholder_found"
    | "missing_rights"
    | "unclosed_quotes"
    | "blind_review_active";
  readonly message: string;
}

export interface PreflightAuditResult {
  readonly ready: boolean;
  readonly score: number;
  readonly exactWordCount: number;
  readonly roundedWordCount: number;
  readonly contentFingerprint: string;
  readonly issues: readonly PreflightIssue[];
}

export interface CompiledSubmissionOutput {
  readonly format: SubmissionFormat;
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly preflight: PreflightAuditResult;
}

export interface SubmissionLogEntry {
  readonly id: string;
  readonly workKey: string;
  readonly workTitle: string;
  readonly journalName: string;
  readonly submittedAt: string;
  readonly status: SubmissionStatus;
  readonly simultaneousAllowed: boolean;
  readonly exclusivityDays: number | null;
  readonly responseAt: string | null;
  readonly notes: string;
  readonly fingerprintAtSubmission: string;
}

export interface SimultaneousConflict {
  readonly workKey: string;
  readonly entryIdA: string;
  readonly entryIdB: string;
  readonly journalA: string;
  readonly journalB: string;
  readonly message: string;
}

export interface SubmissionLogStats {
  readonly total: number;
  readonly active: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly acceptanceRate: number;
  readonly avgResponseDays: number | null;
}

const SUBMISSION_LOG_KEY = "nw-submissions-log-v1";
const PLACEHOLDER_RE = /\b(?:TODO|TBD|FIXME|XXX)\b|\[待补[^\]]*\]|\[待写[^\]]*\]|\?{3,}/g;
const ACTIVE_STATUSES = new Set<SubmissionStatus>(["submitted", "under_review", "shortlisted"]);

function roundWordCountShunn(exact: number): number {
  if (exact <= 0) return 0;
  if (exact < 100) return Math.ceil(exact / 10) * 10;
  return Math.round(exact / 100) * 100;
}

function splitManuscriptBlocks(markdown: string): Array<
  | { readonly type: "heading"; readonly level: number; readonly text: string }
  | { readonly type: "break" }
  | { readonly type: "paragraph"; readonly text: string }
> {
  const normalized = stripHtmlComments(markdown.replace(/\r\n?/g, "\n"));
  const rawBlocks = normalized
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);

  return rawBlocks.map((block) => {
    if (/^(?:\*{3,}|-{3,}|_{3,}|—{2,}|#{1}\s*$|§)$/.test(block)) {
      return { type: "break" as const };
    }
    const headingMatch = block.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      return {
        type: "heading" as const,
        level: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
      };
    }
    const cleanText = block
      .replace(/\n+/g, " ")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1");
    return { type: "paragraph" as const, text: cleanText };
  });
}

function hasUnclosedQuotes(text: string): boolean {
  const cnOpen = (text.match(/“/g) ?? []).length;
  const cnClose = (text.match(/”/g) ?? []).length;
  const jpOpen = (text.match(/「/g) ?? []).length;
  const jpClose = (text.match(/」/g) ?? []).length;
  const straight = (text.match(/"/g) ?? []).length;
  return cnOpen !== cnClose || jpOpen !== jpClose || straight % 2 !== 0;
}

/**
 * Audits a manuscript and submission profile against literary journal preflight rules.
 */
export function auditSubmissionPreflight(
  markdown: string,
  profile: SubmissionProfile,
  locale: CraftLocale = "zh-CN",
): PreflightAuditResult {
  const copy = getSubmissionCompilerCopy(locale);
  const issues: PreflightIssue[] = [];
  const exactWordCount = countLiteraryWords(markdown);
  const roundedWordCount = roundWordCountShunn(exactWordCount);
  const contentFingerprint = computeFingerprint(markdown);
  let seq = 0;

  const push = (
    severity: PreflightSeverity,
    code: PreflightIssue["code"],
    message: string,
  ) => {
    seq += 1;
    issues.push({ id: `preflight-${seq}`, severity, code, message });
  };

  if (!profile.title.trim()) {
    push("error", "missing_title", copy.preflightMessages.missingTitle);
  }
  if (exactWordCount === 0) {
    push("error", "empty_body", copy.preflightMessages.emptyBody);
  }
  if (profile.anonymousReview) {
    push("info", "blind_review_active", copy.preflightMessages.blindReviewNotice);
  } else if (!profile.authorLegalName.trim() || !profile.email.trim()) {
    push("error", "missing_contact", copy.preflightMessages.missingAuthorContact);
  }

  if (typeof profile.minWords === "number" && profile.minWords > 0 && exactWordCount < profile.minWords) {
    push(
      "warning",
      "below_min_words",
      copy.preflightMessages.belowMinWords(exactWordCount, profile.minWords),
    );
  }
  if (typeof profile.maxWords === "number" && profile.maxWords > 0 && exactWordCount > profile.maxWords) {
    push(
      "error",
      "above_max_words",
      copy.preflightMessages.aboveMaxWords(exactWordCount, profile.maxWords),
    );
  }

  const placeholderMatches = markdown.match(PLACEHOLDER_RE);
  if (placeholderMatches && placeholderMatches.length > 0) {
    const uniqueSamples = [...new Set(placeholderMatches)].slice(0, 5).join(", ");
    push(
      "error",
      "placeholder_found",
      copy.preflightMessages.unresolvedPlaceholders(uniqueSamples),
    );
  }

  if (!profile.rightsStatement.trim()) {
    push("warning", "missing_rights", copy.preflightMessages.missingRights);
  }
  if (hasUnclosedQuotes(markdown)) {
    push("warning", "unclosed_quotes", copy.preflightMessages.unclosedQuotes);
  }

  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  const score = Math.max(0, Math.min(100, 100 - errors * 25 - warnings * 10));

  return {
    ready: errors === 0,
    score,
    exactWordCount,
    roundedWordCount,
    contentFingerprint,
    issues,
  };
}

/**
 * Compiles a William Shunn Standard Manuscript Format HTML5/Print document.
 */
export function compileShunnManuscriptHtml(
  markdown: string,
  profile: SubmissionProfile,
  locale: CraftLocale = "en",
): string {
  const copy = getSubmissionCompilerCopy(locale);
  const exactWords = countLiteraryWords(markdown);
  const roundedWords = roundWordCountShunn(exactWords);
  const blocks = splitManuscriptBlocks(markdown);

  const safeTitle = escapeHtmlStrict(profile.title.trim() || "Untitled Manuscript");
  const safeSubtitle = profile.subtitle?.trim() ? escapeHtmlStrict(profile.subtitle.trim()) : "";
  const byline = profile.anonymousReview
    ? escapeHtmlStrict(copy.blindReviewAuthorLabel)
    : escapeHtmlStrict((profile.penName || profile.authorLegalName || "Author").trim());
  const surnameToken = profile.anonymousReview
    ? "BLIND"
    : escapeHtmlStrict(
        (profile.authorLegalName || profile.penName || "AUTHOR")
          .trim()
          .split(/\s+/)
          .pop()!
          .toUpperCase(),
      );
  const shortTitle = escapeHtmlStrict(
    (profile.title.trim() || "UNTITLED").split(/\s+/).slice(0, 3).join(" ").toUpperCase(),
  );

  const contactBlock = profile.anonymousReview
    ? `<div>${escapeHtmlStrict(copy.blindReviewAuthorLabel)}</div>`
    : [
        profile.authorLegalName.trim() ? `<div>${escapeHtmlStrict(profile.authorLegalName.trim())}</div>` : "",
        profile.location?.trim() ? `<div>${escapeHtmlStrict(profile.location.trim())}</div>` : "",
        profile.email.trim() ? `<div>${escapeHtmlStrict(profile.email.trim())}</div>` : "",
      ]
        .filter(Boolean)
        .join("\n      ");

  const bodyHtml = blocks
    .map((block) => {
      if (block.type === "break") {
        return `    <p class="scene-break">#</p>`;
      }
      if (block.type === "heading") {
        return `    <h2 class="chapter-heading">${escapeHtmlStrict(block.text)}</h2>`;
      }
      return `    <p class="body-para">${escapeHtmlStrict(block.text)}</p>`;
    })
    .join("\n");

  const rightsBlock = profile.rightsStatement.trim()
    ? `<div>${escapeHtmlStrict(profile.rightsStatement.trim())}</div>`
    : "";

  return `<!DOCTYPE html>
<html lang="${locale === "en" ? "en" : "zh-CN"}">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    @page {
      size: letter;
      margin: 1in;
      @top-right {
        content: "${surnameToken} / ${shortTitle} / " counter(page);
        font-family: "Courier New", Courier, monospace;
        font-size: 10pt;
      }
    }
    @page :first {
      @top-right { content: none; }
    }
    body {
      font-family: "Courier New", Courier, monospace;
      font-size: 12pt;
      line-height: 2;
      color: #111111;
      background: #ffffff;
      max-width: 6.5in;
      margin: 0 auto;
      padding: 0.5in 0;
    }
    .header-grid {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      line-height: 1.35;
      margin-bottom: 1.8in;
      font-size: 11pt;
    }
    .header-right { text-align: right; }
    .title-block {
      text-align: center;
      margin-bottom: 0.6in;
    }
    .title-block h1 {
      font-size: 13pt;
      font-weight: 700;
      text-transform: uppercase;
      margin: 0 0 0.25rem;
    }
    .subtitle { font-style: italic; margin: 0 0 0.5rem; }
    .byline { margin: 0; }
    .chapter-heading {
      text-align: center;
      font-size: 12pt;
      font-weight: 700;
      margin: 2em 0 1em;
    }
    .body-para {
      text-indent: 0.5in;
      margin: 0;
      text-align: left;
    }
    .scene-break {
      text-align: center;
      text-indent: 0;
      margin: 1.5em 0;
      font-weight: 700;
    }
    .end-marker {
      text-align: center;
      margin-top: 2.5em;
      letter-spacing: 0.15em;
    }
  </style>
</head>
<body>
  <header class="header-grid">
    <div class="header-left">
      ${contactBlock}
    </div>
    <div class="header-right">
      <div>${escapeHtmlStrict(copy.wordCountApprox(roundedWords))}</div>
      ${rightsBlock}
    </div>
  </header>
  <section class="title-block">
    <h1>${safeTitle}</h1>
    ${safeSubtitle ? `<p class="subtitle">${safeSubtitle}</p>` : ""}
    <p class="byline">by ${byline}</p>
  </section>
  <main>
${bodyHtml}
    <p class="end-marker">${escapeHtmlStrict(copy.endMarkerShunn)}</p>
  </main>
</body>
</html>`;
}

/**
 * Compiles a Chinese Literary Journal Manuscript Sheet HTML5/Print document.
 */
export function compileCjkJournalManuscriptHtml(
  markdown: string,
  profile: SubmissionProfile,
  locale: CraftLocale = "zh-CN",
): string {
  const copy = getSubmissionCompilerCopy(locale);
  const exactWords = countLiteraryWords(markdown);
  const blocks = splitManuscriptBlocks(markdown);

  const safeTitle = escapeHtmlStrict(profile.title.trim() || "无题");
  const safeSubtitle = profile.subtitle?.trim() ? escapeHtmlStrict(profile.subtitle.trim()) : "";
  const displayAuthor = profile.anonymousReview
    ? escapeHtmlStrict(copy.blindReviewAuthorLabel)
    : escapeHtmlStrict((profile.penName || profile.authorLegalName || "佚名").trim());
  const genreLine = profile.genre?.trim() ? escapeHtmlStrict(profile.genre.trim()) : "";

  const bodyHtml = blocks
    .map((block) => {
      if (block.type === "break") {
        return `    <p class="scene-break">＊　＊　＊</p>`;
      }
      if (block.type === "heading") {
        return `    <h2 class="section-heading">${escapeHtmlStrict(block.text)}</h2>`;
      }
      return `    <p class="cjk-para">${escapeHtmlStrict(block.text)}</p>`;
    })
    .join("\n");

  const colophonParts: string[] = [];
  if (!profile.anonymousReview) {
    if (profile.authorLegalName.trim()) {
      colophonParts.push(`<div>真实姓名：${escapeHtmlStrict(profile.authorLegalName.trim())}</div>`);
    }
    if (profile.email.trim()) {
      colophonParts.push(`<div>联系邮箱：${escapeHtmlStrict(profile.email.trim())}</div>`);
    }
    if (profile.location?.trim()) {
      colophonParts.push(`<div>常驻城市：${escapeHtmlStrict(profile.location.trim())}</div>`);
    }
    if (profile.bio?.trim()) {
      colophonParts.push(`<div>${escapeHtmlStrict(copy.bioHeading)}：${escapeHtmlStrict(profile.bio.trim())}</div>`);
    }
  }
  if (profile.rightsStatement.trim()) {
    colophonParts.push(
      `<div>${escapeHtmlStrict(copy.rightsHeading)}：${escapeHtmlStrict(profile.rightsStatement.trim())}</div>`,
    );
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    @page {
      size: A4;
      margin: 25mm 24mm;
    }
    body {
      font-family: "Songti SC", "Noto Serif CJK SC", "SimSun", Georgia, serif;
      font-size: 11.5pt;
      line-height: 1.95;
      color: #161514;
      background: #ffffff;
      max-width: 162mm;
      margin: 0 auto;
      padding: 12mm 0;
    }
    .masthead {
      border-bottom: 1px solid #d5cfc7;
      padding-bottom: 14pt;
      margin-bottom: 24pt;
      text-align: center;
    }
    .masthead h1 {
      font-size: 18pt;
      font-weight: 600;
      letter-spacing: 0.08em;
      margin: 0 0 6pt;
    }
    .subtitle { font-size: 11pt; color: #55514b; margin: 0 0 8pt; }
    .meta-row {
      font-size: 9.5pt;
      color: #55514b;
      display: flex;
      justify-content: center;
      gap: 14pt;
      flex-wrap: wrap;
    }
    .section-heading {
      font-size: 13pt;
      font-weight: 600;
      text-align: center;
      margin: 22pt 0 12pt;
      letter-spacing: 0.06em;
    }
    .cjk-para {
      text-indent: 2em;
      text-align: justify;
      margin: 0 0 6pt;
    }
    .scene-break {
      text-align: center;
      text-indent: 0;
      margin: 18pt 0;
      color: #6b655e;
    }
    .end-marker {
      text-align: center;
      margin: 28pt 0 20pt;
      font-size: 10pt;
      letter-spacing: 0.2em;
      color: #55514b;
    }
    .colophon {
      border-top: 1px solid #d5cfc7;
      padding-top: 12pt;
      font-size: 9.5pt;
      line-height: 1.7;
      color: #4a4640;
    }
  </style>
</head>
<body>
  <header class="masthead">
    <h1>${safeTitle}</h1>
    ${safeSubtitle ? `<p class="subtitle">${safeSubtitle}</p>` : ""}
    <div class="meta-row">
      <span>${displayAuthor}</span>
      ${genreLine ? `<span>${genreLine}</span>` : ""}
      <span>${exactWords} 字</span>
    </div>
  </header>
  <main>
${bodyHtml}
    <p class="end-marker">${escapeHtmlStrict(copy.endMarkerCjk)}</p>
  </main>
  ${colophonParts.length > 0 ? `<footer class="colophon">\n    ${colophonParts.join("\n    ")}\n  </footer>` : ""}
</body>
</html>`;
}

/**
 * Compiles a clean Markdown submission package (metadata header + cover letter + manuscript + bio).
 */
export function compileCleanMarkdownBundle(
  markdown: string,
  profile: SubmissionProfile,
  locale: CraftLocale = "zh-CN",
): string {
  const copy = getSubmissionCompilerCopy(locale);
  const exactWords = countLiteraryWords(markdown);
  const fingerprint = computeFingerprint(markdown);
  const authorLine = profile.anonymousReview
    ? copy.blindReviewAuthorLabel
    : (profile.penName || profile.authorLegalName || "").trim();

  const lines: string[] = [
    "---",
    `title: ${JSON.stringify(profile.title)}`,
    ...(profile.subtitle?.trim() ? [`subtitle: ${JSON.stringify(profile.subtitle.trim())}`] : []),
    `author: ${JSON.stringify(authorLine)}`,
    ...(!profile.anonymousReview && profile.email.trim() ? [`email: ${JSON.stringify(profile.email.trim())}`] : []),
    ...(profile.genre?.trim() ? [`genre: ${JSON.stringify(profile.genre.trim())}`] : []),
    `words: ${exactWords}`,
    `fingerprint: ${JSON.stringify(fingerprint)}`,
    `blind_review: ${Boolean(profile.anonymousReview)}`,
    ...(profile.rightsStatement.trim()
      ? [`rights: ${JSON.stringify(profile.rightsStatement.trim())}`]
      : []),
    "---",
    "",
  ];

  if (!profile.anonymousReview && profile.coverNote?.trim()) {
    lines.push(`## ${copy.coverLetterHeading}`, "", profile.coverNote.trim(), "");
  }

  lines.push(`# ${profile.title.trim() || "Untitled"}`, "", markdown.replace(/\r\n?/g, "\n").trim(), "");

  if (!profile.anonymousReview && profile.bio?.trim()) {
    lines.push(`## ${copy.bioHeading}`, "", profile.bio.trim(), "");
  }

  return lines.join("\n");
}

/**
 * Unified compiler entry point returning content, filename, MIME type, and preflight audit.
 */
export function compileSubmissionBundle(
  markdown: string,
  profile: SubmissionProfile,
  format: SubmissionFormat,
  locale: CraftLocale = "zh-CN",
): CompiledSubmissionOutput {
  const preflight = auditSubmissionPreflight(markdown, profile, locale);
  const slug = sanitizeStorageSegment(profile.title || "manuscript");

  if (format === "shunn_html") {
    return {
      format,
      filename: `${slug}-shunn-manuscript.html`,
      mimeType: "text/html;charset=utf-8",
      content: compileShunnManuscriptHtml(markdown, profile, locale),
      preflight,
    };
  }
  if (format === "cjk_journal_html") {
    return {
      format,
      filename: `${slug}-cjk-journal.html`,
      mimeType: "text/html;charset=utf-8",
      content: compileCjkJournalManuscriptHtml(markdown, profile, locale),
      preflight,
    };
  }
  return {
    format,
    filename: `${slug}-submission-bundle.md`,
    mimeType: "text/markdown;charset=utf-8",
    content: compileCleanMarkdownBundle(markdown, profile, locale),
    preflight,
  };
}

export function loadSubmissionLog(
  storage: StorageLike | null = createLocalStorageAdapter(),
): SubmissionLogEntry[] {
  const saved = readJsonStorage<SubmissionLogEntry[]>(storage, SUBMISSION_LOG_KEY);
  if (!Array.isArray(saved)) return [];
  return saved.filter((item) => item && typeof item.id === "string" && typeof item.journalName === "string");
}

export function saveSubmissionLog(
  entries: readonly SubmissionLogEntry[],
  storage: StorageLike | null = createLocalStorageAdapter(),
): boolean {
  return writeJsonStorage(storage, SUBMISSION_LOG_KEY, entries);
}

export function addSubmissionEntry(
  entries: readonly SubmissionLogEntry[],
  input: Omit<SubmissionLogEntry, "id">,
): { readonly entries: SubmissionLogEntry[]; readonly entry: SubmissionLogEntry } {
  const entry: SubmissionLogEntry = {
    ...input,
    id: `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    workKey: sanitizeStorageSegment(input.workKey || input.workTitle),
    journalName: input.journalName.trim(),
    notes: input.notes.trim(),
  };
  return { entries: [entry, ...entries], entry };
}

export function updateSubmissionEntry(
  entries: readonly SubmissionLogEntry[],
  entryId: string,
  patch: Partial<Omit<SubmissionLogEntry, "id">>,
): SubmissionLogEntry[] {
  return entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e));
}

export function deleteSubmissionEntry(
  entries: readonly SubmissionLogEntry[],
  entryId: string,
): SubmissionLogEntry[] {
  return entries.filter((e) => e.id !== entryId);
}

/**
 * Detects simultaneous submission policy conflicts across active submissions for the same work.
 */
export function detectSimultaneousConflicts(
  entries: readonly SubmissionLogEntry[],
  workKey?: string,
  locale: CraftLocale = "zh-CN",
): SimultaneousConflict[] {
  const copy = getSubmissionCompilerCopy(locale);
  const active = entries.filter(
    (e) =>
      ACTIVE_STATUSES.has(e.status) &&
      (!workKey || e.workKey === sanitizeStorageSegment(workKey)),
  );

  const byWork = new Map<string, SubmissionLogEntry[]>();
  for (const e of active) {
    const list = byWork.get(e.workKey) ?? [];
    list.push(e);
    byWork.set(e.workKey, list);
  }

  const conflicts: SimultaneousConflict[] = [];
  for (const [wk, list] of byWork.entries()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]!;
        const b = list[j]!;
        if (!a.simultaneousAllowed || !b.simultaneousAllowed) {
          const strictEntry = !a.simultaneousAllowed ? a : b;
          const otherEntry = strictEntry === a ? b : a;
          conflicts.push({
            workKey: wk,
            entryIdA: strictEntry.id,
            entryIdB: otherEntry.id,
            journalA: strictEntry.journalName,
            journalB: otherEntry.journalName,
            message: copy.conflictMessage(strictEntry.journalName, otherEntry.journalName),
          });
        }
      }
    }
  }

  return conflicts;
}

export function computeSubmissionStats(entries: readonly SubmissionLogEntry[]): SubmissionLogStats {
  const total = entries.length;
  const active = entries.filter((e) => ACTIVE_STATUSES.has(e.status)).length;
  const accepted = entries.filter((e) => e.status === "accepted").length;
  const rejected = entries.filter((e) => e.status === "rejected").length;
  const decided = accepted + rejected;
  const acceptanceRate = decided > 0 ? Number(((accepted / decided) * 100).toFixed(1)) : 0;

  const responseDurations: number[] = [];
  for (const e of entries) {
    if (!e.responseAt) continue;
    const startMs = Date.parse(e.submittedAt);
    const endMs = Date.parse(e.responseAt);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
      responseDurations.push((endMs - startMs) / (1000 * 60 * 60 * 24));
    }
  }
  const avgResponseDays =
    responseDurations.length > 0
      ? Number(
          (
            responseDurations.reduce((sum, d) => sum + d, 0) / responseDurations.length
          ).toFixed(1),
        )
      : null;

  return {
    total,
    active,
    accepted,
    rejected,
    acceptanceRate,
    avgResponseDays,
  };
}

function escapeCsvCell(value: string): string {
  const safe = value.replace(/"/g, '""');
  return /[",\r\n]/.test(safe) ? `"${safe}"` : safe;
}

export function exportSubmissionLogCsv(entries: readonly SubmissionLogEntry[]): string {
  const header = [
    "work_title",
    "journal_name",
    "status",
    "submitted_at",
    "response_at",
    "simultaneous_allowed",
    "exclusivity_days",
    "fingerprint",
    "notes",
  ].join(",");

  const rows = entries.map((e) =>
    [
      escapeCsvCell(e.workTitle),
      escapeCsvCell(e.journalName),
      escapeCsvCell(e.status),
      escapeCsvCell(e.submittedAt),
      escapeCsvCell(e.responseAt ?? ""),
      String(e.simultaneousAllowed),
      e.exclusivityDays !== null ? String(e.exclusivityDays) : "",
      escapeCsvCell(e.fingerprintAtSubmission),
      escapeCsvCell(e.notes),
    ].join(","),
  );

  return [header, ...rows].join("\n");
}
