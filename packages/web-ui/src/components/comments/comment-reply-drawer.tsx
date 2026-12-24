import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Locale } from "@/lib/content.ts";
import {
  clearCommentReplyDraft,
  readCommentReplyDraft,
  writeCommentReplyDraft,
} from "@/lib/comments/draft-storage.ts";

const MAX_REPLY_CHARS = 2_000;

export function CommentReplyDrawer({
  articleSlug,
  parentCommentId,
  targetAuthorName,
  locale,
  onSubmitReply,
  onCancel,
}: {
  articleSlug: string;
  parentCommentId: string;
  targetAuthorName: string;
  locale: Locale;
  onSubmitReply: (parentCommentId: string, text: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const isEn = locale === "en";
  const [text, setText] = useState(() => readCommentReplyDraft(articleSlug, parentCommentId));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      writeCommentReplyDraft(articleSlug, parentCommentId, text);
    }, 250);
    return () => clearTimeout(timer);
  }, [articleSlug, parentCommentId, text]);

  const trimmed = text.trim();
  const canSubmit = !busy && trimmed.length > 0 && text.length <= MAX_REPLY_CHARS;

  async function submit(): Promise<void> {
    if (!canSubmit) return;
    setBusy(true);
    try {
      const ok = await onSubmitReply(parentCommentId, trimmed);
      if (ok) {
        clearCommentReplyDraft(articleSlug, parentCommentId);
        setText("");
        onCancel();
      }
    } finally {
      setBusy(false);
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    void submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  }

  return (
    <form className="nw-comment-reply-drawer" onSubmit={handleFormSubmit}>
      <label className="nw-comment-reply-label">
        <span className="nw-m">
          {isEn ? `Replying to ${targetAuthorName}` : `回复 ${targetAuthorName}`}
        </span>
        <textarea
          className="nw-chat-textarea"
          rows={3}
          maxLength={MAX_REPLY_CHARS}
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isEn ? "Write a thoughtful reply…" : "写下你的回复…"}
        />
      </label>

      <div className="nw-chat-composer-footer">
        <span className="nw-m">
          {text.length} / {MAX_REPLY_CHARS} · {isEn ? "Cmd/Ctrl + Enter" : "Cmd/Ctrl + Enter 发送"}
        </span>
        <div className="nw-comment-reply-btns">
          <button type="button" className="nw-btn" disabled={busy} onClick={onCancel}>
            {isEn ? "Cancel" : "取消"}
          </button>
          <button type="submit" className="nw-btn nw-btn-primary" disabled={!canSubmit}>
            {busy ? (isEn ? "Posting…" : "发送中…") : isEn ? "Post reply" : "发送回复"}
          </button>
        </div>
      </div>
    </form>
  );
}
