import type { ThreadMessageRecord } from "./thread-model.ts";

export type MessageSearchFilter = Readonly<{
  query: string;
  senderId?: string | null;
  onlyReplies?: boolean;
  includeWithdrawn?: boolean;
}>;

export type MessageHighlightSegment = Readonly<{
  text: string;
  matched: boolean;
}>;

export type MessageSearchMatch = Readonly<{
  messageId: string;
  indexInThread: number;
  snippet: string;
  matchCount: number;
}>;

export type MessageSearchResult = Readonly<{
  query: string;
  matches: readonly MessageSearchMatch[];
  matchedIds: ReadonlySet<string>;
  totalOccurrences: number;
}>;

export function normalizeSearchQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

export function splitHighlightSegments(
  text: string,
  rawQuery: string,
): readonly MessageHighlightSegment[] {
  const needle = normalizeSearchQuery(rawQuery);
  if (!needle || text.length === 0) {
    return text.length > 0 ? [{ text, matched: false }] : [];
  }
  const lower = text.toLowerCase();
  const segments: MessageHighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const idx = lower.indexOf(needle, cursor);
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), matched: false });
      break;
    }
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), matched: false });
    }
    segments.push({ text: text.slice(idx, idx + needle.length), matched: true });
    cursor = idx + needle.length;
  }

  return segments;
}

export function buildMatchSnippet(
  body: string,
  rawQuery: string,
  radius = 36,
): string {
  const clean = body.replace(/\s+/g, " ").trim();
  const needle = normalizeSearchQuery(rawQuery);
  if (!needle || clean.length <= radius * 2 + needle.length) {
    return clean;
  }
  const idx = clean.toLowerCase().indexOf(needle);
  if (idx === -1) {
    return `${clean.slice(0, radius * 2)}…`;
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(clean.length, idx + needle.length + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

export function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  const lower = text.toLowerCase();
  let count = 0;
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

export function searchThreadMessages(
  messages: readonly ThreadMessageRecord[],
  filter: MessageSearchFilter,
): MessageSearchResult {
  const needle = normalizeSearchQuery(filter.query);
  const matches: MessageSearchMatch[] = [];
  const matchedIds = new Set<string>();
  let totalOccurrences = 0;

  messages.forEach((message, indexInThread) => {
    if (!filter.includeWithdrawn && message.revokedAt !== null) return;
    if (filter.senderId && message.senderId !== filter.senderId) return;
    if (filter.onlyReplies && !message.replyToMessageId && !message.quotedMessageId) return;

    if (needle.length === 0) {
      if (filter.senderId || filter.onlyReplies) {
        matchedIds.add(message.id);
        matches.push({
          messageId: message.id,
          indexInThread,
          snippet: buildMatchSnippet(message.body, ""),
          matchCount: 1,
        });
        totalOccurrences += 1;
      }
      return;
    }

    const occurrences = countOccurrences(message.body, needle);
    if (occurrences > 0) {
      matchedIds.add(message.id);
      matches.push({
        messageId: message.id,
        indexInThread,
        snippet: buildMatchSnippet(message.body, needle),
        matchCount: occurrences,
      });
      totalOccurrences += occurrences;
    }
  });

  return Object.freeze({
    query: needle,
    matches: Object.freeze(matches),
    matchedIds,
    totalOccurrences,
  });
}

export function stepSearchMatchIndex(
  currentIndex: number,
  totalMatches: number,
  direction: "next" | "prev",
): number {
  if (totalMatches <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= totalMatches) {
    return direction === "next" ? 0 : totalMatches - 1;
  }
  if (direction === "next") {
    return (currentIndex + 1) % totalMatches;
  }
  return (currentIndex - 1 + totalMatches) % totalMatches;
}
