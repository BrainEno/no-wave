import assert from "node:assert/strict";
import test from "node:test";
import {
  assertAuditRecordHasNoSensitiveKeys,
  sanitizeModerationAuditEntry,
} from "./moderation-audit-log-sanitizer.ts";

test("sanitizeModerationAuditEntry strips reporter identity, report free text, and evidence keys", () => {
  const sanitized = sanitizeModerationAuditEntry(
    {
      eventKind: "case.read",
      caseId: "case_901",
      actorUserId: "admin_2",
      targetKind: "article",
      targetId: "art_55",
      previousVersion: 1,
      nextVersion: 1,
      reasonCategory: "harassment",
      reporterUserId: "reader_secret",
      reportFreeText: "sensitive complaint prose",
      evidenceUrls: ["https://private.example/img.png"],
    },
    "2026-12-23T11:00:00.000Z",
  );

  assert.equal(sanitized.caseId, "case_901");
  assert.equal(sanitized.actorUserId, "admin_2");
  assert.deepEqual(sanitized.strippedKeys, [
    "evidenceUrls",
    "reportFreeText",
    "reporterUserId",
  ]);

  const check = assertAuditRecordHasNoSensitiveKeys(
    sanitized as unknown as Record<string, unknown>,
  );
  assert.equal(check.safe, true);
  assert.deepEqual(check.violations, []);
});

test("assertAuditRecordHasNoSensitiveKeys detects leaked reporter or evidence fields", () => {
  const check = assertAuditRecordHasNoSensitiveKeys({
    caseId: "case_1",
    reporterId: "u-9",
    freeText: "leaked",
  });
  assert.equal(check.safe, false);
  assert.deepEqual(check.violations, ["reporterId", "freeText"]);
});
