import assert from "node:assert/strict";
import test from "node:test";
import { getRecoveryDiffCopy } from "./writing-recovery-diff-copy.ts";

test("getRecoveryDiffCopy provides complete zh-CN and en labels for all relations and hunk kinds", () => {
  for (const locale of ["zh-CN", "en"] as const) {
    const copy = getRecoveryDiffCopy(locale);
    assert.ok(copy.heading.length > 0);
    assert.ok(copy.relations.equivalent.length > 0);
    assert.ok(copy.relations.local_ahead.length > 0);
    assert.ok(copy.relations.server_ahead.length > 0);
    assert.ok(copy.relations.diverged.length > 0);
    assert.ok(copy.relations.unlinked_local_draft.length > 0);
    assert.ok(copy.hunkKinds.added.length > 0);
    assert.ok(copy.hunkKinds.removed.length > 0);
    assert.ok(copy.hunkKinds.modified.length > 0);
  }
});
