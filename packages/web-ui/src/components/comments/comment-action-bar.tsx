import { useState } from "react";
import type { Locale } from "@/lib/content.ts";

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
  const isEn = locale === "en";

  return (
    <div className="nw-comment-actions">
      {canReply ? (
        <button type="button" className="nw-chat-inline-action" onClick={onReply}>
          {isEn ? "Reply" : "回复"}
        </button>
      ) : null}

      {canEdit ? (
        <button type="button" className="nw-chat-inline-action" onClick={onEdit}>
          {isEn ? "Edit" : "修改"}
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
              {deleting ? (isEn ? "Removing…" : "撤回中…") : isEn ? "Confirm remove" : "确认撤回"}
            </button>
            <button
              type="button"
              className="nw-chat-inline-action"
              disabled={deleting}
              onClick={() => setConfirmingDelete(false)}
            >
              {isEn ? "Cancel" : "取消"}
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="nw-chat-inline-action is-danger"
            disabled={deleting}
            onClick={() => setConfirmingDelete(true)}
          >
            {isEn ? "Remove" : "撤回"}
          </button>
        )
      ) : null}

      <button type="button" className="nw-chat-inline-action" onClick={onCopyLink}>
        {copied ? (isEn ? "Link copied" : "已复制链接") : isEn ? "Copy link" : "复制链接"}
      </button>

      {replyCount > 0 ? (
        <button
          type="button"
          className="nw-chat-inline-action"
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
        >
          {collapsed
            ? isEn
              ? `Show ${replyCount} ${replyCount === 1 ? "reply" : "replies"}`
              : `展开 ${replyCount} 条回复`
            : isEn
              ? `Hide ${replyCount} ${replyCount === 1 ? "reply" : "replies"}`
              : `收起 ${replyCount} 条回复`}
        </button>
      ) : null}
    </div>
  );
}
