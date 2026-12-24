import assert from "node:assert/strict";
import test from "node:test";
import {
  countRetryableFailures,
  enqueueOutgoingMessage,
  pruneDeliveredMessages,
  transitionOutgoingMessage,
} from "./chat-presence-model.ts";

test("optimistic outgoing message queue tracks attempts, failures, and delivery pruning", () => {
  let queue = enqueueOutgoingMessage([], {
    localId: "l1",
    idempotencyKey: "idem-1",
    conversationId: "c1",
    body: "Hello",
    nowMs: 1000,
  });
  queue = transitionOutgoingMessage(queue, "l1", "sending");
  assert.equal(queue[0]?.attempts, 1);

  queue = transitionOutgoingMessage(queue, "l1", "failed", "Network timeout");
  assert.equal(countRetryableFailures(queue), 1);
  assert.equal(queue[0]?.lastError, "Network timeout");

  queue = transitionOutgoingMessage(queue, "l1", "sending");
  assert.equal(queue[0]?.attempts, 2);
  queue = transitionOutgoingMessage(queue, "l1", "delivered");
  assert.equal(pruneDeliveredMessages(queue).length, 0);
});
