import { Link } from "@/lib/framework/link.tsx";
import type { Locale } from "@/lib/content.ts";
import type { EnrichedInboxRow } from "@/lib/messaging/inbox-model.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function ChatInboxRow({
  item,
  locale,
  unreadLabel,
  noneLabel,
  participantsLabel,
}: {
  item: EnrichedInboxRow;
  locale: Locale;
  unreadLabel: (count: number) => string;
  noneLabel: string;
  participantsLabel: (count: number) => string;
}) {
  const copy = getSocialChatCommentsCopy(locale);
  const href = `${locale === "zh-CN" ? "" : `/${locale}`}/messages/${item.row.id}`;

  return (
    <Link
      className={`nw-cr nw-chat-inbox-row${item.row.unreadCount > 0 ? " is-unread" : ""}`}
      href={href}
    >
      <span className="nw-chat-avatar" aria-hidden="true">
        {item.monogram}
      </span>

      <span className="nw-chat-row-main">
        <span className="nw-chat-row-header">
          <strong className="nw-zh nw-chat-row-name">{item.primaryLabel}</strong>
          {item.secondaryHandle ? (
            <span className="nw-m nw-chat-row-handle">{item.secondaryHandle}</span>
          ) : null}
          {item.isMutual ? (
            <span className="nw-seal-pill">{copy.socialBadges.mutualShort}</span>
          ) : null}
        </span>

        <span
          className={`nw-thread-preview nw-chat-row-preview${item.isPreviewWithdrawn ? " is-withdrawn" : ""}`}
        >
          {item.isLastFromViewer ? copy.chatInbox.youPrefix : ""}
          {item.previewText}
        </span>
      </span>

      <span className="nw-chat-row-meta">
        {item.relativeTime ? (
          <time className="nw-m nw-chat-row-time" dateTime={item.row.lastActivityAt}>
            {item.relativeTime}
          </time>
        ) : null}
        <span className="nw-m">
          {item.row.unreadCount > 0 ? (
            <span className="nw-thread-unread">{unreadLabel(item.row.unreadCount)}</span>
          ) : (
            noneLabel
          )}
        </span>
        <span className="nw-m nw-chat-row-count">
          {participantsLabel(item.row.participantIds.length)}
        </span>
      </span>
    </Link>
  );
}
