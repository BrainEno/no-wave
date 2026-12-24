import { useState } from "react";
import type { Locale } from "@/lib/content.ts";
import type { NotificationCluster, NotificationRecord } from "@/lib/notifications/notification-grouping.ts";

export function NotificationClusterCard<T extends NotificationRecord>({
  cluster,
  locale,
  renderItem,
}: {
  cluster: NotificationCluster<T>;
  locale: Locale;
  renderItem: (item: T) => React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(cluster.items.length <= 1);
  const isEn = locale === "en";
  const count = cluster.items.length;

  const categoryLabel = (() => {
    if (isEn) {
      if (cluster.category === "comment") return "Comments";
      if (cluster.category === "follow") return "Follows";
      if (cluster.category === "message") return "Messages";
      return "System";
    }
    if (cluster.category === "comment") return "评论动态";
    if (cluster.category === "follow") return "关注动态";
    if (cluster.category === "message") return "私信动态";
    return "系统通知";
  })();

  if (count === 1) {
    return <div className="nw-notif-cluster-single">{renderItem(cluster.items[0]!)}</div>;
  }

  return (
    <section className={`nw-notif-cluster${cluster.unreadCount > 0 ? " is-unread" : ""}`}>
      <header className="nw-notif-cluster-head">
        <span className="nw-m">
          {categoryLabel} · {isEn ? `${count} updates` : `${count} 条合并动态`}
          {cluster.unreadCount > 0
            ? (isEn ? ` (${cluster.unreadCount} unread)` : `（${cluster.unreadCount} 条未读）`)
            : ""}
        </span>
        <button
          type="button"
          className="nw-chat-inline-action"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (isEn ? "Collapse" : "收起") : (isEn ? "Expand" : "展开")}
        </button>
      </header>
      {expanded ? (
        <div className="nw-notif-cluster-body">
          {cluster.items.map((item) => (
            <div key={item.id}>{renderItem(item)}</div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
