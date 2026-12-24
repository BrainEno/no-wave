import type { Locale } from "@/lib/content.ts";
import type {
  NotificationCategory,
  NotificationCategoryCounts,
} from "@/lib/notifications/notification-grouping.ts";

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
  const isEn = locale === "en";
  const items: ReadonlyArray<{ id: NotificationCategory; label: string }> = [
    { id: "all", label: isEn ? "All" : "全部" },
    { id: "comment", label: isEn ? "Comments" : "评论" },
    { id: "follow", label: isEn ? "Follows" : "关注" },
    { id: "message", label: isEn ? "Messages" : "私信" },
    { id: "system", label: isEn ? "System" : "系统" },
  ];

  return (
    <div className="nw-notif-digest-bar" role="tablist" aria-label={isEn ? "Notification categories" : "通知分类"}>
      {items.map((item) => {
        const stat = counts[item.id];
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === item.id}
            className={`nw-chat-tab${activeCategory === item.id ? " is-active" : ""}`}
            onClick={() => onCategoryChange(item.id)}
          >
            <span>{item.label}</span>
            <span className="nw-chat-tab-count">
              {stat.unread > 0 ? `${stat.unread}/${stat.total}` : stat.total}
            </span>
          </button>
        );
      })}
    </div>
  );
}
