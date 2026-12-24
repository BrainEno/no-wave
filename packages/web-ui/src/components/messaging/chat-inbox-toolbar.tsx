import type { Locale } from "@/lib/content.ts";
import type {
  InboxFilterTab,
  InboxSortMode,
  InboxSummaryCounts,
} from "@/lib/messaging/inbox-model.ts";
import {
  formatSyncStatusLabel,
  type LiveSyncSnapshot,
} from "@/lib/messaging/live-sync.ts";

export function ChatInboxToolbar({
  locale,
  summary,
  tab,
  onTabChange,
  query,
  onQueryChange,
  sort,
  onSortChange,
  syncSnapshot,
  onRefresh,
}: {
  locale: Locale;
  summary: InboxSummaryCounts;
  tab: InboxFilterTab;
  onTabChange: (tab: InboxFilterTab) => void;
  query: string;
  onQueryChange: (query: string) => void;
  sort: InboxSortMode;
  onSortChange: (sort: InboxSortMode) => void;
  syncSnapshot: LiveSyncSnapshot;
  onRefresh: () => void;
}) {
  const isEn = locale === "en";
  const tabs: ReadonlyArray<{ id: InboxFilterTab; label: string; count: number }> = [
    { id: "all", label: isEn ? "All" : "全部对话", count: summary.all },
    { id: "unread", label: isEn ? "Unread" : "未读", count: summary.unreadThreads },
    { id: "mutual", label: isEn ? "Mutuals" : "互关好友", count: summary.mutualThreads },
  ];

  return (
    <section className="nw-chat-toolbar" aria-label={isEn ? "Inbox filters" : "收件箱筛选"}>
      <div className="nw-chat-toolbar-top">
        <div className="nw-chat-tabs" role="tablist" aria-label={isEn ? "Conversation filter" : "会话分类"}>
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`nw-chat-tab${tab === item.id ? " is-active" : ""}`}
              onClick={() => onTabChange(item.id)}
            >
              <span>{item.label}</span>
              <span className="nw-chat-tab-count">{item.count}</span>
            </button>
          ))}
        </div>

        <div className="nw-chat-sync-meta" aria-live="polite">
          <span className={`nw-sync-dot is-${syncSnapshot.status}`} aria-hidden="true" />
          <span className="nw-m">{formatSyncStatusLabel(locale, syncSnapshot)}</span>
          <button
            type="button"
            className="nw-btn nw-chat-refresh-btn"
            onClick={onRefresh}
            disabled={syncSnapshot.status === "syncing"}
          >
            {isEn ? "Refresh" : "刷新"}
          </button>
        </div>
      </div>

      <div className="nw-chat-toolbar-controls">
        <label className="nw-chat-search-wrap">
          <span className="nw-sr">{isEn ? "Search conversations" : "搜索会话或消息内容"}</span>
          <input
            type="search"
            className="nw-chat-search-input"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={isEn ? "Search by reader, @handle, or message…" : "按作者昵称、@用户名或消息关键词搜索…"}
          />
        </label>

        <label className="nw-chat-sort-wrap">
          <span className="nw-m">{isEn ? "Sort" : "排序"}</span>
          <select
            className="nw-chat-sort-select"
            value={sort}
            onChange={(event) => onSortChange(event.target.value as InboxSortMode)}
          >
            <option value="recent">{isEn ? "Most recent" : "最近活跃"}</option>
            <option value="unread-first">{isEn ? "Unread first" : "未读优先"}</option>
          </select>
        </label>
      </div>
    </section>
  );
}
