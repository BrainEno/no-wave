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
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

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
  const copy = getSocialChatCommentsCopy(locale).chatInbox;
  const tabs: ReadonlyArray<{ id: InboxFilterTab; label: string; count: number }> = [
    { id: "all", label: copy.all, count: summary.all },
    { id: "unread", label: copy.unread, count: summary.unreadThreads },
    { id: "mutual", label: copy.mutual, count: summary.mutualThreads },
  ];

  return (
    <section className="nw-chat-toolbar" aria-label={copy.toolbarAria}>
      <div className="nw-chat-toolbar-top">
        <div className="nw-chat-tabs" role="tablist" aria-label={copy.tablistAria}>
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
            {copy.refresh}
          </button>
        </div>
      </div>

      <div className="nw-chat-toolbar-controls">
        <label className="nw-chat-search-wrap">
          <span className="nw-sr">{copy.searchSr}</span>
          <input
            type="search"
            className="nw-chat-search-input"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={copy.searchPlaceholder}
          />
        </label>

        <label className="nw-chat-sort-wrap">
          <span className="nw-m">{copy.sortLabel}</span>
          <select
            className="nw-chat-sort-select"
            value={sort}
            onChange={(event) => onSortChange(event.target.value as InboxSortMode)}
          >
            <option value="recent">{copy.sortRecent}</option>
            <option value="unread-first">{copy.sortUnreadFirst}</option>
          </select>
        </label>
      </div>
    </section>
  );
}
