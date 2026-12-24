import type { Locale } from "@/lib/content.ts";
import type { ThreadMessageRecord } from "./thread-model.ts";

export const DEFAULT_REVOKE_WINDOW_MS = 5 * 60_000;

export type RevokeEligibility = Readonly<{
  allowed: boolean;
  remainingMs: number;
  reason: "ok" | "not-sender" | "already-revoked" | "window-closed" | "invalid-timestamp";
}>;

export function evaluateMessageRevokeEligibility(input: {
  message: ThreadMessageRecord;
  viewerId: string | null;
  nowMs?: number;
  windowMs?: number;
}): RevokeEligibility {
  const { message, viewerId, nowMs = Date.now(), windowMs = DEFAULT_REVOKE_WINDOW_MS } = input;
  if (!viewerId || message.senderId !== viewerId) {
    return { allowed: false, remainingMs: 0, reason: "not-sender" };
  }
  if (message.revokedAt !== null) {
    return { allowed: false, remainingMs: 0, reason: "already-revoked" };
  }
  const createdMs = Date.parse(message.createdAt);
  if (!Number.isFinite(createdMs)) {
    return { allowed: false, remainingMs: 0, reason: "invalid-timestamp" };
  }
  const elapsed = Math.max(0, nowMs - createdMs);
  const remainingMs = Math.max(0, windowMs - elapsed);
  if (remainingMs <= 0) {
    return { allowed: false, remainingMs: 0, reason: "window-closed" };
  }
  return { allowed: true, remainingMs, reason: "ok" };
}

export function formatRemainingRevokeWindow(remainingMs: number, locale: Locale): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (locale === "en") {
    if (minutes > 0) return `${minutes}m ${seconds}s left to withdraw`;
    return `${seconds}s left to withdraw`;
  }
  if (minutes > 0) return `剩余 ${minutes} 分 ${seconds} 秒可撤回`;
  return `剩余 ${seconds} 秒可撤回`;
}

export type ThreadActivityStats = Readonly<{
  totalMessages: number;
  activeMessages: number;
  withdrawnMessages: number;
  replyMessages: number;
  participants: readonly string[];
  lastActivityAt: string | null;
}>;

export function summarizeThreadActivity(
  messages: readonly ThreadMessageRecord[],
): ThreadActivityStats {
  const participants = new Set<string>();
  let withdrawnMessages = 0;
  let replyMessages = 0;
  let lastActivityAt: string | null = null;

  for (const msg of messages) {
    if (msg.senderId) participants.add(msg.senderId);
    if (msg.revokedAt !== null) withdrawnMessages += 1;
    if (msg.replyToMessageId || msg.quotedMessageId) replyMessages += 1;
    if (msg.createdAt && (!lastActivityAt || msg.createdAt > lastActivityAt)) {
      lastActivityAt = msg.createdAt;
    }
  }

  return Object.freeze({
    totalMessages: messages.length,
    activeMessages: messages.length - withdrawnMessages,
    withdrawnMessages,
    replyMessages,
    participants: Object.freeze(Array.from(participants)),
    lastActivityAt,
  });
}
