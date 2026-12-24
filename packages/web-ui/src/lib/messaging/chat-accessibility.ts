import type { Locale } from "@/lib/content.ts";

/**
 * Accessible ARIA live-region announcements (ZH/EN) for online chat,
 * mutual-follow relationship updates, and article comment interactions.
 */

export function announceIncomingMessages(count: number, locale: Locale): string {
  if (count <= 0) return "";
  if (locale === "en") {
    return count === 1 ? "1 new message received." : `${count} new messages received.`;
  }
  return `收到 ${count} 条新消息。`;
}

export function announceMessageWithdrawn(locale: Locale): string {
  return locale === "en" ? "Message withdrawn." : "已撤回一条消息。";
}

export function announceRelationshipChange(input: {
  displayName: string;
  nextStatus: "mutual" | "following" | "followed_by" | "none";
  locale: Locale;
}): string {
  const { displayName, nextStatus, locale } = input;
  if (locale === "en") {
    switch (nextStatus) {
      case "mutual":
        return `You and ${displayName} now follow each other.`;
      case "following":
        return `Now following ${displayName}.`;
      case "followed_by":
      case "none":
        return `Unfollowed ${displayName}.`;
    }
  }
  switch (nextStatus) {
    case "mutual":
      return `已与 ${displayName} 互相关注。`;
    case "following":
      return `已关注 ${displayName}。`;
    case "followed_by":
    case "none":
      return `已取消关注 ${displayName}。`;
  }
}

export function announceCommentAction(
  action: "replied" | "edited" | "deleted" | "copied-link",
  locale: Locale,
): string {
  if (locale === "en") {
    switch (action) {
      case "replied": return "Reply posted.";
      case "edited": return "Comment updated.";
      case "deleted": return "Comment deleted.";
      case "copied-link": return "Comment link copied to clipboard.";
    }
  }
  switch (action) {
    case "replied": return "回复已发布。";
    case "edited": return "评论已更新。";
    case "deleted": return "评论已删除。";
    case "copied-link": return "评论直达链接已复制。";
  }
}
