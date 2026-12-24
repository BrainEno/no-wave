export type NotificationCategory = "all" | "comment" | "follow" | "message" | "system";

export type NotificationRecord = Readonly<{
  id: string;
  kind: string;
  read: boolean;
  createdAt: string;
  targetSlug?: string | null;
  actorId?: string | null;
}>;

export type NotificationCategoryCounts = Readonly<Record<NotificationCategory, { total: number; unread: number }>>;

export type NotificationCluster<T extends NotificationRecord> = Readonly<{
  clusterId: string;
  category: Exclude<NotificationCategory, "all">;
  items: readonly T[];
  unreadCount: number;
  latestAt: string;
}>;

export function classifyNotificationCategory(kind: string): Exclude<NotificationCategory, "all"> {
  const lower = kind.toLowerCase();
  if (lower.includes("comment") || lower.includes("reply")) return "comment";
  if (lower.includes("follow")) return "follow";
  if (lower.includes("message") || lower.includes("conversation") || lower.includes("dm")) return "message";
  return "system";
}

export function summarizeNotificationCategories(
  items: readonly NotificationRecord[],
): NotificationCategoryCounts {
  const counts: Record<NotificationCategory, { total: number; unread: number }> = {
    all: { total: 0, unread: 0 },
    comment: { total: 0, unread: 0 },
    follow: { total: 0, unread: 0 },
    message: { total: 0, unread: 0 },
    system: { total: 0, unread: 0 },
  };

  for (const item of items) {
    const category = classifyNotificationCategory(item.kind);
    counts.all.total += 1;
    counts[category].total += 1;
    if (!item.read) {
      counts.all.unread += 1;
      counts[category].unread += 1;
    }
  }

  return Object.freeze(counts);
}

export function clusterNotifications<T extends NotificationRecord>(
  items: readonly T[],
  options?: { category?: NotificationCategory; windowMs?: number },
): readonly NotificationCluster<T>[] {
  const categoryFilter = options?.category ?? "all";
  const windowMs = options?.windowMs ?? 30 * 60_000;
  const filtered = items.filter((item) =>
    categoryFilter === "all" ? true : classifyNotificationCategory(item.kind) === categoryFilter,
  );

  const clusters: Array<{
    clusterId: string;
    category: Exclude<NotificationCategory, "all">;
    groupKey: string;
    items: T[];
    unreadCount: number;
    latestAt: string;
    latestMs: number;
  }> = [];

  for (const item of filtered) {
    const category = classifyNotificationCategory(item.kind);
    const groupKey = `${category}:${item.targetSlug ?? item.kind}`;
    const itemMs = Date.parse(item.createdAt) || 0;
    const prev = clusters[clusters.length - 1];

    if (prev && prev.groupKey === groupKey && Math.abs(prev.latestMs - itemMs) <= windowMs) {
      prev.items.push(item);
      if (!item.read) prev.unreadCount += 1;
      if (itemMs > prev.latestMs) {
        prev.latestMs = itemMs;
        prev.latestAt = item.createdAt;
      }
    } else {
      clusters.push({
        clusterId: `cluster-${item.id}`,
        category,
        groupKey,
        items: [item],
        unreadCount: item.read ? 0 : 1,
        latestAt: item.createdAt,
        latestMs: itemMs,
      });
    }
  }

  return Object.freeze(
    clusters.map((c) =>
      Object.freeze({
        clusterId: c.clusterId,
        category: c.category,
        items: Object.freeze(c.items),
        unreadCount: c.unreadCount,
        latestAt: c.latestAt,
      }),
    ),
  );
}
