import type { FormEvent, KeyboardEvent } from "react";
import type { Locale } from "@/lib/content.ts";
import {
  evaluateDraftLength,
  MESSAGE_MAX_CHARS,
  type ThreadMessageRecord,
} from "@/lib/messaging/thread-model.ts";

export function ChatComposer({
  locale,
  draft,
  onDraftChange,
  onSubmit,
  sending,
  disabled,
  replyTarget,
  replyAuthorLabel,
  onClearReply,
  placeholder,
  submitLabel,
  sendingLabel,
  draftRestored,
}: {
  locale: Locale;
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  sending: boolean;
  disabled: boolean;
  replyTarget: ThreadMessageRecord | null;
  replyAuthorLabel: string;
  onClearReply: () => void;
  placeholder: string;
  submitLabel: string;
  sendingLabel: string;
  draftRestored: boolean;
}) {
  const isEn = locale === "en";
  const lengthInfo = evaluateDraftLength(draft);
  const canSend =
    !sending &&
    !disabled &&
    draft.trim().length > 0 &&
    lengthInfo.status !== "exceeded";

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (canSend) onSubmit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      if (canSend) onSubmit();
    } else if (event.key === "Escape" && replyTarget) {
      event.preventDefault();
      onClearReply();
    }
  }

  return (
    <form className="nw-chat-composer" onSubmit={handleSubmit}>
      {replyTarget ? (
        <div className="nw-chat-reply-banner" role="status">
          <div className="nw-chat-reply-banner-body">
            <span className="nw-m">
              {isEn ? `Replying to ${replyAuthorLabel}` : `正在回复 ${replyAuthorLabel}`}
            </span>
            <span className="nw-chat-reply-banner-snippet">
              {replyTarget.body.slice(0, 80)}
              {replyTarget.body.length > 80 ? "…" : ""}
            </span>
          </div>
          <button
            type="button"
            className="nw-chat-inline-action"
            onClick={onClearReply}
            aria-label={isEn ? "Cancel reply" : "取消回复"}
          >
            {isEn ? "Cancel" : "取消"}
          </button>
        </div>
      ) : null}

      <textarea
          id="nw-compose-body"
        className="nw-chat-textarea"
        rows={3}
        value={draft}
        maxLength={MESSAGE_MAX_CHARS + 50}
        disabled={sending || disabled}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
      />

      <div className="nw-chat-composer-footer">
        <div className="nw-chat-composer-hints">
          <span className="nw-m">
            {isEn ? "Cmd/Ctrl + Enter to send" : "Cmd/Ctrl + Enter 发送"}
          </span>
          {draftRestored ? (
            <span className="nw-m nw-chat-draft-tag">
              {isEn ? "Draft restored" : "已恢复本地草稿"}
            </span>
          ) : null}
          {lengthInfo.length > 0 ? (
            <span className={`nw-m nw-chat-char-count is-${lengthInfo.status}`}>
              {lengthInfo.length} / {MESSAGE_MAX_CHARS}
            </span>
          ) : null}
        </div>

        <button type="submit" className="nw-thread-btn" disabled={!canSend}>
          {sending ? sendingLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}
