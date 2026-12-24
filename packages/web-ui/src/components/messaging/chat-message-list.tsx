import type { Locale } from "@/lib/content.ts";
import { dateLabel } from "@/lib/format.ts";
import type {
  ThreadMessageRecord,
  ThreadRenderEntry,
} from "@/lib/messaging/thread-model.ts";

export function ChatMessageList({
  entries,
  locale,
  senderLabels,
  withdrawingId,
  onReplyTo,
  onWithdraw,
  onJumpToMessage,
  withdrawButtonLabel,
  withdrawnNotice,
  youLabel,
}: {
  entries: readonly ThreadRenderEntry[];
  locale: Locale;
  senderLabels: ReadonlyMap<string, string>;
  withdrawingId: string | null;
  onReplyTo: (message: ThreadMessageRecord) => void;
  onWithdraw: (messageId: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  withdrawButtonLabel: string;
  withdrawnNotice: string;
  youLabel: string;
}) {
  const isEn = locale === "en";

  return (
    <div className="nw-chat-timeline" role="log" aria-live="polite">
      {entries.map((entry) => {
        if (entry.kind === "day-divider") {
          return (
            <div key={entry.key} className="nw-chat-day-divider" role="separator">
              <span className="nw-m">{entry.label}</span>
            </div>
          );
        }

        if (entry.kind === "unread-divider") {
          return (
            <div key={entry.key} className="nw-chat-unread-divider" role="separator">
              <span className="nw-m">
                {isEn
                  ? `${entry.unreadCount} new message${entry.unreadCount === 1 ? "" : "s"}`
                  : `以下为 ${entry.unreadCount} 条新消息`}
              </span>
            </div>
          );
        }

        const { message, isOwn, isWithdrawn, groupedWithPrevious, groupedWithNext, quote } = entry;
        const senderName = isOwn
          ? youLabel
          : senderLabels.get(message.senderId) || message.senderId;

        return (
          <article
            key={entry.key}
            id={`msg-${message.id}`}
            className={[
              "nw-chat-bubble-row",
              isOwn ? "is-own" : "is-peer",
              groupedWithPrevious ? "is-grouped-prev" : "",
              groupedWithNext ? "is-grouped-next" : "",
              isWithdrawn ? "is-withdrawn" : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {!groupedWithPrevious ? (
              <header className="nw-chat-bubble-meta">
                <strong className="nw-zh">{senderName}</strong>
                <time className="nw-m" dateTime={message.createdAt}>
                  {dateLabel(message.createdAt, locale)}
                </time>
              </header>
            ) : null}

            <div className="nw-chat-bubble">
              {quote ? (
                <button
                  type="button"
                  className={`nw-chat-quote is-${quote.state}`}
                  onClick={() => onJumpToMessage?.(quote.targetId)}
                  disabled={quote.state !== "present"}
                >
                  <span className="nw-m nw-chat-quote-author">
                    {quote.senderId
                      ? senderLabels.get(quote.senderId) || quote.senderId
                      : isEn
                        ? "Quoted message"
                        : "引用消息"}
                  </span>
                  <span className="nw-chat-quote-snippet">{quote.snippet}</span>
                </button>
              ) : null}

              {isWithdrawn ? (
                <p className="nw-chat-withdrawn-text">{withdrawnNotice}</p>
              ) : (
                <p className="nw-chat-body-text">{message.body}</p>
              )}

              {!isWithdrawn ? (
                <div className="nw-chat-bubble-actions">
                  <button
                    type="button"
                    className="nw-chat-inline-action"
                    onClick={() => onReplyTo(message)}
                  >
                    {isEn ? "Reply" : "回复"}
                  </button>
                  {isOwn ? (
                    <button
                      type="button"
                      className="nw-chat-inline-action is-danger"
                      disabled={withdrawingId === message.id}
                      onClick={() => onWithdraw(message.id)}
                    >
                      {withdrawButtonLabel}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
