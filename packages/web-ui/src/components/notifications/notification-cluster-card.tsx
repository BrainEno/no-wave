import { useState } from "react";
import type { Locale } from "@/lib/content.ts";
import type { NotificationCluster, NotificationRecord } from "@/lib/notifications/notification-grouping.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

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
  const copy = getSocialChatCommentsCopy(locale).notifications;
  const count = cluster.items.length;
  const categoryLabel = copy.clusterCategory(cluster.category);

  if (count === 1) {
    return <div className="nw-notif-cluster-single">{renderItem(cluster.items[0]!)}</div>;
  }

  return (
    <section className={`nw-notif-cluster${cluster.unreadCount > 0 ? " is-unread" : ""}`}>
      <header className="nw-notif-cluster-head">
        <span className="nw-m">
          {categoryLabel} · {copy.clusterUpdates(count)}
          {cluster.unreadCount > 0 ? copy.clusterUnread(cluster.unreadCount) : ""}
        </span>
        <button
          type="button"
          className="nw-chat-inline-action"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? copy.collapse : copy.expand}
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
