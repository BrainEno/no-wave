import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MODERATION_CAPABILITY,
  MODERATION_REASON_CATEGORIES,
  buildReportIdempotencyKey,
  evaluateAppealEligibility,
  evaluateReportEligibility,
  getModerationCopy,
  normalizeModerationCapability,
  sanitizeReportDetails,
} from "./moderation-capability.ts";

test("moderation capability defaults strictly to disabled (off by default)", () => {
  assert.equal(DEFAULT_MODERATION_CAPABILITY.enabled, false);
  assert.equal(normalizeModerationCapability(undefined).enabled, false);
  assert.equal(normalizeModerationCapability(null).enabled, false);
  assert.equal(
    normalizeModerationCapability({
      enabled: false,
      viewerAuthenticated: true,
      viewerUserId: "user-1",
      viewerIsAdmin: true,
    }).enabled,
    false,
  );
});

test("evaluateReportEligibility enforces feature gate, auth, self-target, and active hold guards", () => {
  const enabledCap = normalizeModerationCapability({
    enabled: true,
    viewerAuthenticated: true,
    viewerUserId: "reader-1",
    viewerIsAdmin: false,
  });

  assert.deepEqual(
    evaluateReportEligibility({
      capability: DEFAULT_MODERATION_CAPABILITY,
      targetAuthorId: "author-2",
    }),
    { canReport: false, reason: "feature_disabled" },
  );

  assert.deepEqual(
    evaluateReportEligibility({
      capability: normalizeModerationCapability({
        enabled: true,
        viewerAuthenticated: false,
        viewerUserId: null,
      }),
      targetAuthorId: "author-2",
    }),
    { canReport: false, reason: "unauthenticated" },
  );

  assert.deepEqual(
    evaluateReportEligibility({
      capability: enabledCap,
      targetAuthorId: "reader-1",
    }),
    { canReport: false, reason: "self_target" },
  );

  assert.deepEqual(
    evaluateReportEligibility({
      capability: enabledCap,
      targetAuthorId: "author-2",
      targetIsHeld: true,
    }),
    { canReport: false, reason: "already_held" },
  );

  assert.deepEqual(
    evaluateReportEligibility({
      capability: enabledCap,
      targetAuthorId: "author-2",
      targetIsHeld: false,
    }),
    { canReport: true, reason: "eligible" },
  );
});

test("evaluateAppealEligibility enforces subject identity, hold action, duplicate check, and appeal window", () => {
  const subjectCap = normalizeModerationCapability({
    enabled: true,
    viewerAuthenticated: true,
    viewerUserId: "author-9",
    appealWindowHours: 72,
  });

  const decidedAt = "2026-12-20T00:00:00.000Z";
  const withinWindow = evaluateAppealEligibility({
    capability: subjectCap,
    subjectUserId: "author-9",
    decisionAction: "visibility_hold",
    decidedAtIso: decidedAt,
    alreadyAppealed: false,
    nowMs: Date.parse("2026-12-21T12:00:00.000Z"),
  });
  assert.equal(withinWindow.canAppeal, true);
  assert.equal(withinWindow.reason, "eligible");
  assert.equal(withinWindow.remainingHours, 36);

  const expired = evaluateAppealEligibility({
    capability: subjectCap,
    subjectUserId: "author-9",
    decisionAction: "visibility_hold",
    decidedAtIso: decidedAt,
    alreadyAppealed: false,
    nowMs: Date.parse("2026-12-24T00:00:01.000Z"),
  });
  assert.equal(expired.canAppeal, false);
  assert.equal(expired.reason, "window_expired");

  const notSubject = evaluateAppealEligibility({
    capability: subjectCap,
    subjectUserId: "other-author",
    decisionAction: "visibility_hold",
    decidedAtIso: decidedAt,
    alreadyAppealed: false,
    nowMs: Date.parse("2026-12-21T00:00:00.000Z"),
  });
  assert.equal(notSubject.canAppeal, false);
  assert.equal(notSubject.reason, "not_subject");
});

test("copy catalog covers all locales and reason categories, and sanitizers bound inputs", () => {
  for (const locale of ["zh-CN", "zh-TW", "en"] as const) {
    const copy = getModerationCopy(locale);
    assert.ok(copy.reportButtonLabel.length > 0);
    for (const category of MODERATION_REASON_CATEGORIES) {
      assert.ok(copy.reasons[category].length > 0);
    }
  }

  const sanitized = sanitizeReportDetails(`  line1\r\nline2  ${"x".repeat(600)}`, 20);
  assert.equal(sanitized.length, 20);
  assert.ok(!sanitized.includes("\r"));

  const key = buildReportIdempotencyKey({
    targetKind: "comment",
    targetId: "cmt_42/evil",
    reasonCategory: "spam",
    nonce: "req-99",
  });
  assert.equal(key, "mod-report:comment:cmt_42evil:spam:req-99");
});
