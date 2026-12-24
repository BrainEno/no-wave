import type { Locale } from "@/lib/content.ts";
import type { MessageSearchResult } from "@/lib/messaging/message-search.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function ChatSearchNavigator({
  locale,
  query,
  result,
  activeIndex,
  onQueryChange,
  onStep,
  onClear,
}: {
  locale: Locale;
  query: string;
  result: MessageSearchResult;
  activeIndex: number;
  onQueryChange: (next: string) => void;
  onStep: (direction: "next" | "prev") => void;
  onClear: () => void;
}) {
  const copy = getSocialChatCommentsCopy(locale).chatThread;
  const hasQuery = query.trim().length > 0;
  const total = result.matches.length;

  return (
    <div className="nw-chat-search-nav" role="search" aria-label={copy.searchRegionAria}>
      <input
        type="search"
        className="nw-chat-search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={copy.searchPlaceholder}
        aria-label={copy.searchInputAria}
      />
      {hasQuery ? (
        <div className="nw-chat-search-controls">
          <span className="nw-m" role="status">
            {total === 0 ? copy.zeroMatches : `${activeIndex + 1} / ${total}`}
          </span>
          <button
            type="button"
            className="nw-chat-inline-action"
            disabled={total <= 1}
            onClick={() => onStep("prev")}
            aria-label={copy.prevMatchAria}
          >
            ↑
          </button>
          <button
            type="button"
            className="nw-chat-inline-action"
            disabled={total <= 1}
            onClick={() => onStep("next")}
            aria-label={copy.nextMatchAria}
          >
            ↓
          </button>
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={onClear}
          >
            {copy.clearSearch}
          </button>
        </div>
      ) : null}
    </div>
  );
}
