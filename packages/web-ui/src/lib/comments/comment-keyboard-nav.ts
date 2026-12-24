export type CommentShortcutAction =
  | { type: "next" }
  | { type: "prev" }
  | { type: "reply" }
  | { type: "toggle-collapse" }
  | { type: "copy-link" }
  | { type: "none" };

export function isEditableEventTarget(target: {
  tagName?: string;
  isContentEditable?: boolean;
} | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function resolveCommentShortcut(input: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
}): CommentShortcutAction {
  if (input.metaKey || input.ctrlKey || input.altKey) return { type: "none" };
  if (isEditableEventTarget(input.target)) return { type: "none" };

  switch (input.key.toLowerCase()) {
    case "j":
      return { type: "next" };
    case "k":
      return { type: "prev" };
    case "r":
      return { type: "reply" };
    case "c":
      return { type: "toggle-collapse" };
    case "l":
      return { type: "copy-link" };
    default:
      return { type: "none" };
  }
}

export function stepFocusedCommentId(
  visibleIds: readonly string[],
  currentId: string | null,
  direction: "next" | "prev",
): string | null {
  if (visibleIds.length === 0) return null;
  if (!currentId) {
    return direction === "next" ? visibleIds[0]! : visibleIds[visibleIds.length - 1]!;
  }
  const index = visibleIds.indexOf(currentId);
  if (index === -1) {
    return visibleIds[0]!;
  }
  if (direction === "next") {
    return visibleIds[Math.min(visibleIds.length - 1, index + 1)]!;
  }
  return visibleIds[Math.max(0, index - 1)]!;
}
