/**
 * Pure unsaved-change navigation guard & uncertain-submit state machine (#418).
 *
 * Guarantees:
 *  - Navigation and `beforeunload` warnings activate whenever the editor has
 *    unsaved edits OR an in-flight/uncertain server submit.
 *  - An uncertain submit (network drop / timeout / tab sleep mid-POST) enters
 *    `uncertain` and explicitly blocks silent replay until the writer confirms
 *    server state or resolves via a fresh intent, preventing duplicate articles.
 *  - Restoring a local recovery draft marks the working buffer dirty without
 *    auto-publishing or silently calling the server.
 */

export type SubmitLifecyclePhase =
  | "idle"
  | "submitting"
  | "confirmed"
  | "uncertain"
  | "rejected";

export type UnsavedGuardState = Readonly<{
  dirty: boolean;
  submitPhase: SubmitLifecyclePhase;
  pendingSubmissionId: string | null;
  lastConfirmedAt: string | null;
  lastLocalCachedAt: string | null;
  pendingRecoveryAvailable: boolean;
  storageFault: string | null;
}>;

export type UnsavedGuardAction =
  | { type: "edit"; localCachedAt?: string | null }
  | { type: "local_cache_ok"; cachedAt: string }
  | { type: "local_cache_failed"; reason: string }
  | { type: "submit_started"; submissionId: string }
  | { type: "submit_confirmed"; confirmedAt: string }
  | { type: "submit_rejected" }
  | { type: "submit_uncertain" }
  | { type: "acknowledge_uncertain" }
  | { type: "recovery_detected" }
  | { type: "recovery_applied" }
  | { type: "recovery_dismissed" }
  | { type: "reset_for_account_switch" };

export function createInitialUnsavedGuardState(
  lastConfirmedAt: string | null = null,
): UnsavedGuardState {
  return Object.freeze({
    dirty: false,
    submitPhase: "idle",
    pendingSubmissionId: null,
    lastConfirmedAt,
    lastLocalCachedAt: null,
    pendingRecoveryAvailable: false,
    storageFault: null,
  });
}

export function reduceUnsavedGuardState(
  state: UnsavedGuardState,
  action: UnsavedGuardAction,
): UnsavedGuardState {
  switch (action.type) {
    case "edit":
      return Object.freeze({
        ...state,
        dirty: true,
        submitPhase: state.submitPhase === "confirmed" || state.submitPhase === "rejected"
          ? "idle"
          : state.submitPhase,
        lastLocalCachedAt:
          action.localCachedAt !== undefined ? action.localCachedAt : state.lastLocalCachedAt,
      });

    case "local_cache_ok":
      return Object.freeze({
        ...state,
        lastLocalCachedAt: action.cachedAt,
        storageFault: null,
      });

    case "local_cache_failed":
      return Object.freeze({
        ...state,
        storageFault: action.reason.trim() || "Unknown storage error",
      });

    case "submit_started":
      // Refuse to silently replace an active or uncertain submission.
      if (state.submitPhase === "submitting" || state.submitPhase === "uncertain") {
        return state;
      }
      return Object.freeze({
        ...state,
        submitPhase: "submitting",
        pendingSubmissionId: action.submissionId,
      });

    case "submit_confirmed":
      return Object.freeze({
        ...state,
        dirty: false,
        submitPhase: "confirmed",
        pendingSubmissionId: null,
        lastConfirmedAt: action.confirmedAt,
        pendingRecoveryAvailable: false,
        storageFault: null,
      });

    case "submit_rejected":
      return Object.freeze({
        ...state,
        submitPhase: "rejected",
        pendingSubmissionId: null,
      });

    case "submit_uncertain":
      return Object.freeze({
        ...state,
        dirty: true,
        submitPhase: "uncertain",
      });

    case "acknowledge_uncertain":
      return Object.freeze({
        ...state,
        submitPhase: "idle",
        pendingSubmissionId: null,
      });

    case "recovery_detected":
      return Object.freeze({
        ...state,
        pendingRecoveryAvailable: true,
      });

    case "recovery_applied":
      // Applying a local recovery snapshot populates the editor as dirty;
      // it must NEVER auto-submit or claim server confirmation.
      return Object.freeze({
        ...state,
        dirty: true,
        submitPhase: "idle",
        pendingSubmissionId: null,
        pendingRecoveryAvailable: false,
      });

    case "recovery_dismissed":
      return Object.freeze({
        ...state,
        pendingRecoveryAvailable: false,
      });

    case "reset_for_account_switch":
      return createInitialUnsavedGuardState(null);
  }
}

export type NavigationDecision =
  | { allowed: true }
  | { allowed: false; reason: "dirty_unsaved" | "submit_in_flight" | "submit_uncertain" };

/**
 * Evaluates whether leaving the writing desk (route transition or tab close)
 * should be intercepted.
 */
export function evaluateNavigationGuard(state: UnsavedGuardState): NavigationDecision {
  if (state.submitPhase === "submitting") {
    return { allowed: false, reason: "submit_in_flight" };
  }
  if (state.submitPhase === "uncertain") {
    return { allowed: false, reason: "submit_uncertain" };
  }
  if (state.dirty) {
    return { allowed: false, reason: "dirty_unsaved" };
  }
  return { allowed: true };
}

/**
 * Returns true if a new save/publish request may be dispatched right now.
 * Prevents duplicate submissions during in-flight or uncertain states.
 */
export function canDispatchSubmit(state: UnsavedGuardState): boolean {
  return state.submitPhase !== "submitting" && state.submitPhase !== "uncertain";
}
