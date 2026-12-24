import assert from "node:assert/strict";
import test from "node:test";
import { createSocialObservability } from "./social-observability.ts";
import { createSocialDeltaTracker } from "./social-telemetry-bridge.ts";
import {
  evaluateSocialNotificationDispatch,
  planCommentNotificationRecipients,
} from "../domain/notification-dispatch-rules.ts";

test("social delta tracker computes exact window deltas and survives counter resets", () => {
  const obs1 = createSocialObservability();
  const tracker = createSocialDeltaTracker(1_000);

  obs1.observeMessageSent({ outcome: "ok" });
  obs1.observeMessageSent({ outcome: "error" });
  obs1.observeCommentMutation({ action: "create", outcome: "ok" });

  const w1 = tracker.sample(obs1.snapshot(), 61_000);
  assert.equal(w1.messagingOperations, 2);
  assert.equal(w1.messagingErrors, 1);
  assert.equal(w1.commentMutations, 1);

  obs1.observeMessageSent({ outcome: "ok", hasReply: true });
  obs1.observeFollowMutation({ action: "follow", outcome: "error" });
  const w2 = tracker.sample(obs1.snapshot(), 121_000);
  assert.equal(w2.messagingOperations, 1);
  assert.equal(w2.messagingErrors, 0);
  assert.equal(w2.socialGraphErrors, 1);
  assert.equal(w2.commentMutations, 0);

  // Simulate process restart (fresh counters lower than previous)
  const obsFresh = createSocialObservability();
  obsFresh.observeCommentMutation({ action: "delete", outcome: "error" });
  const w3 = tracker.sample(obsFresh.snapshot(), 181_000);
  assert.equal(w3.commentMutations, 1);
  assert.equal(w3.commentErrors, 1);
});

test("notification dispatch rules suppress self, blocked, and flapping follows", () => {
  const selfRes = evaluateSocialNotificationDispatch({
    candidate: { recipientId: "u1", actorId: "u1", kind: "user.followed", targetId: "u1", createdAtMs: 1000 },
    blockedUserIds: new Set(),
  });
  assert.deepEqual(selfRes, { dispatch: false, reason: "self-action" });

  const blockedRes = evaluateSocialNotificationDispatch({
    candidate: { recipientId: "u2", actorId: "u1", kind: "message.received", targetId: "m1", createdAtMs: 1000 },
    blockedUserIds: new Set(["u1"]),
  });
  assert.deepEqual(blockedRes, { dispatch: false, reason: "blocked" });

  const recent = new Map([["user.followed:u2:u1:u2", 10_000]]);
  const flapRes = evaluateSocialNotificationDispatch({
    candidate: { recipientId: "u2", actorId: "u1", kind: "user.followed", targetId: "u2", createdAtMs: 20_000 },
    blockedUserIds: new Set(),
    recentSentAtByKey: recent,
    flapCooldownMs: 60_000,
  });
  assert.deepEqual(flapRes, { dispatch: false, reason: "rate-deduped" });

  const recipients = planCommentNotificationRecipients({
    commentAuthorId: "reader-2",
    articleAuthorId: "author-1",
    parentCommentAuthorId: "reader-1",
    blockedByRecipient: new Map([["author-1", new Set(["reader-2"])]]),
  });
  assert.deepEqual(recipients, [{ recipientId: "reader-1", kind: "comment.reply" }]);
});
