import assert from "node:assert/strict";
import test from "node:test";
import {
  computeInboxSignature,
  enrichInboxRows,
  filterAndSortInbox,
  formatRelativeChatTime,
  initialsMonogram,
  summarizeInbox,
  type InboxConversationRow,
  type InboxParticipantProfile,
} from "./inbox-model.ts";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");

const SAMPLE_ROWS: InboxConversationRow[] = [
  {
    id: "conv-1",
    participantIds: ["u-me", "u-lin"],
    unreadCount: 2,
    lastActivityAt: "2026-12-24T11:55:00.000Z",
    lastMessageBody: "今晚八点读诗会见。",
    lastMessageSenderId: "u-lin",
  },
  {
    id: "conv-2",
    participantIds: ["u-me", "u-chen"],
    unreadCount: 0,
    lastActivityAt: "2026-12-24T09:00:00.000Z",
    lastMessageBody: "",
    lastMessageSenderId: "u-chen",
    lastMessageRevokedAt: "2026-12-24T09:01:00.000Z",
  },
  {
    id: "conv-3",
    participantIds: ["u-me", "u-unknown"],
    unreadCount: 5,
    lastActivityAt: "2026-12-23T10:00:00.000Z",
    lastMessageBody: "请查收审校稿。",
    lastMessageSenderId: "u-unknown",
  },
];

const PROFILES = new Map<string, InboxParticipantProfile>([
  ["u-lin", { id: "u-lin", displayName: "林默", username: "linmo", isMutual: true }],
  ["u-chen", { id: "u-chen", displayName: "陈澈", username: "chenche", isMutual: false }],
]);

test("enrichInboxRows resolves display names, mutual status, withdrawn previews, and relative times", () => {
  const enriched = enrichInboxRows({
    rows: SAMPLE_ROWS,
    viewerId: "u-me",
    profiles: PROFILES,
    mutualUserIds: new Set(["u-lin"]),
    locale: "zh-CN",
    nowMs: NOW,
  });

  assert.equal(enriched[0]!.primaryLabel, "林默");
  assert.equal(enriched[0]!.secondaryHandle, "@linmo");
  assert.equal(enriched[0]!.isMutual, true);
  assert.equal(enriched[0]!.monogram, "林");
  assert.equal(enriched[0]!.relativeTime, "5 分钟前");

  assert.equal(enriched[1]!.isPreviewWithdrawn, true);
  assert.equal(enriched[1]!.previewText, "［已撤回一条消息］");
  assert.equal(enriched[1]!.relativeTime, "3 小时前");

  assert.equal(enriched[2]!.primaryLabel, "u-unknown");
  assert.equal(enriched[2]!.relativeTime, "昨天");
});

test("summarizeInbox and filterAndSortInbox filter by tab, search query, and sort order", () => {
  const enriched = enrichInboxRows({
    rows: SAMPLE_ROWS,
    viewerId: "u-me",
    profiles: PROFILES,
    mutualUserIds: new Set(["u-lin"]),
    locale: "zh-CN",
    nowMs: NOW,
  });

  const summary = summarizeInbox(enriched);
  assert.deepEqual(summary, {
    all: 3,
    unreadThreads: 2,
    totalUnreadMessages: 7,
    mutualThreads: 1,
  });

  assert.deepEqual(
    filterAndSortInbox({ rows: enriched, tab: "mutual", query: "", sort: "recent" }).map((r) => r.row.id),
    ["conv-1"],
  );
  assert.deepEqual(
    filterAndSortInbox({ rows: enriched, tab: "unread", query: "审校", sort: "recent" }).map((r) => r.row.id),
    ["conv-3"],
  );
  assert.deepEqual(
    filterAndSortInbox({ rows: enriched, tab: "all", query: "", sort: "unread-first" }).map((r) => r.row.id),
    ["conv-1", "conv-3", "conv-2"],
  );
});

test("formatRelativeChatTime, initialsMonogram, and computeInboxSignature handle edge cases", () => {
  assert.equal(formatRelativeChatTime("2026-12-24T11:59:45.000Z", "en", NOW), "Just now");
  assert.equal(formatRelativeChatTime("2026-12-24T11:59:45.000Z", "zh-CN", NOW), "刚刚");
  assert.equal(formatRelativeChatTime("invalid", "zh-CN", NOW), "");
  assert.equal(initialsMonogram("  alice "), "A");
  assert.equal(initialsMonogram(""), "无");
  assert.notEqual(
    computeInboxSignature(SAMPLE_ROWS),
    computeInboxSignature([{ ...SAMPLE_ROWS[0]!, unreadCount: 0 }, ...SAMPLE_ROWS.slice(1)]),
  );
});
