import { classifyNotificationCategory, type NotificationCategory, type NotificationRecord } from "./notification-grouping.ts";

export type NotificationListState<T extends NotificationRecord> = Readonly<{
  items: readonly T[];
  unreadCount: number;
}>;

export function applyMarkReadOptimistic<T extends NotificationRecord>(
  state: NotificationListState<T>,
  targetId: string,
): { previous: NotificationListState<T>; next: NotificationListState<T>; changed: boolean } {
  let changed = false;
  const nextItems = state.items.map((item) => {
    if (item.id === targetId && !item.read) {
      changed = true;
      return { ...item, read: true };
    }
    return item;
  });
  if (!changed) return { previous: state, next: state, changed: false };
  return {
    previous: state,
    next: Object.freeze({
      items: Object.freeze(nextItems),
      unreadCount: Math.max(0, state.unreadCount - 1),
    }),
    changed: true,
  };
}

export function applyMarkCategoryReadOptimistic<T extends NotificationRecord>(
  state: NotificationListState<T>,
  category: NotificationCategory,
): { previous: NotificationListState<T>; next: NotificationListState<T>; markedIds: readonly string[] } {
  const markedIds: string[] = [];
  const nextItems = state.items.map((item) => {
    const matches = category === "all" || classifyNotificationCategory(item.kind) === category;
    if (matches && !item.read) {
      markedIds.push(item.id);
      return { ...item, read: true };
    }
    return item;
  });
  if (markedIds.length === 0) {
    return { previous: state, next: state, markedIds: Object.freeze([]) };
  }
  return {
    previous: state,
    next: Object.freeze({
      items: Object.freeze(nextItems),
      unreadCount: Math.max(0, state.unreadCount - markedIds.length),
    }),
    markedIds: Object.freeze(markedIds),
  };
}
