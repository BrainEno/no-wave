import type { Locale } from "@/lib/content.ts";
import type { DiscussionSummary } from "@/lib/comments/discussion-insights.ts";

export function CommentDiscussionSummary({
  locale,
  summary,
  onJumpToComment,
}: {
  locale: Locale;
  summary: DiscussionSummary;
  onJumpToComment: (commentId: string) => void;
}) {
  const isEn = locale === "en";
  if (summary.totalComments === 0) return null;

  return (
    <div
      className="nw-comment-insights"
      role="region"
      aria-label={isEn ? "Discussion summary" : "讨论概览"}
    >
      <div className="nw-comment-insights-stats">
        <span className="nw-m">
          {isEn
            ? `${summary.uniqueParticipants} participant${summary.uniqueParticipants === 1 ? "" : "s"}`
            : `${summary.uniqueParticipants} 位读者参与`}
        </span>
        <span className="nw-m" aria-hidden="true">·</span>
        <span className="nw-m">
          {isEn
            ? `${summary.replyCount} repl${summary.replyCount === 1 ? "y" : "ies"}`
            : `${summary.replyCount} 条嵌套回复`}
        </span>
        {summary.authorReplied ? (
          <span className="nw-seal-pill">{isEn ? "Author replied" : "作者已参与讨论"}</span>
        ) : null}
      </div>

      <div className="nw-comment-insights-actions">
        {summary.firstAuthorCommentId ? (
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={() => onJumpToComment(summary.firstAuthorCommentId!)}
          >
            {isEn ? "Jump to author's reply" : "直达作者回复"}
          </button>
        ) : null}
        {summary.mostDiscussedRootId ? (
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={() => onJumpToComment(summary.mostDiscussedRootId!)}
          >
            {isEn ? "Most active thread" : "最热讨论楼"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
