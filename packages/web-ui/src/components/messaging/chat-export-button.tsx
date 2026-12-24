import { useState } from "react";
import type { Locale } from "@/lib/content.ts";
import type { ThreadMessageRecord } from "@/lib/messaging/thread-model.ts";
import {
  formatConversationTranscript,
  sanitizeExportFilename,
} from "@/lib/messaging/conversation-export.ts";

export function ChatExportButton({
  conversationId,
  messages,
  viewerId,
  senderLabels,
  locale,
}: {
  conversationId: string;
  messages: readonly ThreadMessageRecord[];
  viewerId: string | null;
  senderLabels?: ReadonlyMap<string, string>;
  locale: Locale;
}) {
  const [exported, setExported] = useState(false);
  const isEn = locale === "en";

  function handleExport() {
    if (typeof document === "undefined" || messages.length === 0) return;
    const content = formatConversationTranscript({
      conversationId,
      messages,
      viewerId,
      senderLabels,
      locale,
      format: "markdown",
    });
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = sanitizeExportFilename(conversationId, "markdown");
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setExported(true);
    window.setTimeout(() => setExported(false), 2_000);
  }

  return (
    <button
      type="button"
      className="nw-chat-inline-action"
      disabled={messages.length === 0}
      onClick={handleExport}
    >
      {exported
        ? (isEn ? "Exported (.md)" : "已导出 (.md)")
        : (isEn ? "Export transcript" : "导出对话 (.md)")}
    </button>
  );
}
