/**
 * Cross-tab unread badge & conversation read-cursor synchronization.
 *
 * When a reader opens a conversation in one tab and marks it read, other open
 * tabs (such as the inbox or navigation chrome) receive the event immediately
 * without waiting for the next polling cycle.
 */

export type UnreadSyncEvent =
  | Readonly<{ type: "conversation-read"; actorId: string; conversationId: string; timestampMs: number }>
  | Readonly<{ type: "inbox-unread-total"; actorId: string; totalUnread: number; timestampMs: number }>
  | Readonly<{ type: "message-sent"; actorId: string; conversationId: string; timestampMs: number }>;

export type UnreadSyncTransport = Readonly<{
  postMessage: (payload: string) => void;
  subscribe: (listener: (payload: string) => void) => () => void;
}>;

export type UnreadBadgeSyncBus = Readonly<{
  publish: (event: UnreadSyncEvent) => void;
  subscribe: (handler: (event: UnreadSyncEvent) => void) => () => void;
  close: () => void;
}>;

const CHANNEL_NAME = "no-wave:messaging:unread-sync:v1";

export function parseUnreadSyncEvent(raw: string): UnreadSyncEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.actorId !== "string" || record.actorId.length === 0) return null;
    if (typeof record.timestampMs !== "number" || !Number.isFinite(record.timestampMs)) return null;

    if (record.type === "conversation-read" || record.type === "message-sent") {
      if (typeof record.conversationId !== "string" || record.conversationId.length === 0) return null;
      return Object.freeze({
        type: record.type,
        actorId: record.actorId,
        conversationId: record.conversationId,
        timestampMs: record.timestampMs,
      });
    }
    if (record.type === "inbox-unread-total") {
      if (typeof record.totalUnread !== "number" || !Number.isInteger(record.totalUnread) || record.totalUnread < 0) {
        return null;
      }
      return Object.freeze({
        type: "inbox-unread-total",
        actorId: record.actorId,
        totalUnread: record.totalUnread,
        timestampMs: record.timestampMs,
      });
    }
    return null;
  } catch {
    return null;
  }
}

export function createBrowserUnreadSyncTransport(): UnreadSyncTransport {
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    return Object.freeze({
      postMessage(payload: string) {
        channel.postMessage(payload);
      },
      subscribe(listener: (payload: string) => void) {
        const handler = (event: MessageEvent) => {
          if (typeof event.data === "string") listener(event.data);
        };
        channel.addEventListener("message", handler);
        return () => channel.removeEventListener("message", handler);
      },
    });
  }
  return Object.freeze({
    postMessage() {},
    subscribe() { return () => {}; },
  });
}

export function createUnreadBadgeSyncBus(
  actorId: string,
  transport: UnreadSyncTransport = createBrowserUnreadSyncTransport(),
): UnreadBadgeSyncBus {
  const handlers = new Set<(event: UnreadSyncEvent) => void>();
  const unsubscribeTransport = transport.subscribe((raw) => {
    const event = parseUnreadSyncEvent(raw);
    if (!event || event.actorId !== actorId) return;
    for (const handler of handlers) handler(event);
  });

  return Object.freeze({
    publish(event: UnreadSyncEvent) {
      if (event.actorId !== actorId) return;
      transport.postMessage(JSON.stringify(event));
    },
    subscribe(handler: (event: UnreadSyncEvent) => void) {
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
    close() {
      handlers.clear();
      unsubscribeTransport();
    },
  });
}
