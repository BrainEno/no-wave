/**
 * Thread presentation model: chronological message grouping, calendar-day
 * dividers, unread boundary markers, reply/quote reference resolution, and
 * composer length guards.
 */

export type ThreadMessageRecord = Readonly<{
  id: string;
  senderId: string;
  body: string;
  createdAt: string;
  revokedAt: string | null;
  replyToMessageId?: string | null;
  quotedMessageId?: string | null;
}>;

export type ResolvedQuotePreview = Readonly<{
  targetId: string;
  senderId: string | null;
  snippet: string;
  state: "present" | "withdrawn" | "missing";
}>;

export type ThreadRenderEntry =
  | Readonly<{
      kind: "day-divider";
      key: string;
      dayKey: string;
      label: string;
    }>
  | Readonly<{
      kind: "unread-divider";
      key: string;
      unreadCount: number;
    }>
  | Readonly<{
      kind: "message";
      key: string;
      message: ThreadMessageRecord;
      isOwn: boolean;
      isWithdrawn: boolean;
      groupedWithPrevious: boolean;
      groupedWithNext: boolean;
      quote: ResolvedQuotePreview | null;
    }>;

export const MESSAGE_GROUP_WINDOW_MS = 5 * 60_000;
export const MESSAGE_MAX_CHARS = 4_000;
export const MESSAGE_WARN_CHARS = 3_600;

function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatThreadDayLabel(
  iso: string,
  locale: "zh-CN" | "en",
  nowMs: number = Date.now(),
): { dayKey: string; label: string } {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return { dayKey: "unknown", label: locale === "en" ? "Earlier" : "更早" };
  }
  const date = new Date(parsed);
  const now = new Date(nowMs);
  const yesterday = new Date(nowMs - 86_400_000);
  const key = localDayKey(date);

  if (key === localDayKey(now)) {
    return { dayKey: key, label: locale === "en" ? "Today" : "今天" };
  }
  if (key === localDayKey(yesterday)) {
    return { dayKey: key, label: locale === "en" ? "Yesterday" : "昨天" };
  }
  if (locale === "en") {
    return {
      dayKey: key,
      label: date.toLocaleDateString("en-US", {
        year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
        month: "short",
        day: "numeric",
      }),
    };
  }
  const yearPrefix = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}年`;
  return {
    dayKey: key,
    label: `${yearPrefix}${date.getMonth() + 1}月${date.getDate()}日`,
  };
}

export function resolveMessageQuote(
  message: ThreadMessageRecord,
  byId: ReadonlyMap<string, ThreadMessageRecord>,
  locale: "zh-CN" | "en",
): ResolvedQuotePreview | null {
  const targetId = message.replyToMessageId || message.quotedMessageId || null;
  if (!targetId) return null;
  const target = byId.get(targetId);
  if (!target) {
    return Object.freeze({
      targetId,
      senderId: null,
      snippet: locale === "en" ? "Earlier message (not loaded)" : "更早的消息（尚未加载）",
      state: "missing",
    });
  }
  if (typeof target.revokedAt === "string" && target.revokedAt.length > 0) {
    return Object.freeze({
      targetId,
      senderId: target.senderId,
      snippet: locale === "en" ? "Message withdrawn" : "原消息已撤回",
      state: "withdrawn",
    });
  }
  const clean = target.body.replace(/\s+/g, " ").trim();
  const snippet = clean.length > 100 ? `${clean.slice(0, 99)}…` : clean;
  return Object.freeze({
    targetId,
    senderId: target.senderId,
    snippet,
    state: "present",
  });
}

export function buildThreadTimeline(input: {
  messages: readonly ThreadMessageRecord[];
  viewerId: string | null;
  locale: "zh-CN" | "en";
  firstUnreadMessageId?: string | null;
  unreadCount?: number;
  nowMs?: number;
}): ThreadRenderEntry[] {
  const {
    messages,
    viewerId,
    locale,
    firstUnreadMessageId = null,
    unreadCount = 0,
    nowMs = Date.now(),
  } = input;
  const byId = new Map<string, ThreadMessageRecord>();
  for (const msg of messages) byId.set(msg.id, msg);

  const entries: ThreadRenderEntry[] = [];
  let currentDayKey = "";

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    const prev = i > 0 ? messages[i - 1]! : null;
    const next = i + 1 < messages.length ? messages[i + 1]! : null;

    const { dayKey, label } = formatThreadDayLabel(msg.createdAt, locale, nowMs);
    const dayChanged = dayKey !== currentDayKey;
    if (dayChanged) {
      currentDayKey = dayKey;
      entries.push(
        Object.freeze({
          kind: "day-divider",
          key: `day-${dayKey}-${msg.id}`,
          dayKey,
          label,
        }),
      );
    }

    const isUnreadBoundary =
      firstUnreadMessageId !== null && msg.id === firstUnreadMessageId && unreadCount > 0;
    if (isUnreadBoundary) {
      entries.push(
        Object.freeze({
          kind: "unread-divider",
          key: `unread-${msg.id}`,
          unreadCount,
        }),
      );
    }

    const currTs = Date.parse(msg.createdAt);
    const prevTs = prev ? Date.parse(prev.createdAt) : Number.NaN;
    const nextTs = next ? Date.parse(next.createdAt) : Number.NaN;
    const nextDay = next ? formatThreadDayLabel(next.createdAt, locale, nowMs).dayKey : "";

    const groupedWithPrevious =
      !dayChanged &&
      !isUnreadBoundary &&
      prev !== null &&
      prev.senderId === msg.senderId &&
      Number.isFinite(currTs) &&
      Number.isFinite(prevTs) &&
      currTs - prevTs <= MESSAGE_GROUP_WINDOW_MS;

    const nextIsUnreadBoundary =
      next !== null && firstUnreadMessageId !== null && next.id === firstUnreadMessageId;
    const groupedWithNext =
      next !== null &&
      !nextIsUnreadBoundary &&
      nextDay === dayKey &&
      next.senderId === msg.senderId &&
      Number.isFinite(currTs) &&
      Number.isFinite(nextTs) &&
      nextTs - currTs <= MESSAGE_GROUP_WINDOW_MS;

    entries.push(
      Object.freeze({
        kind: "message",
        key: msg.id,
        message: msg,
        isOwn: Boolean(viewerId && msg.senderId === viewerId),
        isWithdrawn: typeof msg.revokedAt === "string" && msg.revokedAt.length > 0,
        groupedWithPrevious,
        groupedWithNext,
        quote: resolveMessageQuote(msg, byId, locale),
      }),
    );
  }

  return entries;
}

export function mergeIncomingMessages(
  existing: readonly ThreadMessageRecord[],
  incoming: readonly ThreadMessageRecord[],
): {
  messages: ThreadMessageRecord[];
  addedCount: number;
  updatedCount: number;
  firstNewId: string | null;
} {
  const byId = new Map<string, ThreadMessageRecord>();
  const existingIds = new Set<string>();
  for (const item of existing) {
    byId.set(item.id, item);
    existingIds.add(item.id);
  }
  let addedCount = 0;
  let updatedCount = 0;
  let firstNewId: string | null = null;
  for (const item of incoming) {
    const previous = byId.get(item.id);
    if (!existingIds.has(item.id)) {
      addedCount += 1;
      if (firstNewId === null) firstNewId = item.id;
    } else if (
      previous &&
      (previous.body !== item.body ||
        previous.revokedAt !== item.revokedAt ||
        previous.replyToMessageId !== item.replyToMessageId ||
        previous.quotedMessageId !== item.quotedMessageId)
    ) {
      updatedCount += 1;
    }
    byId.set(item.id, item);
  }
  const merged = [...byId.values()].sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
  return { messages: merged, addedCount, updatedCount, firstNewId };
}

export function evaluateDraftLength(draft: string): Readonly<{
  length: number;
  remaining: number;
  status: "ok" | "warning" | "exceeded";
}> {
  const length = draft.length;
  const remaining = MESSAGE_MAX_CHARS - length;
  const status =
    length > MESSAGE_MAX_CHARS
      ? "exceeded"
      : length >= MESSAGE_WARN_CHARS
        ? "warning"
        : "ok";
  return Object.freeze({ length, remaining, status });
}
