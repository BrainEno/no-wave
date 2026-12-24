import type { Locale } from "@/lib/content.ts";
import type {
  InteractionsTab,
  ProfileSortMode,
} from "@/lib/social/interactions-filter.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function InteractionsTabs({
  locale,
  activeTab,
  onTabChange,
  counts,
  query,
  onQueryChange,
  sort,
  onSortChange,
}: {
  locale: Locale;
  activeTab: InteractionsTab;
  onTabChange: (tab: InteractionsTab) => void;
  counts: Readonly<{
    mutuals: number;
    following: number;
    followers: number;
    comments: number;
  }>;
  query: string;
  onQueryChange: (value: string) => void;
  sort: ProfileSortMode;
  onSortChange: (sort: ProfileSortMode) => void;
}) {
  const copy = getSocialChatCommentsCopy(locale).interactionsTabs;
  const tabs: ReadonlyArray<{ id: InteractionsTab; label: string; count: number }> = [
    { id: "mutuals", label: copy.mutuals, count: counts.mutuals },
    { id: "following", label: copy.following, count: counts.following },
    { id: "followers", label: copy.followers, count: counts.followers },
    { id: "comments", label: copy.comments, count: counts.comments },
  ];

  return (
    <section className="nw-social-toolbar" aria-label={copy.toolbarAria}>
      <div className="nw-chat-tabs" role="tablist" aria-label={copy.tablistAria}>
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={activeTab === item.id}
            className={`nw-chat-tab${activeTab === item.id ? " is-active" : ""}`}
            onClick={() => onTabChange(item.id)}
          >
            <span>{item.label}</span>
            <span className="nw-chat-tab-count">{item.count}</span>
          </button>
        ))}
      </div>

      <div className="nw-chat-toolbar-controls">
        <label className="nw-chat-search-wrap">
          <span className="nw-sr">
            {activeTab === "comments" ? copy.searchCommentsSr : copy.searchAuthorsSr}
          </span>
          <input
            type="search"
            className="nw-chat-search-input"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={
              activeTab === "comments"
                ? copy.searchCommentsPlaceholder
                : copy.searchAuthorsPlaceholder
            }
          />
        </label>

        {activeTab !== "comments" ? (
          <label className="nw-chat-sort-wrap">
            <span className="nw-m">{copy.sortLabel}</span>
            <select
              className="nw-chat-sort-select"
              value={sort}
              onChange={(event) => onSortChange(event.target.value as ProfileSortMode)}
            >
              <option value="recent">{copy.sortRecent}</option>
              <option value="followers">{copy.sortFollowers}</option>
              <option value="name">{copy.sortName}</option>
            </select>
          </label>
        ) : null}
      </div>
    </section>
  );
}
