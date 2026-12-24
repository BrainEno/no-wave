import type { Locale } from "@/lib/content.ts";
import type {
  InteractionsTab,
  ProfileSortMode,
} from "@/lib/social/interactions-filter.ts";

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
  const isEn = locale === "en";
  const tabs: ReadonlyArray<{ id: InteractionsTab; label: string; count: number }> = [
    { id: "mutuals", label: isEn ? "Mutual follows" : "互相关注", count: counts.mutuals },
    { id: "following", label: isEn ? "Following" : "我关注的人", count: counts.following },
    { id: "followers", label: isEn ? "Followers" : "关注我的人", count: counts.followers },
    { id: "comments", label: isEn ? "My comments" : "我写的评论", count: counts.comments },
  ];

  return (
    <section className="nw-social-toolbar" aria-label={isEn ? "Social filters" : "互动与关系筛选"}>
      <div className="nw-chat-tabs" role="tablist" aria-label={isEn ? "Relationship views" : "关系视图"}>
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
            {activeTab === "comments"
              ? isEn
                ? "Search my comments"
                : "搜索我的评论或作品标题"
              : isEn
                ? "Search authors"
                : "搜索作者昵称、@用户名或简介"}
          </span>
          <input
            type="search"
            className="nw-chat-search-input"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={
              activeTab === "comments"
                ? isEn
                  ? "Filter comments by text or work title…"
                  : "按评论内容或作品标题筛选…"
                : isEn
                  ? "Search by name, @handle, or bio…"
                  : "按昵称、@用户名或简介搜索…"
            }
          />
        </label>

        {activeTab !== "comments" ? (
          <label className="nw-chat-sort-wrap">
            <span className="nw-m">{isEn ? "Sort" : "排序"}</span>
            <select
              className="nw-chat-sort-select"
              value={sort}
              onChange={(event) => onSortChange(event.target.value as ProfileSortMode)}
            >
              <option value="recent">{isEn ? "Default order" : "默认顺序"}</option>
              <option value="followers">{isEn ? "Most followers" : "按关注者数"}</option>
              <option value="name">{isEn ? "Name A–Z" : "按昵称"}</option>
            </select>
          </label>
        ) : null}
      </div>
    </section>
  );
}
