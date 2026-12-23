import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPONENT_STATE_MATRIX,
  DECLARED_V3_TOKENS,
  STATE_MATRIX_COPY,
  auditComponentStateMatrix,
  filterComponentStateMatrix,
} from "./component-state-matrix.ts";

test("component state matrix passes touch-target and declared-token invariants", () => {
  const report = auditComponentStateMatrix(
    COMPONENT_STATE_MATRIX,
    DECLARED_V3_TOKENS,
  );

  assert.equal(report.passed, true);
  assert.equal(report.totalComponents, 3);
  assert.ok(report.totalSpecimens >= 9);
  assert.deepEqual(report.minTouchTargetViolations, []);
  assert.deepEqual(report.undeclaredTokenReferences, []);
  assert.ok(report.coveredStates.includes("default"));
  assert.ok(report.coveredStates.includes("error"));
  assert.ok(report.coveredStates.includes("disabled"));
});

test("auditComponentStateMatrix detects undeclared CSS tokens and small touch targets", () => {
  const broken = [
    {
      ...COMPONENT_STATE_MATRIX[0]!,
      specimens: [
        {
          ...COMPONENT_STATE_MATRIX[0]!.specimens[0]!,
          minTouchTargetPx: 32,
          requiredTokens: ["--paper", "--non-existent-token"],
        },
      ],
    },
  ];

  const report = auditComponentStateMatrix(broken, DECLARED_V3_TOKENS);
  assert.equal(report.passed, false);
  assert.equal(report.minTouchTargetViolations.length, 1);
  assert.equal(report.undeclaredTokenReferences.length, 1);
  assert.match(report.undeclaredTokenReferences[0]!, /--non-existent-token/);
});

test("filterComponentStateMatrix narrows by group and state accurately", () => {
  const authoringOnly = filterComponentStateMatrix(
    COMPONENT_STATE_MATRIX,
    "authoring",
    "all",
  );
  assert.equal(authoringOnly.length, 1);
  assert.equal(authoringOnly[0]?.id, "writing-recovery-banner");

  const errorStates = filterComponentStateMatrix(
    COMPONENT_STATE_MATRIX,
    "all",
    "error",
  );
  assert.equal(errorStates.length, 2);
  for (const entry of errorStates) {
    assert.ok(entry.specimens.every((s) => s.stateId === "error"));
  }
});

test("STATE_MATRIX_COPY provides complete bilingual labels", () => {
  for (const locale of ["zh-CN", "en"] as const) {
    const copy = STATE_MATRIX_COPY[locale];
    assert.ok(copy.heading.length > 0);
    assert.ok(copy.groupLabels.editorial.length > 0);
    assert.ok(copy.groupLabels.authoring.length > 0);
    assert.ok(copy.groupLabels.moderation.length > 0);
    assert.ok(copy.stateLabels.default.length > 0);
    assert.ok(copy.stateLabels.disabled.length > 0);
  }
});
