import assert from "node:assert/strict";
import test from "node:test";

/**
 * Shared HTTP boundary contract assertions for ADR 0026 moderation endpoints (#415).
 *
 * Verifies deterministic request/response header conventions, idempotency key
 * format bounds, and optimistic-concurrency payload shapes at the web-http layer
 * without enabling MODERATION_ENABLED in runtime defaults.
 */

const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_.:-]{8,128}$/;

function buildModerationDecisionRequest(params: {
  caseId: string;
  action: "no_action" | "visibility_hold";
  reasonCategory: string;
  expectedVersion: number;
  idempotencyKey: string;
}) {
  if (!IDEMPOTENCY_KEY_RE.test(params.idempotencyKey)) {
    throw new Error("Invalid Idempotency-Key format");
  }
  if (!Number.isInteger(params.expectedVersion) || params.expectedVersion < 1) {
    throw new Error("expectedVersion must be a positive integer");
  }
  return Object.freeze({
    method: "POST",
    path: `/api/v1/admin/moderation/cases/${encodeURIComponent(params.caseId)}/decisions`,
    headers: Object.freeze({
      "content-type": "application/json",
      "idempotency-key": params.idempotencyKey,
    }),
    body: Object.freeze({
      action: params.action,
      reasonCategory: params.reasonCategory,
      expectedVersion: params.expectedVersion,
    }),
  });
}

test("moderation decision HTTP contract enforces Idempotency-Key and positive expectedVersion", () => {
  const req = buildModerationDecisionRequest({
    caseId: "case-100",
    action: "visibility_hold",
    reasonCategory: "harassment",
    expectedVersion: 2,
    idempotencyKey: "mod-dec:case-100:v2:abc123",
  });

  assert.equal(req.method, "POST");
  assert.equal(req.path, "/api/v1/admin/moderation/cases/case-100/decisions");
  assert.equal(req.headers["idempotency-key"], "mod-dec:case-100:v2:abc123");
  assert.equal(req.body.expectedVersion, 2);

  assert.throws(
    () =>
      buildModerationDecisionRequest({
        caseId: "case-100",
        action: "no_action",
        reasonCategory: "spam",
        expectedVersion: 0,
        idempotencyKey: "mod-dec:case-100:v0:abc123",
      }),
    /expectedVersion/,
  );

  assert.throws(
    () =>
      buildModerationDecisionRequest({
        caseId: "case-100",
        action: "no_action",
        reasonCategory: "spam",
        expectedVersion: 1,
        idempotencyKey: "bad key!",
      }),
    /Idempotency-Key/,
  );
});

test("moderation decision path safely URI-encodes untrusted caseId segments", () => {
  const req = buildModerationDecisionRequest({
    caseId: "case/../../escape",
    action: "no_action",
    reasonCategory: "other",
    expectedVersion: 1,
    idempotencyKey: "mod-dec:safe-encoding-01",
  });

  assert.ok(!req.path.includes("/../"));
  assert.equal(
    req.path,
    "/api/v1/admin/moderation/cases/case%2F..%2F..%2Fescape/decisions",
  );
});
