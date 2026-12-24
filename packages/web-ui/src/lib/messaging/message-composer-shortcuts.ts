import { MESSAGE_MAX_CHARS } from "./thread-model.ts";

export type ComposerShortcutCommand =
  | { kind: "submit" }
  | { kind: "cancel-reply" }
  | { kind: "noop" };

export function resolveComposerShortcut(input: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  hasReplyTarget?: boolean;
}): ComposerShortcutCommand {
  if (input.isComposing) return { kind: "noop" };
  if ((input.metaKey || input.ctrlKey) && input.key === "Enter") {
    return { kind: "submit" };
  }
  if (input.key === "Escape" && input.hasReplyTarget) {
    return { kind: "cancel-reply" };
  }
  return { kind: "noop" };
}

export function normalizePastedMessageText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trimEnd();
}

export function formatQuoteExcerpt(body: string, maxChars = 120): string {
  const singleLine = body.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxChars) return singleLine;
  return `${singleLine.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function validateMessageBeforeSubmit(input: {
  draft: string;
  sending: boolean;
  viewerId: string | null;
  maxChars?: number;
}): { ok: true; trimmed: string } | { ok: false; reason: "empty" | "too-long" | "sending" | "signed-out" } {
  if (input.sending) return { ok: false, reason: "sending" };
  if (!input.viewerId) return { ok: false, reason: "signed-out" };
  const trimmed = input.draft.trim();
  if (trimmed.length === 0) return { ok: false, reason: "empty" };
  const limit = input.maxChars ?? MESSAGE_MAX_CHARS;
  if (trimmed.length > limit) return { ok: false, reason: "too-long" };
  return { ok: true, trimmed };
}
