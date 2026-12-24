/**
 * Domain projection utilities for direct-message conversations:
 * - Deterministic inbox sorting & unread aggregation
 * - Withdrawal tombstone masking consistency (ADR 0070 §6)
 * - Reply & quote reference validation within a conversation
 */

export type ProjectedMessage = Readonly<{
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  createdAt: string;
  revokedAt: string | null;
  replyToMessageId: string | null;
  quotedMessageId: string | null;
}>;

export type ProjectedConversation = Readonly<{
  id: string;
  participantIds: readonly string[];
  unreadCount: number;
  lastActivityAt: string;
  lastMessage: ProjectedMessage | null;
}>;

export type InboxOverview = Readonly<{
  totalConversations: number;
  unreadConversations: number;
  totalUnreadMessages: number;
  mutualConversations: number;
}>;

export function normalizeWithdrawnMessage(message: ProjectedMessage): ProjectedMessage {
  if (!message.revokedAt) return message;
  return Object.freeze({
    ...message,
    body: "",
  });
}

export function sortConversationsByActivity(
  conversations: readonly ProjectedConversation[],
  mode: "recent" | "unread-first" = "recent",
): readonly ProjectedConversation[] {
  const copy = [...conversations];
  copy.sort((a, b) => {
    if (mode === "unread-first") {
      const aUnread = a.unreadCount > 0 ? 1 : 0;
      const bUnread = b.unreadCount > 0 ? 1 : 0;
      if (aUnread !== bUnread) return bUnread - aUnread;
    }
    const timeCmp = b.lastActivityAt.localeCompare(a.lastActivityAt);
    if (timeCmp !== 0) return timeCmp;
    return a.id.localeCompare(b.id);
  });
  return Object.freeze(copy);
}

export function computeInboxOverview(
  conversations: readonly ProjectedConversation[],
  viewerId: string,
  mutualIds: ReadonlySet<string>,
): InboxOverview {
  let unreadConversations = 0;
  let totalUnreadMessages = 0;
  let mutualConversations = 0;

  for (const conv of conversations) {
    if (conv.unreadCount > 0) {
      unreadConversations += 1;
      totalUnreadMessages += conv.unreadCount;
    }
    const others = conv.participantIds.filter((id) => id !== viewerId);
    if (others.some((id) => mutualIds.has(id))) {
      mutualConversations += 1;
    }
  }

  return Object.freeze({
    totalConversations: conversations.length,
    unreadConversations,
    totalUnreadMessages,
    mutualConversations,
  });
}

export function validateMessageReferences(input: {
  conversationId: string;
  replyToMessageId?: string | null;
  quotedMessageId?: string | null;
  existingMessagesById: ReadonlyMap<string, ProjectedMessage>;
}): { ok: true } | { ok: false; reason: "reply_not_found" | "quote_not_found" | "cross_conversation_reference" } {
  const { conversationId, replyToMessageId, quotedMessageId, existingMessagesById } = input;
  if (replyToMessageId) {
    const target = existingMessagesById.get(replyToMessageId);
    if (!target) return { ok: false, reason: "reply_not_found" };
    if (target.conversationId !== conversationId) {
      return { ok: false, reason: "cross_conversation_reference" };
    }
  }
  if (quotedMessageId) {
    const target = existingMessagesById.get(quotedMessageId);
    if (!target) return { ok: false, reason: "quote_not_found" };
    if (target.conversationId !== conversationId) {
      return { ok: false, reason: "cross_conversation_reference" };
    }
  }
  return { ok: true };
}
