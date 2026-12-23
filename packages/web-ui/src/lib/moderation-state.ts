import {
  MODERATION_MAX_NOTE_LENGTH,
  isModerationAppealOutcome,
  isModerationCaseStatus,
  isModerationDecisionAction,
  isModerationId,
  isModerationReasonCategory,
  isModerationReasonCode,
  isModerationTargetType,
  isRecord,
  type ModerationAppealOutcome,
  type ModerationCaseStatus,
  type ModerationDecisionAction,
  type ModerationReasonCategory,
  type ModerationReasonCode,
  type ModerationTargetType,
} from "@no-wave/web-http";
import type { PlagiarismClaimantRole } from "./moderation-copy.ts";

export type PlagiarismClaimDraft = {
  claimantRole: PlagiarismClaimantRole;
  originalWorkTitle: string;
  originalSource: string;
};

export type ParsedPlagiarismClaim = {
  claimantRole: PlagiarismClaimantRole;
  originalWorkTitle: string | null;
  originalSource: string | null;
  originalSourceIsUrl: boolean;
  detail: string | null;
};

const PLAGIARISM_BLOCK_OPEN = "[COPYRIGHT_CLAIM]";
const PLAGIARISM_BLOCK_CLOSE = "[/COPYRIGHT_CLAIM]";
const UNSAFE_URI_SCHEME_RE = /^\s*(javascript|data|vbscript|file):/i;
const URL_LIKE_PREFIX_RE = /^\s*https?:\/\//i;

function isPlagiarismClaimantRole(value: string): value is PlagiarismClaimantRole {
  return value === "author" || value === "authorized_agent" || value === "reader_tip";
}

const HEADER_LINE_RE = /^([a-z_]+):\s*(.+)$/;

export function isSafeExternalHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!URL_LIKE_PREFIX_RE.test(trimmed) || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function serializePlagiarismClaimNote(
  claim: PlagiarismClaimDraft,
  detailNote: string,
): string {
  const title = claim.originalWorkTitle.replace(/[\r\n]+/g, " ").trim();
  const source = claim.originalSource.replace(/[\r\n]+/g, " ").trim();
  const detail = detailNote.trim();

  const lines = [PLAGIARISM_BLOCK_OPEN, `claimant_role: ${claim.claimantRole}`];
  if (title.length > 0) lines.push(`original_work: ${title}`);
  if (source.length > 0) lines.push(`original_source: ${source}`);
  lines.push(PLAGIARISM_BLOCK_CLOSE);

  return detail.length > 0 ? `${lines.join("\n")}\n\n${detail}` : lines.join("\n");
}

export function serializeReportNote(input: {
  reason: ModerationReasonCode | null;
  note: string;
  plagiarismClaim?: PlagiarismClaimDraft;
}): string {
  if (input.reason === "copyright_or_privacy" && input.plagiarismClaim) {
    return serializePlagiarismClaimNote(input.plagiarismClaim, input.note);
  }
  return input.note.trim();
}

export function maxSupplementalReportNoteLength(input: {
  reason: ModerationReasonCode | null;
  plagiarismClaim?: PlagiarismClaimDraft;
}): number {
  if (input.reason !== "copyright_or_privacy" || !input.plagiarismClaim) {
    return MODERATION_MAX_NOTE_LENGTH;
  }
  const headerOnly = serializePlagiarismClaimNote(input.plagiarismClaim, "");
  // Non-empty detail text is appended after "\n\n".
  return Math.max(0, MODERATION_MAX_NOTE_LENGTH - (headerOnly.length + 2));
}

export function remainingReportNoteCharacters(input: {
  reason: ModerationReasonCode | null;
  note: string;
  plagiarismClaim?: PlagiarismClaimDraft;
}): number {
  return Math.max(0, MODERATION_MAX_NOTE_LENGTH - serializeReportNote(input).length);
}

export function composePlagiarismClaimNote(
  claim: PlagiarismClaimDraft,
  detailNote: string,
): ValidationResult<string> {
  if (!isPlagiarismClaimantRole(claim.claimantRole)) {
    return {
      ok: false,
      message: "无效的举报人身份，请重新选择。",
    };
  }
  const title = claim.originalWorkTitle.replace(/[\r\n]+/g, " ").trim();
  const source = claim.originalSource.replace(/[\r\n]+/g, " ").trim();
  const detail = detailNote.trim();

  if (UNSAFE_URI_SCHEME_RE.test(source)) {
    return {
      ok: false,
      message: "原作出处不支持该链接协议，请使用 http(s) 链接或纯文本出版出处。",
    };
  }
  if (URL_LIKE_PREFIX_RE.test(source) && !isSafeExternalHttpUrl(source)) {
    return {
      ok: false,
      message: "原作链接格式无效，请检查后重试。",
    };
  }
  if (title.length === 0 && source.length === 0 && detail.length === 0) {
    return {
      ok: false,
      message: "举报剽窃或侵犯著作权时，请至少填写原作出处、原作标题或侵权段落说明。",
    };
  }

  const composed = serializePlagiarismClaimNote(claim, detailNote);
  if (composed.length > MODERATION_MAX_NOTE_LENGTH) {
    return {
      ok: false,
      message: `著作权线索与补充说明合计不能超过 ${MODERATION_MAX_NOTE_LENGTH} 字。`,
    };
  }
  return { ok: true, value: composed };
}

export function parsePlagiarismClaimNote(note: string | null): ParsedPlagiarismClaim | null {
  if (!note) return null;
  const rawLines = note.replace(/\r\n/g, "\n").split("\n");
  if (rawLines[0] !== PLAGIARISM_BLOCK_OPEN) return null;

  const closeIndex = rawLines.indexOf(PLAGIARISM_BLOCK_CLOSE, 1);
  if (closeIndex < 2) return null;

  const headerLines = rawLines.slice(1, closeIndex);
  const seenKeys = new Set<string>();
  let claimantRole: PlagiarismClaimantRole | null = null;
  let originalWorkTitle: string | null = null;
  let originalSource: string | null = null;

  for (const rawLine of headerLines) {
    if (
      rawLine.length === 0 ||
      rawLine.includes(PLAGIARISM_BLOCK_OPEN) ||
      rawLine.includes(PLAGIARISM_BLOCK_CLOSE)
    ) {
      return null;
    }
    const match = HEADER_LINE_RE.exec(rawLine);
    if (!match) return null;
    const key = match[1]!;
    const val = match[2]!.trim();
    if (!val || seenKeys.has(key)) return null;
    seenKeys.add(key);

    if (key === "claimant_role") {
      if (!isPlagiarismClaimantRole(val)) return null;
      claimantRole = val;
    } else if (key === "original_work") {
      originalWorkTitle = val;
    } else if (key === "original_source") {
      originalSource = val;
    } else {
      return null;
    }
  }

  if (!claimantRole) return null;

  const remainderLines = rawLines.slice(closeIndex + 1);
  if (
    remainderLines.some((line) => {
      const trimmed = line.trim();
      return trimmed === PLAGIARISM_BLOCK_OPEN || trimmed === PLAGIARISM_BLOCK_CLOSE;
    })
  ) {
    return null;
  }

  const remainder = remainderLines.join("\n").trim();
  return {
    claimantRole,
    originalWorkTitle,
    originalSource,
    originalSourceIsUrl: originalSource ? isSafeExternalHttpUrl(originalSource) : false,
    detail: remainder.length > 0 ? remainder : null,
  };
}

export type ModerationReportReceipt = {
  id: string;
  caseId: string;
  targetType: ModerationTargetType;
  reason: ModerationReasonCode;
  reasonLabel: string;
  status: ModerationCaseStatus;
  createdAt: string;
};

export type ModerationDecisionNotice = {
  id: string;
  caseId: string;
  action: ModerationDecisionAction;
  reasonCategory: ModerationReasonCategory;
  reasonLabel: string;
  createdAt: string;
  noticeSentAt: string | null;
  appealDeadline: string | null;
  appealable: boolean;
};

export type ModerationAppealReceipt = {
  id: string;
  status: "pending" | "upheld" | "reversed";
  createdAt: string;
  resolvedAt?: string | null;
};

export type ModerationQueueItem = {
  id: string;
  status: ModerationCaseStatus;
  version: number;
  targetType: ModerationTargetType;
  targetId: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
};

export type ModerationCaseReportItem = {
  id: string;
  reason: ModerationReasonCode;
  note: string | null;
  evidence: unknown;
  createdAt: string;
};

export type ModerationCaseDetail = ModerationQueueItem & {
  reports: ModerationCaseReportItem[];
  decision: {
    id: string;
    action: ModerationDecisionAction;
    reasonCategory: ModerationReasonCategory;
    createdAt: string;
    noticeSentAt: string | null;
    appealDeadline: string | null;
  } | null;
  appeals: ModerationAppealReceipt[];
};

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

export function validateReportDraft(input: {
  targetType: ModerationTargetType;
  targetId: string;
  reason: ModerationReasonCode | null;
  note: string;
  plagiarismClaim?: PlagiarismClaimDraft;
}): ValidationResult<{
  targetType: ModerationTargetType;
  targetId: string;
  reason: ModerationReasonCode;
  note?: string;
}> {
  if (!isModerationTargetType(input.targetType)) {
    return { ok: false, message: "无效的举报目标类型。" };
  }
  if (!isModerationId(input.targetId)) {
    return { ok: false, message: "无效的举报目标编号。" };
  }
  if (!input.reason || !isModerationReasonCode(input.reason)) {
    return { ok: false, message: "请先选择一项举报原因。" };
  }
  if (input.reason === "copyright_or_privacy" && input.plagiarismClaim) {
    const composed = composePlagiarismClaimNote(input.plagiarismClaim, input.note);
    if (!composed.ok) return composed;
    return {
      ok: true,
      value: {
        targetType: input.targetType,
        targetId: input.targetId,
        reason: input.reason,
        note: composed.value,
      },
    };
  }
  const trimmedNote = input.note.trim();
  if (trimmedNote.length > MODERATION_MAX_NOTE_LENGTH) {
    return {
      ok: false,
      message: `补充说明不能超过 ${MODERATION_MAX_NOTE_LENGTH} 字。`,
    };
  }
  return {
    ok: true,
    value: {
      targetType: input.targetType,
      targetId: input.targetId,
      reason: input.reason,
      ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
    },
  };
}

export function summarizeAppealWindow(
  notice: Pick<ModerationDecisionNotice, "appealable" | "appealDeadline">,
  nowMs: number = Date.now(),
): { open: boolean; remainingDays: number } {
  if (!notice.appealable) return { open: false, remainingDays: 0 };
  if (!notice.appealDeadline) return { open: true, remainingDays: 30 };
  const deadlineMs = Date.parse(notice.appealDeadline);
  if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) {
    return { open: false, remainingDays: 0 };
  }
  const remainingDays = Math.max(
    1,
    Math.ceil((deadlineMs - nowMs) / (24 * 60 * 60 * 1000)),
  );
  return { open: true, remainingDays };
}

export function validateAppealDraft(input: {
  notice: ModerationDecisionNotice;
  note: string;
  nowMs?: number;
}): ValidationResult<{ decisionId: string; note?: string }> {
  const window = summarizeAppealWindow(input.notice, input.nowMs);
  if (!window.open) {
    return { ok: false, message: "该决定当前不可申诉或已超出申诉期限。" };
  }
  const trimmedNote = input.note.trim();
  if (trimmedNote.length > MODERATION_MAX_NOTE_LENGTH) {
    return {
      ok: false,
      message: `申诉说明不能超过 ${MODERATION_MAX_NOTE_LENGTH} 字。`,
    };
  }
  return {
    ok: true,
    value: {
      decisionId: input.notice.id,
      ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
    },
  };
}

export function validateAdminDecisionDraft(input: {
  caseDetail: Pick<ModerationCaseDetail, "id" | "status" | "version">;
  action: ModerationDecisionAction;
  reasonCategory: ModerationReasonCategory;
}): ValidationResult<{
  caseId: string;
  action: ModerationDecisionAction;
  reasonCategory: ModerationReasonCategory;
  expectedVersion: number;
}> {
  if (input.caseDetail.status !== "open") {
    return { ok: false, message: "仅处于待复核状态的案件可以记录初次决定。" };
  }
  if (!isModerationDecisionAction(input.action)) {
    return { ok: false, message: "无效的处理措施。" };
  }
  if (!isModerationReasonCategory(input.reasonCategory)) {
    return { ok: false, message: "无效的理由分类。" };
  }
  if (!Number.isSafeInteger(input.caseDetail.version) || input.caseDetail.version < 1) {
    return { ok: false, message: "案件版本号异常，请刷新队列后重试。" };
  }
  return {
    ok: true,
    value: {
      caseId: input.caseDetail.id,
      action: input.action,
      reasonCategory: input.reasonCategory,
      expectedVersion: input.caseDetail.version,
    },
  };
}

export function validateAdminAppealResolution(input: {
  appeal: ModerationAppealReceipt;
  outcome: ModerationAppealOutcome;
}): ValidationResult<{ appealId: string; outcome: ModerationAppealOutcome }> {
  if (input.appeal.status !== "pending") {
    return { ok: false, message: "该申诉已裁决，不可重复处理。" };
  }
  if (!isModerationAppealOutcome(input.outcome)) {
    return { ok: false, message: "无效的申诉裁决结果。" };
  }
  return {
    ok: true,
    value: {
      appealId: input.appeal.id,
      outcome: input.outcome,
    },
  };
}

export function createModerationIdempotencyKey(
  prefix: "report" | "appeal" | "decision" | "resolution",
  entropy: () => string = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
): string {
  return `nw-${prefix}-${entropy()}`;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asOptionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : null;
}

export function parseModerationReportReceipt(
  payload: unknown,
): ModerationReportReceipt | null {
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : payload;
  if (!isRecord(data)) return null;
  const id = asNonEmptyString(data.id);
  const caseId = asNonEmptyString(data.caseId);
  const targetType = data.targetType;
  const reason = data.reason;
  const reasonLabel = asNonEmptyString(data.reasonLabel) ?? String(reason ?? "");
  const status = data.status;
  const createdAt = asNonEmptyString(data.createdAt);
  if (
    !id ||
    !caseId ||
    !isModerationTargetType(targetType) ||
    !isModerationReasonCode(reason) ||
    !isModerationCaseStatus(status) ||
    !createdAt
  ) {
    return null;
  }
  return { id, caseId, targetType, reason, reasonLabel, status, createdAt };
}

export function parseModerationDecisionNotice(
  payload: unknown,
): ModerationDecisionNotice | null {
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : payload;
  if (!isRecord(data)) return null;
  const id = asNonEmptyString(data.id);
  const caseId = asNonEmptyString(data.caseId);
  const action = data.action;
  const reasonCategory = data.reasonCategory;
  const reasonLabel = asNonEmptyString(data.reasonLabel) ?? String(reasonCategory ?? "");
  const createdAt = asNonEmptyString(data.createdAt);
  if (
    !id ||
    !caseId ||
    !isModerationDecisionAction(action) ||
    !isModerationReasonCategory(reasonCategory) ||
    !createdAt ||
    typeof data.appealable !== "boolean"
  ) {
    return null;
  }
  return {
    id,
    caseId,
    action,
    reasonCategory,
    reasonLabel,
    createdAt,
    noticeSentAt: asOptionalString(data.noticeSentAt),
    appealDeadline: asOptionalString(data.appealDeadline),
    appealable: data.appealable,
  };
}

export function parseModerationQueuePage(
  payload: unknown,
): ModerationQueueItem[] | null {
  const rawList = isRecord(payload) && Array.isArray(payload.data) ? payload.data : payload;
  if (!Array.isArray(rawList)) return null;
  const items: ModerationQueueItem[] = [];
  for (const row of rawList) {
    if (!isRecord(row)) return null;
    const id = asNonEmptyString(row.id);
    const targetId = asNonEmptyString(row.targetId);
    const createdAt = asNonEmptyString(row.createdAt);
    const updatedAt = asNonEmptyString(row.updatedAt);
    if (
      !id ||
      !targetId ||
      !createdAt ||
      !updatedAt ||
      !isModerationCaseStatus(row.status) ||
      !isModerationTargetType(row.targetType) ||
      typeof row.version !== "number" ||
      !Number.isSafeInteger(row.version)
    ) {
      return null;
    }
    items.push({
      id,
      status: row.status,
      version: row.version,
      targetType: row.targetType,
      targetId,
      createdAt,
      updatedAt,
      closedAt: asOptionalString(row.closedAt),
    });
  }
  return items;
}

export function parseModerationCaseDetail(
  payload: unknown,
): ModerationCaseDetail | null {
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : payload;
  if (!isRecord(data)) return null;
  const baseList = parseModerationQueuePage([data]);
  if (!baseList || baseList.length !== 1) return null;
  const base = baseList[0]!;
  if (!Array.isArray(data.reports) || !Array.isArray(data.appeals)) return null;

  const reports: ModerationCaseReportItem[] = [];
  for (const r of data.reports) {
    if (!isRecord(r)) return null;
    const id = asNonEmptyString(r.id);
    const createdAt = asNonEmptyString(r.createdAt);
    if (!id || !createdAt || !isModerationReasonCode(r.reason)) return null;
    reports.push({
      id,
      reason: r.reason,
      note: asOptionalString(r.note),
      evidence: r.evidence ?? null,
      createdAt,
    });
  }

  let decision: ModerationCaseDetail["decision"] = null;
  if (data.decision !== null && data.decision !== undefined) {
    if (!isRecord(data.decision)) return null;
    const id = asNonEmptyString(data.decision.id);
    const createdAt = asNonEmptyString(data.decision.createdAt);
    if (
      !id ||
      !createdAt ||
      !isModerationDecisionAction(data.decision.action) ||
      !isModerationReasonCategory(data.decision.reasonCategory)
    ) {
      return null;
    }
    decision = {
      id,
      action: data.decision.action,
      reasonCategory: data.decision.reasonCategory,
      createdAt,
      noticeSentAt: asOptionalString(data.decision.noticeSentAt),
      appealDeadline: asOptionalString(data.decision.appealDeadline),
    };
  }

  const appeals: ModerationAppealReceipt[] = [];
  for (const a of data.appeals) {
    if (!isRecord(a)) return null;
    const id = asNonEmptyString(a.id);
    const createdAt = asNonEmptyString(a.createdAt);
    if (
      !id ||
      !createdAt ||
      (a.status !== "pending" && a.status !== "upheld" && a.status !== "reversed")
    ) {
      return null;
    }
    appeals.push({
      id,
      status: a.status,
      createdAt,
      resolvedAt: asOptionalString(a.resolvedAt),
    });
  }

  return { ...base, reports, decision, appeals };
}
