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
import {
  LITERARY_PRIMARY_REASON_CODES,
  getModerationCopy,
  isUrgentSafetyReason,
} from "./moderation-copy.ts";
import {
  composePlagiarismClaimNote,
  createModerationIdempotencyKey,
  isSafeExternalHttpUrl,
  parseModerationCaseDetail,
  parseModerationDecisionNotice,
  parseModerationQueuePage,
  parseModerationReportReceipt,
  parsePlagiarismClaimNote,
  maxSupplementalReportNoteLength,
  remainingReportNoteCharacters,
  serializePlagiarismClaimNote,
  serializeReportNote,
  summarizeAppealWindow,
  validateAdminAppealResolution,
  validateAdminDecisionDraft,
  validateAppealDraft,
  validateReportDraft,
  type ModerationDecisionNotice,
} from "./moderation-state.ts";

test("bilingual moderation copy prioritizes plagiarism/copyright and concrete malicious abuse", () => {
  for (const locale of ["zh-CN", "en"] as const) {
    const copy = getModerationCopy(locale);
    assert.ok(copy.literaryExpressionNotice.length > 20);
    assert.ok(copy.nonEmergencyBanner.length > 20);
    assert.ok(copy.urgentSafetyBanner.length > 20);
    assert.deepEqual(
      copy.reasons.map((r) => r.code),
      [...LITERARY_PRIMARY_REASON_CODES],
    );
    assert.equal(copy.reasons[0]?.code, "copyright_or_privacy");
    assert.equal(copy.reasons.some((r) => r.code === "hate"), false);
    assert.equal(copy.reasons.some((r) => r.code === "sexual_content"), false);
    assert.equal(copy.reasons.some((r) => r.code === "misinformation"), false);
    for (const reason of copy.reasons) {
      assert.ok(reason.label.trim().length > 0);
      assert.ok(reason.description.trim().length > 0);
    }
    for (const code of MODERATION_REASON_CODES) {
      assert.ok(copy.reasonLabels[code].trim().length > 0);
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
  assert.equal(isUrgentSafetyReason("copyright_or_privacy"), false);
  assert.equal(isUrgentSafetyReason("spam"), false);
  assert.equal(isUrgentSafetyReason(null), false);
});

test("plagiarism claim composition, URL safety, and parsing round-trip cleanly", () => {
  assert.equal(isSafeExternalHttpUrl("https://example.org/original-essay"), true);
  assert.equal(isSafeExternalHttpUrl("http://journal.example/2024/03"), true);
  assert.equal(isSafeExternalHttpUrl("javascript:alert(1)"), false);
  assert.equal(isSafeExternalHttpUrl("data:text/html,hi"), false);

  const emptyClaim = composePlagiarismClaimNote(
    { claimantRole: "author", originalWorkTitle: "", originalSource: "" },
    "   ",
  );
  assert.equal(emptyClaim.ok, false);

  const unsafeScheme = composePlagiarismClaimNote(
    {
      claimantRole: "author",
      originalWorkTitle: "长夜纪事",
      originalSource: "javascript:alert(1)",
    },
    "全文搬运",
  );
  assert.equal(unsafeScheme.ok, false);

  const drafted = validateReportDraft({
    targetType: "article",
    targetId: "stolen-essay",
    reason: "copyright_or_privacy",
    note: "第 2-5 段与本人首发稿件逐字雷同。",
    plagiarismClaim: {
      claimantRole: "author",
      originalWorkTitle: "《长夜纪事》",
      originalSource: "https://example.org/works/long-night",
    },
  });
  assert.equal(drafted.ok, true);
  if (drafted.ok) {
    assert.ok(drafted.value.note);
    const parsed = parsePlagiarismClaimNote(drafted.value.note);
    assert.deepEqual(parsed, {
      claimantRole: "author",
      originalWorkTitle: "《长夜纪事》",
      originalSource: "https://example.org/works/long-night",
      originalSourceIsUrl: true,
      detail: "第 2-5 段与本人首发稿件逐字雷同。",
    });
  }

  const journalCitation = composePlagiarismClaimNote(
    {
      claimantRole: "reader_tip",
      originalWorkTitle: "《冬日笔记》",
      originalSource: "《收获》2024 年第 3 期",
    },
    "",
  );
  assert.equal(journalCitation.ok, true);
  if (journalCitation.ok) {
    const parsed = parsePlagiarismClaimNote(journalCitation.value);
    assert.equal(parsed?.originalSourceIsUrl, false);
    assert.equal(parsed?.originalSource, "《收获》2024 年第 3 期");
    assert.equal(parsed?.detail, null);
  }

  assert.equal(parsePlagiarismClaimNote("plain reviewer note"), null);
  assert.equal(parsePlagiarismClaimNote(null), null);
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

test("parsePlagiarismClaimNote rejects malformed blocks, missing/unknown roles, duplicate/unknown fields, and never renders unsafe URLs as links", () => {
  // Missing claimant_role must be rejected (never silently default to reader_tip)
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\noriginal_work: 《无身份》\noriginal_source: https://example.org/a\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );

  // Unknown claimant_role must be rejected
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: moderator\noriginal_work: 《冒充》\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: \noriginal_work: 《空角色》\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );

  // Malformed opening/closing markers
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM] inline\nclaimant_role: author\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "prefix\n[COPYRIGHT_CLAIM]\nclaimant_role: author\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\noriginal_work: 《缺闭合》",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\n[/COPYRIGHT_CLAIM] trailing",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\n[COPYRIGHT_CLAIM]\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\n[/COPYRIGHT_CLAIM]\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );

  // Duplicate or malformed/unknown fields
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\nclaimant_role: reader_tip\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\noriginal_work: A\noriginal_work: B\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\noriginal_source: https://a.test\noriginal_source: https://b.test\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\nnot_a_key_value_line\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\nunknown_key: injected\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );
  assert.equal(
    parsePlagiarismClaimNote(
      "[COPYRIGHT_CLAIM]\nclaimant_role: author\n\noriginal_work: 《空行》\n[/COPYRIGHT_CLAIM]",
    ),
    null,
  );

  // Unsafe and malformed source URLs must never be marked clickable
  for (const unsafeSource of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "https://",
    "http://bad host/path",
  ]) {
    assert.equal(isSafeExternalHttpUrl(unsafeSource), false);
    const parsed = parsePlagiarismClaimNote(
      `[COPYRIGHT_CLAIM]\nclaimant_role: reader_tip\noriginal_source: ${unsafeSource}\n[/COPYRIGHT_CLAIM]\n\n补充说明`,
    );
    assert.ok(parsed);
    assert.equal(parsed.claimantRole, "reader_tip");
    assert.equal(parsed.originalSource, unsafeSource);
    assert.equal(parsed.originalSourceIsUrl, false);
    assert.equal(parsed.detail, "补充说明");
  }

  // Valid author, authorized_agent, and reader_tip claims all parse cleanly
  for (const role of ["author", "authorized_agent", "reader_tip"] as const) {
    const composed = serializePlagiarismClaimNote(
      {
        claimantRole: role,
        originalWorkTitle: "《原著》",
        originalSource: "https://example.org/work",
      },
      "侵权说明",
    );
    const parsed = parsePlagiarismClaimNote(composed);
    assert.deepEqual(parsed, {
      claimantRole: role,
      originalWorkTitle: "《原著》",
      originalSource: "https://example.org/work",
      originalSourceIsUrl: true,
      detail: "侵权说明",
    });
  }

  // Ordinary non-structured notes remain null
  assert.equal(parsePlagiarismClaimNote("这是一条普通的举报备注。"), null);
  assert.equal(parsePlagiarismClaimNote(""), null);
  assert.equal(parsePlagiarismClaimNote(null), null);
});

test("remainingReportNoteCharacters uses the exact serialized payload length shared with validation", () => {
  const plagiarismClaim = {
    claimantRole: "authorized_agent" as const,
    originalWorkTitle: "《冬日笔记》",
    originalSource: "https://example.org/winter-notes",
  };
  const detail = "第 3 段完全照搬原文。";

  const serialized = serializeReportNote({
    reason: "copyright_or_privacy",
    note: detail,
    plagiarismClaim,
  });
  const validated = validateReportDraft({
    targetType: "article",
    targetId: "copied-work",
    reason: "copyright_or_privacy",
    note: detail,
    plagiarismClaim,
  });
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.equal(validated.value.note, serialized);
  }
  assert.equal(
    remainingReportNoteCharacters({
      reason: "copyright_or_privacy",
      note: detail,
      plagiarismClaim,
    }),
    MODERATION_MAX_NOTE_LENGTH - serialized.length,
  );

  // Exact 2000-character boundary passes validation with 0 remaining; 2001 fails
  const baseOverhead = serializePlagiarismClaimNote(plagiarismClaim, "").length + 2; // + "\n\n"
  const exactFitDetail = "字".repeat(MODERATION_MAX_NOTE_LENGTH - baseOverhead);
  assert.equal(
    remainingReportNoteCharacters({
      reason: "copyright_or_privacy",
      note: exactFitDetail,
      plagiarismClaim,
    }),
    0,
  );
  assert.equal(
    validateReportDraft({
      targetType: "article",
      targetId: "copied-work",
      reason: "copyright_or_privacy",
      note: exactFitDetail,
      plagiarismClaim,
    }).ok,
    true,
  );
  assert.equal(
    validateReportDraft({
      targetType: "article",
      targetId: "copied-work",
      reason: "copyright_or_privacy",
      note: `${exactFitDetail}超`,
      plagiarismClaim,
    }).ok,
    false,
  );

  // Non-plagiarism reasons count only the trimmed free-text note
  assert.equal(
    remainingReportNoteCharacters({
      reason: "spam",
      note: "  广告刷屏  ",
    }),
    MODERATION_MAX_NOTE_LENGTH - 4,
  );
});

test("maxSupplementalReportNoteLength matches remainingReportNoteCharacters and validateReportDraft at exact boundary", () => {
  const plagiarismClaim = {
    claimantRole: "author" as const,
    originalWorkTitle: "《旧城手记》",
    originalSource: "https://example.org/essays/old-city-notes",
  };
  const maxLen = maxSupplementalReportNoteLength({
    reason: "copyright_or_privacy",
    plagiarismClaim,
  });
  assert.ok(maxLen > 0 && maxLen < 2000, `expected reduced maxLen, got ${maxLen}`);

  const atLimit = "a".repeat(maxLen);
  assert.equal(
    remainingReportNoteCharacters({
      reason: "copyright_or_privacy",
      note: atLimit,
      plagiarismClaim,
    }),
    0,
  );
  const validAtLimit = validateReportDraft({
    targetType: "article",
    targetId: "00000000-0000-4000-8000-000000000001",
    reason: "copyright_or_privacy",
    note: atLimit,
    plagiarismClaim,
  });
  assert.equal(validAtLimit.ok, true);
  if (validAtLimit.ok) {
    assert.equal(validAtLimit.value.note?.length, 2000);
  }

  const overLimit = "a".repeat(maxLen + 1);
  const invalidOverLimit = validateReportDraft({
    targetType: "article",
    targetId: "00000000-0000-4000-8000-000000000001",
    reason: "copyright_or_privacy",
    note: overLimit,
    plagiarismClaim,
  });
  assert.equal(invalidOverLimit.ok, false);

  // Non-plagiarism reasons keep the full 2000-character budget.
  assert.equal(
    maxSupplementalReportNoteLength({ reason: "spam" }),
    2000,
  );
});
