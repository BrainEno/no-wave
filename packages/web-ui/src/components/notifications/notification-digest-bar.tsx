import type { Locale } from "@/lib/content.ts";
import type {
  NotificationCategory,
  NotificationCategoryCounts,
} from "@/lib/notifications/notification-grouping.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

const CATEGORIES: readonly NotificationCategory[] = [
  "all",
  "comment",
  "follow",
  "message",
  "system",
];

export function NotificationDigestBar({
  locale,
  counts,
  activeCategory,
  onCategoryChange,
}: {
  locale: Locale;
  counts: NotificationCategoryCounts;
  activeCategory: NotificationCategory;
  onCategoryChange: (category: NotificationCategory) => void;
}) {
  const copy = getSocialChatCommentsCopy(locale).notifications;

  return (
    <div className="nw-notif-digest-bar" role="tablist" aria-label={copy.tablistAria}>
      {CATEGORIES.map((id) => {
        const stat = counts[id];
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeCategory === id}
            className={`nw-chat-tab${activeCategory === id ? " is-active" : ""}`}
            onClick={() => onCategoryChange(id)}
          >
            <span>{copy.categoryTab(id)}</span>
            <span className="nw-chat-tab-count">
              {stat.unread > 0 ? `${stat.unread}/${stat.total}` : stat.total}
            </span>
          </button>
        );
      })}
    </div>
  );
}
