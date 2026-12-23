import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAppealIdempotencyKey,
  getAppealPanelCopy,
  sanitizeAppealStatement,
} from "./moderation-appeal-copy.ts";

test("getAppealPanelCopy covers zh-CN, zh-TW, and en locales cleanly", () => {
  for (const locale of ["zh-CN", "zh-TW", "en"] as const) {
    const copy = getAppealPanelCopy(locale);
    assert.ok(copy.heading.length > 0);
    assert.ok(copy.holdNotice.length > 0);
    assert.ok(copy.submitLabel.length > 0);
    assert.ok(copy.validationMinChars.length > 0);
  }
});

test("sanitizeAppealStatement and buildAppealIdempotencyKey normalize and bound inputs", () => {
  const sanitized = sanitizeAppealStatement("  第一行\r\n第二行  ", 10);
  assert.equal(sanitized, "第一行\n第二行");

  const key = buildAppealIdempotencyKey("case/42?x", "nonce#1");
  assert.equal(key, "mod-appeal:case42x:nonce1");
});
