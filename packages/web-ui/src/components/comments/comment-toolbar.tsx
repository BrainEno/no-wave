import type { Locale } from "@/lib/content.ts";
import type {
  CommentFilterMode,
  CommentSortOrder,
} from "@/lib/comments/thread-model.ts";

export function CommentToolbar({
  locale,
  totalCount,
  sort,
  onSortChange,
  filter,
  onFilterChange,
  hasArticleAuthor,
  isSignedIn,
  hasCollapsedThreads,
  onToggleCollapseAll,
}: {
  locale: Locale;
  totalCount: number;
  sort: CommentSortOrder;
  onSortChange: (sort: CommentSortOrder) => void;
  filter: CommentFilterMode;
  onFilterChange: (filter: CommentFilterMode) => void;
  hasArticleAuthor: boolean;
  isSignedIn: boolean;
  hasCollapsedThreads: boolean;
  onToggleCollapseAll: () => void;
}) {
  const isEn = locale === "en";
  const filters: ReadonlyArray<{ id: CommentFilterMode; label: string; visible: boolean }> = [
    { id: "all", label: isEn ? "All" : "全部评论", visible: true },
    { id: "author", label: isEn ? "Author's notes" : "作者回复", visible: hasArticleAuthor },
    { id: "mine", label: isEn ? "Mine" : "我的评论", visible: isSignedIn },
  ];

  return (
    <div className="nw-comment-toolbar" role="region" aria-label={isEn ? "Comment controls" : "评论筛选与排序"}>
      <div className="nw-comment-toolbar-left">
        <span className="nw-m nw-comment-total">
          {isEn ? `${totalCount} comments` : `共 ${totalCount} 条评论`}
        </span>
        <div className="nw-comment-filter-group" role="group" aria-label={isEn ? "Filter comments" : "筛选评论"}>
          {filters
            .filter((item) => item.visible)
            .map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nw-comment-filter-pill${filter === item.id ? " is-active" : ""}`}
                aria-pressed={filter === item.id}
                onClick={() => onFilterChange(item.id)}
              >
                {item.label}
              </button>
            ))}
        </div>
      </div>

      <div className="nw-comment-toolbar-right">
        <label className="nw-chat-sort-wrap">
          <span className="nw-m">{isEn ? "Sort" : "排序"}</span>
          <select
            className="nw-chat-sort-select"
            value={sort}
            onChange={(event) => onSortChange(event.target.value as CommentSortOrder)}
          >
            <option value="newest">{isEn ? "Newest" : "最新优先"}</option>
            <option value="oldest">{isEn ? "Oldest" : "最早优先"}</option>
            <option value="most-replies">{isEn ? "Most discussed" : "回复最多"}</option>
          </select>
        </label>

        {totalCount > 1 ? (
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={onToggleCollapseAll}
          >
            {hasCollapsedThreads
              ? isEn
                ? "Expand all"
                : "展开全部"
              : isEn
                ? "Collapse replies"
                : "收起回复"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
