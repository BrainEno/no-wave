import assert from "node:assert/strict";
import test from "node:test";

import {
  MODERATION_CASE_STATUSES,
  MODERATION_DECISION_ACTIONS,
  MODERATION_MAX_NOTE_LENGTH,
  MODERATION_REASON_CATEGORIES,
  MODERATION_REASON_CODES,
  MODERATION_TARGET_TYPES,
} from "@no-wave/web-http";
import { getModerationCopy, isUrgentSafetyReason } from "./moderation-copy.ts";
import {
  createModerationIdempotencyKey,
  parseModerationCaseDetail,
  parseModerationDecisionNotice,
  parseModerationQueuePage,
  parseModerationReportReceipt,
  summarizeAppealWindow,
  validateAdminAppealResolution,
  validateAdminDecisionDraft,
  validateAppealDraft,
  validateReportDraft,
  type ModerationDecisionNotice,
} from "./moderation-state.ts";

test("bilingual moderation copy covers every closed reason code, category, status, and non-emergency notice", () => {
  for (const locale of ["zh-CN", "en"] as const) {
    const copy = getModerationCopy(locale);
    assert.ok(copy.nonEmergencyBanner.length > 20);
    assert.ok(copy.urgentSafetyBanner.length > 20);
    assert.deepEqual(
      copy.reasons.map((r) => r.code),
      [...MODERATION_REASON_CODES],
    );
    for (const reason of copy.reasons) {
      assert.ok(reason.label.trim().length > 0);
      assert.ok(reason.description.trim().length > 0);
    }
    for (const target of MODERATION_TARGET_TYPES) {
      assert.ok(copy.targetTypes[target].trim().length > 0);
    }
    for (const status of MODERATION_CASE_STATUSES) {
      assert.ok(copy.caseStatuses[status].trim().length > 0);
    }
    for (const action of MODERATION_DECISION_ACTIONS) {
      assert.ok(copy.decisionActions[action].trim().length > 0);
    }
    for (const category of MODERATION_REASON_CATEGORIES) {
      assert.ok(copy.reasonCategories[category].trim().length > 0);
    }
  }

  assert.equal(isUrgentSafetyReason("self_harm"), true);
  assert.equal(isUrgentSafetyReason("violence"), true);
  assert.equal(isUrgentSafetyReason("spam"), false);
  assert.equal(isUrgentSafetyReason(null), false);
});

test("validateReportDraft rejects missing reason, invalid IDs, and oversized notes", () => {
  assert.equal(
    validateReportDraft({
      targetType: "article",
      targetId: "art_1",
      reason: null,
      note: "",
    }).ok,
    false,
  );
  assert.equal(
    validateReportDraft({
      targetType: "article",
      targetId: "../bad",
      reason: "spam",
      note: "",
    }).ok,
    false,
  );
  assert.equal(
    validateReportDraft({
      targetType: "comment",
      targetId: "cmt_9",
      reason: "harassment",
      note: "x".repeat(MODERATION_MAX_NOTE_LENGTH + 1),
    }).ok,
    false,
  );

  const ok = validateReportDraft({
    targetType: "article",
    targetId: "art_9",
    reason: "personal_data",
    note: "  包含私人电话号码  ",
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.value, {
      targetType: "article",
      targetId: "art_9",
      reason: "personal_data",
      note: "包含私人电话号码",
    });
  }
});

test("summarizeAppealWindow and validateAppealDraft enforce 30-day appeal window boundaries", () => {
  const nowMs = Date.parse("2026-12-22T00:00:00.000Z");
  const openNotice: ModerationDecisionNotice = {
    id: "dec_1",
    caseId: "case_1",
    action: "visibility_hold",
    reasonCategory: "harassment",
    reasonLabel: "骚扰",
    createdAt: "2026-12-20T00:00:00.000Z",
    noticeSentAt: "2026-12-20T00:00:00.000Z",
    appealDeadline: "2027-01-19T00:00:00.000Z",
    appealable: true,
  };

  const openSummary = summarizeAppealWindow(openNotice, nowMs);
  assert.equal(openSummary.open, true);
  assert.equal(openSummary.remainingDays, 28);

  const expiredSummary = summarizeAppealWindow(
    { ...openNotice, appealDeadline: "2026-12-21T23:59:59.000Z" },
    nowMs,
  );
  assert.equal(expiredSummary.open, false);
  assert.equal(expiredSummary.remainingDays, 0);

  assert.equal(
    validateAppealDraft({
      notice: { ...openNotice, appealable: false },
      note: "still trying",
      nowMs,
    }).ok,
    false,
  );

  const validAppeal = validateAppealDraft({
    notice: openNotice,
    note: "  上下文引用自公开采访  ",
    nowMs,
  });
  assert.equal(validAppeal.ok, true);
  if (validAppeal.ok) {
    assert.equal(validAppeal.value.decisionId, "dec_1");
    assert.equal(validAppeal.value.note, "上下文引用自公开采访");
  }
});

test("admin decision and appeal resolution validators guard state and optimistic concurrency version", () => {
  const closedDecision = validateAdminDecisionDraft({
    caseDetail: { id: "case_1", status: "decided", version: 2 },
    action: "visibility_hold",
    reasonCategory: "spam",
  });
  assert.equal(closedDecision.ok, false);

  const openDecision = validateAdminDecisionDraft({
    caseDetail: { id: "case_1", status: "open", version: 1 },
    action: "visibility_hold",
    reasonCategory: "privacy_or_copyright",
  });
  assert.equal(openDecision.ok, true);

  assert.equal(
    validateAdminAppealResolution({
      appeal: { id: "app_1", status: "upheld", createdAt: "2026-12-20T00:00:00.000Z" },
      outcome: "reversed",
    }).ok,
    false,
  );
  assert.equal(
    validateAdminAppealResolution({
      appeal: { id: "app_2", status: "pending", createdAt: "2026-12-20T00:00:00.000Z" },
      outcome: "reversed",
    }).ok,
    true,
  );
});

test("fail-closed response parsers accept valid payloads and reject malformed ones", () => {
  assert.equal(parseModerationReportReceipt({ data: { id: "rep_1" } }), null);
  const receipt = parseModerationReportReceipt({
    data: {
      id: "rep_1",
      caseId: "case_1",
      targetType: "article",
      reason: "spam",
      reasonLabel: "垃圾信息",
      status: "open",
      createdAt: "2026-12-22T01:00:00.000Z",
    },
  });
  assert.equal(receipt?.id, "rep_1");

  const notice = parseModerationDecisionNotice({
    data: {
      id: "dec_1",
      caseId: "case_1",
      action: "visibility_hold",
      reasonCategory: "spam",
      reasonLabel: "垃圾信息",
      createdAt: "2026-12-22T01:00:00.000Z",
      noticeSentAt: "2026-12-22T01:05:00.000Z",
      appealDeadline: "2027-01-21T01:05:00.000Z",
      appealable: true,
    },
  });
  assert.equal(notice?.appealable, true);

  const queue = parseModerationQueuePage({
    data: [
      {
        id: "case_1",
        status: "open",
        version: 1,
        targetType: "comment",
        targetId: "cmt_4",
        createdAt: "2026-12-22T01:00:00.000Z",
        updatedAt: "2026-12-22T01:00:00.000Z",
        closedAt: null,
      },
    ],
  });
  assert.equal(queue?.length, 1);

  const detail = parseModerationCaseDetail({
    data: {
      id: "case_1",
      status: "appealed",
      version: 3,
      targetType: "article",
      targetId: "art_8",
      createdAt: "2026-12-22T01:00:00.000Z",
      updatedAt: "2026-12-22T02:00:00.000Z",
      closedAt: null,
      reports: [
        {
          id: "rep_1",
          reason: "harassment",
          note: "note",
          evidence: { snippet: "x" },
          createdAt: "2026-12-22T01:00:00.000Z",
        },
      ],
      decision: {
        id: "dec_1",
        action: "visibility_hold",
        reasonCategory: "harassment",
        createdAt: "2026-12-22T01:30:00.000Z",
        noticeSentAt: "2026-12-22T01:31:00.000Z",
        appealDeadline: "2027-01-21T01:31:00.000Z",
      },
      appeals: [
        {
          id: "app_1",
          status: "pending",
          createdAt: "2026-12-22T02:00:00.000Z",
          resolvedAt: null,
        },
      ],
    },
  });
  assert.equal(detail?.appeals[0]?.status, "pending");
  assert.equal(createModerationIdempotencyKey("report", () => "abc"), "nw-report-abc");
});
