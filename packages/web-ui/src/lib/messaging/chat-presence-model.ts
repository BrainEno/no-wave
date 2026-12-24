/**
 * Optimistic message outbox queue with idempotency keys and retry tracking.
 */

export type OutgoingMessageStatus = "queued" | "sending" | "failed" | "delivered";

export type OutgoingMessageItem = Readonly<{
  localId: string;
  idempotencyKey: string;
  conversationId: string;
  body: string;
  replyToMessageId: string | null;
  status: OutgoingMessageStatus;
  attempts: number;
  createdAtMs: number;
  lastError: string | null;
}>;

export function enqueueOutgoingMessage(
  queue: readonly OutgoingMessageItem[],
  input: {
    localId: string;
    idempotencyKey: string;
    conversationId: string;
    body: string;
    replyToMessageId?: string | null;
    nowMs?: number;
  },
): readonly OutgoingMessageItem[] {
  const item: OutgoingMessageItem = Object.freeze({
    localId: input.localId,
    idempotencyKey: input.idempotencyKey,
    conversationId: input.conversationId,
    body: input.body,
    replyToMessageId: input.replyToMessageId ?? null,
    status: "queued",
    attempts: 0,
    createdAtMs: input.nowMs ?? Date.now(),
    lastError: null,
  });
  return Object.freeze([...queue, item]);
}

export function transitionOutgoingMessage(
  queue: readonly OutgoingMessageItem[],
  localId: string,
  nextStatus: OutgoingMessageStatus,
  errorMessage?: string | null,
): readonly OutgoingMessageItem[] {
  return Object.freeze(
    queue.map((item) => {
      if (item.localId !== localId) return item;
      return Object.freeze({
        ...item,
        status: nextStatus,
        attempts: nextStatus === "sending" ? item.attempts + 1 : item.attempts,
        lastError: nextStatus === "failed" ? (errorMessage ?? "Send failed") : null,
      });
    }),
  );
}

export function pruneDeliveredMessages(
  queue: readonly OutgoingMessageItem[],
): readonly OutgoingMessageItem[] {
  return Object.freeze(queue.filter((item) => item.status !== "delivered"));
}

export function countRetryableFailures(queue: readonly OutgoingMessageItem[]): number {
  return queue.filter((item) => item.status === "failed").length;
}
