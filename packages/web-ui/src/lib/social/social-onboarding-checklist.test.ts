import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSocialOnboarding } from "./social-onboarding-checklist.ts";

test("evaluateSocialOnboarding calculates completion percentage accurately", () => {
  const partial = evaluateSocialOnboarding({
    hasBio: true,
    followingCount: 3,
    mutualCount: 0,
    commentCount: 1,
    hasConfiguredDmPreference: false,
  });
  assert.equal(partial.completedCount, 3);
  assert.equal(partial.percent, 60);
  assert.equal(partial.isComplete, false);

  const done = evaluateSocialOnboarding({
    hasBio: true,
    followingCount: 3,
    mutualCount: 1,
    commentCount: 2,
    hasConfiguredDmPreference: true,
  });
  assert.equal(done.percent, 100);
  assert.equal(done.isComplete, true);
});
