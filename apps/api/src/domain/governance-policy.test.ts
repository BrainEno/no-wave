import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_GOVERNANCE_POLICY,
  GOVERNANCE_DAY_MS,
  GOVERNANCE_HOUR_MS,
  classifyOpenCaseSla,
  computeMedianHours,
  computeRatePercent,
  computeSlaAgingBuckets,
  hasEligibleIndependentReviewer,
  validateEscalationStatusInput,
  validateGovernancePolicyInput,
  validateHoldReassessmentInput,
  validateTransparencySnapshotInput,
} from "./governance-policy.ts";

test("validateHoldReassessmentInput enforces rationale and renewal bounds", () => {
  const released = validateHoldReassessmentInput({
    outcome: "released",
    rationale: "Author removed plagiarized passage and verified authorship.",
    defaultIntervalDays: 90,
  });
  assert.equal(released.ok, true);
  if (released.ok) {
    assert.equal(released.value.nextReviewDays, null);
  }

  const renewed = validateHoldReassessmentInput({
    outcome: "renewed",
    rationale: "Plagiarism dispute still pending publisher verification.",
    nextReviewDays: 60,
    defaultIntervalDays: 90,
  });
  assert.equal(renewed.ok, true);
  if (renewed.ok) {
    assert.equal(renewed.value.nextReviewDays, 60);
  }

  const invalidDays = validateHoldReassessmentInput({
    outcome: "renewed",
    rationale: "Valid rationale text",
    nextReviewDays: 400,
    defaultIntervalDays: 90,
  });
  assert.equal(invalidDays.ok, false);

  const shortRationale = validateHoldReassessmentInput({
    outcome: "released",
    rationale: "ok",
    defaultIntervalDays: 90,
  });
  assert.equal(shortRationale.ok, false);
});

test("hasEligibleIndependentReviewer detects single-admin and conflict deadlocks", () => {
  assert.equal(
    hasEligibleIndependentReviewer({
      administrators: new Set(["admin-1"]),
      originalReviewerId: "admin-1",
      subjectId: "user-1",
      reporterIds: ["user-2"],
    }),
    false,
  );
  assert.equal(
    hasEligibleIndependentReviewer({
      administrators: new Set(["admin-1", "admin-2"]),
      originalReviewerId: "admin-1",
      subjectId: "user-1",
      reporterIds: ["admin-2"],
    }),
    false,
  );
  assert.equal(
    hasEligibleIndependentReviewer({
      administrators: new Set(["admin-1", "admin-2"]),
      originalReviewerId: "admin-1",
      subjectId: "user-1",
      reporterIds: ["user-2"],
    }),
    true,
  );
});

test("SLA classification, aging buckets, rates and median hours are accurate", () => {
  const now = Date.UTC(2026, 11, 26);
  assert.equal(classifyOpenCaseSla(now - 3 * GOVERNANCE_DAY_MS, now, DEFAULT_GOVERNANCE_POLICY), "ok");
  assert.equal(classifyOpenCaseSla(now - 20 * GOVERNANCE_DAY_MS, now, DEFAULT_GOVERNANCE_POLICY), "warning");
  assert.equal(classifyOpenCaseSla(now - 181 * GOVERNANCE_DAY_MS, now, DEFAULT_GOVERNANCE_POLICY), "overdue_180d");

  const buckets = computeSlaAgingBuckets(
    [
      now - 2 * GOVERNANCE_DAY_MS,
      now - 10 * GOVERNANCE_DAY_MS,
      now - 45 * GOVERNANCE_DAY_MS,
      now - 190 * GOVERNANCE_DAY_MS,
    ],
    now,
  );
  assert.deepEqual(buckets, {
    under7Days: 1,
    days7To14: 1,
    days14To180: 1,
    over180Days: 1,
  });

  assert.equal(computeRatePercent(1, 4), 25);
  assert.equal(computeRatePercent(0, 0), 0);
  assert.equal(computeMedianHours([]), null);
  assert.equal(computeMedianHours([2 * GOVERNANCE_HOUR_MS, 6 * GOVERNANCE_HOUR_MS, 10 * GOVERNANCE_HOUR_MS]), 6);
  assert.equal(computeMedianHours([2 * GOVERNANCE_HOUR_MS, 5 * GOVERNANCE_HOUR_MS]), 3.5);
});

test("validateGovernancePolicyInput, escalation status, and snapshot input enforce invariants", () => {
  const goodPolicy = validateGovernancePolicyInput({
    holdReassessmentIntervalDays: 60,
    caseSlaWarningDays: 10,
    caseEscalationDays: 120,
    rubricSummary: "Updated literary platform governance policy with 60-day reassessment.",
  });
  assert.equal(goodPolicy.ok, true);

  const badPolicy = validateGovernancePolicyInput({
    caseSlaWarningDays: 30,
    caseEscalationDays: 20,
  });
  assert.equal(badPolicy.ok, false);

  assert.equal(validateEscalationStatusInput({ status: "resolved", note: "" }).ok, false);
  assert.equal(validateEscalationStatusInput({ status: "resolved", note: "Added second reviewer" }).ok, true);

  assert.equal(
    validateTransparencySnapshotInput({
      periodLabel: "2026-Q4",
      periodStart: "2026-10-01T00:00:00.000Z",
      periodEnd: "2026-12-31T23:59:59.000Z",
    }).ok,
    true,
  );
  assert.equal(
    validateTransparencySnapshotInput({
      periodLabel: "bad<script>",
      periodStart: "2026-10-01T00:00:00.000Z",
      periodEnd: "2026-12-31T23:59:59.000Z",
    }).ok,
    false,
  );
});
