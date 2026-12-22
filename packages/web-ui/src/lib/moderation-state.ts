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
