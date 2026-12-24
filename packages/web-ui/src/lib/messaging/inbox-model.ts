/**
 * Inbox view-model helpers: participant profile enrichment, mutual-follow
 * matching, search, filtering, sorting, unread totals, and relative timestamps.
 */

export type InboxParticipantProfile = Readonly<{
  id: string;
  displayName: string;
  username: string;
  isMutual?: boolean;
}>;

export type InboxConversationRow = Readonly<{
  id: string;
  participantIds: readonly string[];
  unreadCount: number;
  lastActivityAt: string;
  lastMessageBody: string;
  lastMessageSenderId: string;
  lastMessageRevokedAt?: string | null;
}>;

export type InboxFilterTab = "all" | "unread" | "mutual";
export type InboxSortMode = "recent" | "unread-first";

export type EnrichedInboxRow = Readonly<{
  row: InboxConversationRow;
  otherParticipantIds: readonly string[];
  primaryLabel: string;
  secondaryHandle: string | null;
  monogram: string;
  isMutual: boolean;
  previewText: string;
  isPreviewWithdrawn: boolean;
  isLastFromViewer: boolean;
  relativeTime: string;
}>;

export type InboxSummaryCounts = Readonly<{
  all: number;
  unreadThreads: number;
  totalUnreadMessages: number;
  mutualThreads: number;
}>;

export function initialsMonogram(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "无";
  const firstChar = Array.from(trimmed)[0];
  return firstChar ? firstChar.toUpperCase() : "无";
}

export function formatRelativeChatTime(
  iso: string,
  locale: "zh-CN" | "en",
  nowMs: number = Date.now(),
): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const diffMs = Math.max(0, nowMs - parsed);
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHour = Math.floor(diffMs / 3_600_000);
  const diffDay = Math.floor(diffMs / 86_400_000);

  if (locale === "en") {
    if (diffMin < 1) return "Just now";
    if (diffMin < 60) return `${diffMin}m ago`;
    if (diffHour < 24) return `${diffHour}h ago`;
    if (diffDay === 1) return "Yesterday";
    if (diffDay < 7) return `${diffDay}d ago`;
    return new Date(parsed).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  if (diffHour < 24) return `${diffHour} 小时前`;
  if (diffDay === 1) return "昨天";
  if (diffDay < 7) return `${diffDay} 天前`;
  const d = new Date(parsed);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function enrichInboxRows(input: {
  rows: readonly InboxConversationRow[];
  viewerId: string | null;
  profiles: ReadonlyMap<string, InboxParticipantProfile>;
  mutualUserIds: ReadonlySet<string>;
  locale: "zh-CN" | "en";
  nowMs?: number;
}): EnrichedInboxRow[] {
  const { rows, viewerId, profiles, mutualUserIds, locale, nowMs = Date.now() } = input;
  const selfLabel = locale === "en" ? "You" : "你自己";
  const withdrawnLabel = locale === "en" ? "[Message withdrawn]" : "［已撤回一条消息］";
  const emptyPreview = locale === "en" ? "No messages yet" : "尚无消息";

  return rows.map((row) => {
    const others = viewerId
      ? row.participantIds.filter((id) => id !== viewerId)
      : [...row.participantIds];

    const resolvedProfiles = others
      .map((id) => profiles.get(id))
      .filter((profile): profile is InboxParticipantProfile => profile !== undefined);

    const primaryLabel =
      resolvedProfiles.length > 0
        ? resolvedProfiles.map((p) => p.displayName || p.username).join("、")
        : others.length > 0
          ? others.join("、")
          : selfLabel;

    const secondaryHandle =
      resolvedProfiles.length === 1 && resolvedProfiles[0]?.username
        ? `@${resolvedProfiles[0].username}`
        : null;

    const isMutual = others.some(
      (id) => mutualUserIds.has(id) || Boolean(profiles.get(id)?.isMutual),
    );

    const isPreviewWithdrawn =
      typeof row.lastMessageRevokedAt === "string" && row.lastMessageRevokedAt.length > 0;
    const rawPreview = row.lastMessageBody.trim();
    const previewText = isPreviewWithdrawn
      ? withdrawnLabel
      : rawPreview.length > 0
        ? rawPreview
        : emptyPreview;

    return Object.freeze({
      row,
      otherParticipantIds: Object.freeze(others),
      primaryLabel,
      secondaryHandle,
      monogram: initialsMonogram(primaryLabel),
      isMutual,
      previewText,
      isPreviewWithdrawn,
      isLastFromViewer: Boolean(viewerId && row.lastMessageSenderId === viewerId),
      relativeTime: formatRelativeChatTime(row.lastActivityAt, locale, nowMs),
    });
  });
}

export function summarizeInbox(rows: readonly EnrichedInboxRow[]): InboxSummaryCounts {
  let unreadThreads = 0;
  let totalUnreadMessages = 0;
  let mutualThreads = 0;
  for (const item of rows) {
    if (item.row.unreadCount > 0) {
      unreadThreads += 1;
      totalUnreadMessages += item.row.unreadCount;
    }
    if (item.isMutual) mutualThreads += 1;
  }
  return Object.freeze({
    all: rows.length,
    unreadThreads,
    totalUnreadMessages,
    mutualThreads,
  });
}

export function filterAndSortInbox(input: {
  rows: readonly EnrichedInboxRow[];
  tab: InboxFilterTab;
  query: string;
  sort: InboxSortMode;
}): EnrichedInboxRow[] {
  const normalizedQuery = input.query.trim().toLowerCase();
  const filtered = input.rows.filter((item) => {
    if (input.tab === "unread" && item.row.unreadCount <= 0) return false;
    if (input.tab === "mutual" && !item.isMutual) return false;
    if (!normalizedQuery) return true;
    const haystack = [
      item.primaryLabel,
      item.secondaryHandle ?? "",
      ...item.otherParticipantIds,
      item.previewText,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (input.sort === "unread-first") {
      const aUnread = a.row.unreadCount > 0 ? 1 : 0;
      const bUnread = b.row.unreadCount > 0 ? 1 : 0;
      if (aUnread !== bUnread) return bUnread - aUnread;
    }
    const ta = Date.parse(a.row.lastActivityAt);
    const tb = Date.parse(b.row.lastActivityAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return tb - ta;
    }
    return b.row.id.localeCompare(a.row.id);
  });
  return sorted;
}

export function computeInboxSignature(rows: readonly InboxConversationRow[]): string {
  return rows
    .map(
      (r) =>
        `${r.id}:${r.unreadCount}:${r.lastActivityAt}:${r.lastMessageSenderId}:${r.lastMessageRevokedAt ?? ""}:${r.lastMessageBody.slice(0, 24)}`,
    )
    .join("|");
}
