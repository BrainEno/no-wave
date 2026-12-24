import type { Locale } from "@/lib/content.ts";
import type { DiscussionSummary } from "@/lib/comments/discussion-insights.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function CommentDiscussionSummary({
  locale,
  summary,
  onJumpToComment,
}: {
  locale: Locale;
  summary: DiscussionSummary;
  onJumpToComment: (commentId: string) => void;
}) {
  const copy = getSocialChatCommentsCopy(locale).comments;
  if (summary.totalComments === 0) return null;

  return (
    <div
      className="nw-comment-insights"
      role="region"
      aria-label={copy.summaryAria}
    >
      <div className="nw-comment-insights-stats">
        <span className="nw-m">{copy.participants(summary.uniqueParticipants)}</span>
        <span className="nw-m" aria-hidden="true">·</span>
        <span className="nw-m">{copy.nestedReplies(summary.replyCount)}</span>
        {summary.authorReplied ? (
          <span className="nw-seal-pill">{copy.authorRepliedBadge}</span>
        ) : null}
      </div>

      <div className="nw-comment-insights-actions">
        {summary.firstAuthorCommentId ? (
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={() => onJumpToComment(summary.firstAuthorCommentId!)}
          >
            {copy.jumpToAuthorReply}
          </button>
        ) : null}
        {summary.mostDiscussedRootId ? (
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={() => onJumpToComment(summary.mostDiscussedRootId!)}
          >
            {copy.mostActiveThread}
          </button>
        ) : null}
      </div>
    </div>
  );
}
