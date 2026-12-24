import assert from "node:assert/strict";
import test from "node:test";
import {
  buildThreadTimeline,
  evaluateDraftLength,
  mergeIncomingMessages,
  type ThreadMessageRecord,
} from "./thread-model.ts";
import {
  computeInboxSignature,
  enrichInboxRows,
  filterAndSortInbox,
  formatRelativeChatTime,
  initialsMonogram,
  summarizeInbox,
} from "./inbox-model.ts";

test("thread grouping inserts day dividers across midnight and groups consecutive messages within 5 minutes", () => {
  const messages: ThreadMessageRecord[] = [
    { id: "m1", senderId: "alice", body: "Late night thought", createdAt: "2026-12-22T23:58:00.000Z", revokedAt: null },
    { id: "m2", senderId: "alice", body: "After midnight", createdAt: "2026-12-23T00:02:00.000Z", revokedAt: null },
    { id: "m3", senderId: "alice", body: "Same cluster", createdAt: "2026-12-23T00:04:00.000Z", revokedAt: null },
    { id: "m4", senderId: "alice", body: "Later cluster", createdAt: "2026-12-23T00:25:00.000Z", revokedAt: null },
  ];

  const entries = buildThreadTimeline({
    messages,
    viewerId: "bob",
    locale: "en",
  });
  const dividers = entries.filter((e) => e.kind === "day-divider");
  assert.ok(dividers.length >= 1);

  const renderedMsgs = entries.filter((e) => e.kind === "message");
  assert.equal(renderedMsgs.length, 4);
  // m3 is within 2 min of m2 from same sender on same day -> grouped
  const m3 = renderedMsgs.find((e) => e.kind === "message" && e.message.id === "m3");
  const m4 = renderedMsgs.find((e) => e.kind === "message" && e.message.id === "m4");
  assert.equal(m3?.kind === "message" && m3.isGroupedWithPrevious, true);
  assert.equal(m4?.kind === "message" && m4.isGroupedWithPrevious, false);
});

test("mergeIncomingMessages deduplicates, preserves order, and detects withdrawal updates", () => {
  const existing: ThreadMessageRecord[] = [
    { id: "m1", senderId: "u1", body: "first", createdAt: "2026-12-23T10:00:00Z", revokedAt: null },
    { id: "m2", senderId: "u2", body: "second", createdAt: "2026-12-23T10:01:00Z", revokedAt: null },
  ];
  const incoming: ThreadMessageRecord[] = [
    { id: "m2", senderId: "u2", body: "", createdAt: "2026-12-23T10:01:00Z", revokedAt: "2026-12-23T10:02:00Z" },
    { id: "m3", senderId: "u1", body: "third", createdAt: "2026-12-23T10:03:00Z", revokedAt: null },
  ];

  const merged = mergeIncomingMessages(existing, incoming);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.updatedCount, 1);
  assert.deepEqual(merged.messages.map((m) => m.id), ["m1", "m2", "m3"]);
  assert.equal(merged.messages[1]?.revokedAt, "2026-12-23T10:02:00Z");
});

test("evaluateDraftLength transitions ok -> warning -> exceeded accurately", () => {
  assert.equal(evaluateDraftLength("hello").status, "ok");
  assert.equal(evaluateDraftLength("a".repeat(3850)).status, "warning");
  assert.equal(evaluateDraftLength("a".repeat(4001)).status, "exceeded");
});

test("inbox enrichment, filtering, sorting, and signature detect subtle changes", () => {
  const rows = [
    {
      id: "c1",
      participantIds: ["me", "u1"],
      unreadCount: 0,
      lastActivityAt: "2026-12-23T12:00:00.000Z",
      lastMessageBody: "Hello",
      lastMessageSenderId: "u1",
      lastMessageRevokedAt: null,
    },
    {
      id: "c2",
      participantIds: ["me", "u2"],
      unreadCount: 3,
      lastActivityAt: "2026-12-23T11:00:00.000Z",
      lastMessageBody: "",
      lastMessageSenderId: "u2",
      lastMessageRevokedAt: "2026-12-23T11:01:00.000Z",
    },
  ];

  const enriched = enrichInboxRows({
    rows,
    viewerId: "me",
    locale: "zh-CN",
    youLabel: "自己",
    profilesById: new Map([
      ["u1", { userId: "u1", displayName: "余华", bio: "作家" }],
      ["u2", { userId: "u2", displayName: "残雪", bio: "小说家" }],
    ]),
    mutualIds: new Set(["u1"]),
    nowMs: Date.parse("2026-12-23T12:05:00.000Z"),
  });

  const summary = summarizeInbox(enriched);
  assert.equal(summary.all, 2);
  assert.equal(summary.unreadThreads, 1);
  assert.equal(summary.totalUnreadMessages, 3);
  assert.equal(summary.mutualThreads, 1);

  const unreadFirst = filterAndSortInbox({ rows: enriched, tab: "all", query: "", sort: "unread-first" });
  assert.equal(unreadFirst[0]?.row.id, "c2");

  const mutualOnly = filterAndSortInbox({ rows: enriched, tab: "mutual", query: "余华", sort: "recent" });
  assert.equal(mutualOnly.length, 1);
  assert.equal(mutualOnly[0]?.primaryLabel, "余华");

  assert.equal(initialsMonogram("余华"), "余");
  assert.equal(initialsMonogram("Virginia Woolf"), "VW");
  assert.ok(formatRelativeChatTime("2026-12-23T12:00:00.000Z", "zh-CN", Date.parse("2026-12-23T12:05:00.000Z")).length > 0);
  assert.notEqual(computeInboxSignature(rows), computeInboxSignature([rows[0]!]));
});
