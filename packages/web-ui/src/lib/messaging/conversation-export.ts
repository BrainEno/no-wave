import type { Locale } from "@/lib/content.ts";
import type { ThreadMessageRecord } from "./thread-model.ts";

export type TranscriptExportFormat = "markdown" | "text";

export function sanitizeExportFilename(conversationId: string, format: TranscriptExportFormat): string {
  const safeId = conversationId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "conversation";
  const ext = format === "markdown" ? "md" : "txt";
  return `no-wave-chat-${safeId}.${ext}`;
}

export function formatConversationTranscript(input: {
  conversationId: string;
  messages: readonly ThreadMessageRecord[];
  viewerId: string | null;
  senderLabels?: ReadonlyMap<string, string>;
  locale: Locale;
  format: TranscriptExportFormat;
  exportedAtIso?: string;
}): string {
  const {
    conversationId,
    messages,
    viewerId,
    senderLabels,
    locale,
    format,
    exportedAtIso = new Date().toISOString(),
  } = input;
  const isEn = locale === "en";
  const byId = new Map(messages.map((m) => [m.id, m]));

  const resolveSender = (senderId: string): string => {
    if (viewerId && senderId === viewerId) return isEn ? "You" : "我";
    return senderLabels?.get(senderId) || senderId || (isEn ? "Reader" : "读者");
  };

  const lines: string[] = [];
  if (format === "markdown") {
    lines.push(`# ${isEn ? "No Wave Conversation Transcript" : "无浪潮私信记录"}`);
    lines.push("");
    lines.push(`- ${isEn ? "Conversation ID" : "会话编号"}: \`${conversationId}\``);
    lines.push(`- ${isEn ? "Exported at" : "导出时间"}: ${exportedAtIso}`);
    lines.push(`- ${isEn ? "Messages" : "消息数"}: ${messages.length}`);
    lines.push("");
  } else {
    lines.push(`${isEn ? "No Wave Conversation Transcript" : "无浪潮私信记录"} (${conversationId})`);
    lines.push(`${isEn ? "Exported at" : "导出时间"}: ${exportedAtIso}`);
    lines.push("");
  }

  for (const msg of messages) {
    const author = resolveSender(msg.senderId);
    const body = msg.revokedAt !== null
      ? (isEn ? "[Message withdrawn]" : "[此消息已撤回]")
      : msg.body;
    const replyRefId = msg.replyToMessageId || msg.quotedMessageId;
    const replyTarget = replyRefId ? byId.get(replyRefId) : undefined;

    if (format === "markdown") {
      lines.push(`### ${author} · ${msg.createdAt}`);
      if (replyTarget) {
        const refBody = replyTarget.revokedAt !== null
          ? (isEn ? "[Message withdrawn]" : "[原消息已撤回]")
          : replyTarget.body.replace(/\s+/g, " ").slice(0, 80);
        lines.push(`> ${resolveSender(replyTarget.senderId)}: ${refBody}`);
        lines.push("");
      }
      lines.push(body);
      lines.push("");
    } else {
      lines.push(`[${msg.createdAt}] ${author}:`);
      if (replyTarget) {
        const refBody = replyTarget.revokedAt !== null
          ? (isEn ? "[Message withdrawn]" : "[原消息已撤回]")
          : replyTarget.body.replace(/\s+/g, " ").slice(0, 80);
        lines.push(`  > ${resolveSender(replyTarget.senderId)}: ${refBody}`);
      }
      lines.push(`  ${body}`);
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}
