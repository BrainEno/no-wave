import type { Locale } from "@/lib/content.ts";
import type {
  CommentFilterMode,
  CommentSortOrder,
} from "@/lib/comments/thread-model.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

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
  const copy = getSocialChatCommentsCopy(locale).comments;
  const filters: ReadonlyArray<{ id: CommentFilterMode; label: string; visible: boolean }> = [
    { id: "all", label: copy.all, visible: true },
    { id: "author", label: copy.author, visible: hasArticleAuthor },
    { id: "mine", label: copy.mine, visible: isSignedIn },
  ];

  return (
    <div className="nw-comment-toolbar" role="region" aria-label={copy.controlsAria}>
      <div className="nw-comment-toolbar-left">
        <span className="nw-m nw-comment-total">{copy.totalComments(totalCount)}</span>
        <div className="nw-comment-filter-group" role="group" aria-label={copy.filterGroupAria}>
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
          <span className="nw-m">{copy.sortLabel}</span>
          <select
            className="nw-chat-sort-select"
            value={sort}
            onChange={(event) => onSortChange(event.target.value as CommentSortOrder)}
          >
            <option value="newest">{copy.sortNewest}</option>
            <option value="oldest">{copy.sortOldest}</option>
            <option value="most-replies">{copy.sortMostReplies}</option>
          </select>
        </label>

        {totalCount > 1 ? (
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={onToggleCollapseAll}
          >
            {hasCollapsedThreads ? copy.expandAll : copy.collapseReplies}
          </button>
        ) : null}
      </div>
    </div>
  );
}
