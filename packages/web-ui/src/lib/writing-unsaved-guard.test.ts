import assert from "node:assert/strict";
import test from "node:test";

import {
  canDispatchSubmit,
  createInitialUnsavedGuardState,
  evaluateNavigationGuard,
  reduceUnsavedGuardState,
} from "./writing-unsaved-guard.ts";

test("clean initial state allows navigation and submit dispatch", () => {
  const state = createInitialUnsavedGuardState("2026-12-23T01:00:00.000Z");
  assert.equal(state.dirty, false);
  assert.deepEqual(evaluateNavigationGuard(state), { allowed: true });
  assert.equal(canDispatchSubmit(state), true);
});

test("editing marks buffer dirty and blocks navigation until server confirms", () => {
  let state = createInitialUnsavedGuardState();
  state = reduceUnsavedGuardState(state, { type: "edit" });
  assert.equal(state.dirty, true);
  assert.deepEqual(evaluateNavigationGuard(state), {
    allowed: false,
    reason: "dirty_unsaved",
  });

  state = reduceUnsavedGuardState(state, { type: "submit_started", submissionId: "sub-1" });
  assert.deepEqual(evaluateNavigationGuard(state), {
    allowed: false,
    reason: "submit_in_flight",
  });
  assert.equal(canDispatchSubmit(state), false);

  state = reduceUnsavedGuardState(state, {
    type: "submit_confirmed",
    confirmedAt: "2026-12-23T02:00:00.000Z",
  });
  assert.equal(state.dirty, false);
  assert.equal(state.lastConfirmedAt, "2026-12-23T02:00:00.000Z");
  assert.deepEqual(evaluateNavigationGuard(state), { allowed: true });
  assert.equal(canDispatchSubmit(state), true);
});

test("uncertain submit blocks silent replay and navigation until explicitly acknowledged", () => {
  let state = createInitialUnsavedGuardState();
  state = reduceUnsavedGuardState(state, { type: "edit" });
  state = reduceUnsavedGuardState(state, { type: "submit_started", submissionId: "sub-2" });
  state = reduceUnsavedGuardState(state, { type: "submit_uncertain" });

  assert.equal(state.submitPhase, "uncertain");
  assert.equal(canDispatchSubmit(state), false);
  assert.deepEqual(evaluateNavigationGuard(state), {
    allowed: false,
    reason: "submit_uncertain",
  });

  // Attempting to dispatch a new submit while uncertain is ignored.
  const ignored = reduceUnsavedGuardState(state, {
    type: "submit_started",
    submissionId: "sub-3",
  });
  assert.equal(ignored.pendingSubmissionId, "sub-2");
  assert.equal(ignored.submitPhase, "uncertain");

  // Explicit writer acknowledgement unlocks future submits while keeping dirty=true.
  state = reduceUnsavedGuardState(state, { type: "acknowledge_uncertain" });
  assert.equal(state.submitPhase, "idle");
  assert.equal(state.dirty, true);
  assert.equal(canDispatchSubmit(state), true);
});

test("applying recovery marks editor dirty without auto-submitting and account switch resets state", () => {
  let state = createInitialUnsavedGuardState();
  state = reduceUnsavedGuardState(state, { type: "recovery_detected" });
  assert.equal(state.pendingRecoveryAvailable, true);

  state = reduceUnsavedGuardState(state, { type: "recovery_applied" });
  assert.equal(state.dirty, true);
  assert.equal(state.submitPhase, "idle");
  assert.equal(state.pendingRecoveryAvailable, false);
  assert.equal(canDispatchSubmit(state), true);

  state = reduceUnsavedGuardState(state, {
    type: "local_cache_failed",
    reason: "QuotaExceededError",
  });
  assert.equal(state.storageFault, "QuotaExceededError");

  state = reduceUnsavedGuardState(state, { type: "reset_for_account_switch" });
  assert.equal(state.dirty, false);
  assert.equal(state.storageFault, null);
  assert.deepEqual(evaluateNavigationGuard(state), { allowed: true });
});
