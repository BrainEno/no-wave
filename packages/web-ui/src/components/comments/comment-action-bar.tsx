import { useState } from "react";
import type { Locale } from "@/lib/content.ts";
import { getSocialChatCommentsCopy } from "@/lib/social/social-chat-comments-copy.ts";

export function CommentActionBar({
  locale,
  canReply,
  canEdit,
  canDelete,
  replyCount,
  collapsed,
  deleting,
  copied,
  onReply,
  onEdit,
  onDelete,
  onCopyLink,
  onToggleCollapse,
}: {
  locale: Locale;
  canReply: boolean;
  canEdit: boolean;
  canDelete: boolean;
  replyCount: number;
  collapsed: boolean;
  deleting: boolean;
  copied: boolean;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCopyLink: () => void;
  onToggleCollapse: () => void;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const copy = getSocialChatCommentsCopy(locale).comments;

  return (
    <div className="nw-comment-actions">
      {canReply ? (
        <button type="button" className="nw-chat-inline-action" onClick={onReply}>
          {copy.reply}
        </button>
      ) : null}

      {canEdit ? (
        <button type="button" className="nw-chat-inline-action" onClick={onEdit}>
          {copy.edit}
        </button>
      ) : null}

      {canDelete ? (
        confirmingDelete ? (
          <span className="nw-comment-delete-confirm">
            <button
              type="button"
              className="nw-chat-inline-action is-danger"
              disabled={deleting}
              onClick={() => {
                setConfirmingDelete(false);
                onDelete();
              }}
            >
              {deleting ? copy.removing : copy.confirmRemove}
            </button>
            <button
              type="button"
              className="nw-chat-inline-action"
              disabled={deleting}
              onClick={() => setConfirmingDelete(false)}
            >
              {copy.cancel}
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="nw-chat-inline-action is-danger"
            disabled={deleting}
            onClick={() => setConfirmingDelete(true)}
          >
            {copy.remove}
          </button>
        )
      ) : null}

      <button type="button" className="nw-chat-inline-action" onClick={onCopyLink}>
        {copied ? copy.copied : copy.copyLink}
      </button>

      {replyCount > 0 ? (
        <button
          type="button"
          className="nw-chat-inline-action"
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
        >
          {collapsed ? copy.showReplies(replyCount) : copy.hideReplies(replyCount)}
        </button>
      ) : null}
    </div>
  );
}
