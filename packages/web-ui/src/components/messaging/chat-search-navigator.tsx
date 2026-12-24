import type { Locale } from "@/lib/content.ts";
import type { MessageSearchResult } from "@/lib/messaging/message-search.ts";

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
  const isEn = locale === "en";
  const hasQuery = query.trim().length > 0;
  const total = result.matches.length;

  return (
    <div className="nw-chat-search-nav" role="search" aria-label={isEn ? "Search in thread" : "会话内搜索"}>
      <input
        type="search"
        className="nw-chat-search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={isEn ? "Search in conversation…" : "搜索本会话内的消息…"}
        aria-label={isEn ? "Search messages" : "搜索会话消息"}
      />
      {hasQuery ? (
        <div className="nw-chat-search-controls">
          <span className="nw-m" role="status">
            {total === 0
              ? isEn ? "0 matches" : "无匹配"
              : `${activeIndex + 1} / ${total}`}
          </span>
          <button
            type="button"
            className="nw-chat-inline-action"
            disabled={total <= 1}
            onClick={() => onStep("prev")}
            aria-label={isEn ? "Previous match" : "上一条匹配"}
          >
            ↑
          </button>
          <button
            type="button"
            className="nw-chat-inline-action"
            disabled={total <= 1}
            onClick={() => onStep("next")}
            aria-label={isEn ? "Next match" : "下一条匹配"}
          >
            ↓
          </button>
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={onClear}
          >
            {isEn ? "Clear" : "清除"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
