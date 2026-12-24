import assert from "node:assert/strict";
import test from "node:test";
import {
  buildThreadTimeline,
  evaluateDraftLength,
  mergeIncomingMessages,
  MESSAGE_MAX_CHARS,
  MESSAGE_WARN_CHARS,
  type ThreadMessageRecord,
} from "./thread-model.ts";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");

test("buildThreadTimeline groups consecutive messages, inserts day and unread dividers, and resolves quotes", () => {
  const messages: ThreadMessageRecord[] = [
    {
      id: "m1",
      senderId: "u-a",
      body: "昨天的手稿已经整理好了。",
      createdAt: new Date(NOW - 24 * 60 * 60_000).toISOString(),
      revokedAt: null,
    },
    {
      id: "m2",
      senderId: "u-b",
      body: "收到，我今早细读一遍。",
      createdAt: "2026-12-24T10:00:00.000Z",
      revokedAt: null,
      replyToMessageId: "m1",
    },
    {
      id: "m3",
      senderId: "u-b",
      body: "第三段意象很有力量。",
      createdAt: "2026-12-24T10:02:00.000Z",
      revokedAt: null,
    },
    {
      id: "m4",
      senderId: "u-b",
      body: "午后我们再讨论结尾。",
      createdAt: "2026-12-24T10:20:00.000Z",
      revokedAt: null,
    },
  ];

  const entries = buildThreadTimeline({
    messages,
    viewerId: "u-a",
    locale: "zh-CN",
    firstUnreadMessageId: "m2",
    unreadCount: 3,
    nowMs: NOW,
  });

  assert.equal(entries[0]?.kind, "day-divider");
  assert.equal(entries[0]?.kind === "day-divider" && entries[0].label, "昨天");
  assert.equal(entries[1]?.kind, "message");
  assert.equal(entries[2]?.kind, "day-divider");
  assert.equal(entries[2]?.kind === "day-divider" && entries[2].label, "今天");
  assert.equal(entries[3]?.kind, "unread-divider");
  assert.equal(entries[4]?.kind, "message");
  if (entries[4]?.kind === "message") {
    assert.equal(entries[4].quote?.state, "present");
    assert.equal(entries[4].quote?.targetId, "m1");
    assert.equal(entries[4].groupedWithPrevious, false);
    assert.equal(entries[4].groupedWithNext, true);
  }
  if (entries[5]?.kind === "message") {
    assert.equal(entries[5].groupedWithPrevious, true);
    assert.equal(entries[5].groupedWithNext, false);
  }
  if (entries[6]?.kind === "message") {
    assert.equal(entries[6].groupedWithPrevious, false);
  }
});

test("mergeIncomingMessages deduplicates and preserves chronological order", () => {
  const existing: ThreadMessageRecord[] = [
    { id: "m1", senderId: "u1", body: "a", createdAt: "2026-12-24T10:00:00.000Z", revokedAt: null },
  ];
  const incoming: ThreadMessageRecord[] = [
    { id: "m1", senderId: "u1", body: "", createdAt: "2026-12-24T10:00:00.000Z", revokedAt: "2026-12-24T10:01:00.000Z" },
    { id: "m2", senderId: "u2", body: "b", createdAt: "2026-12-24T10:02:00.000Z", revokedAt: null },
  ];
  const merged = mergeIncomingMessages(existing, incoming);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.firstNewId, "m2");
  assert.equal(merged.messages.length, 2);
  assert.equal(merged.messages[0]!.revokedAt, "2026-12-24T10:01:00.000Z");
});

test("evaluateDraftLength flags ok, warning, and exceeded states accurately", () => {
  assert.equal(evaluateDraftLength("hello").status, "ok");
  assert.equal(evaluateDraftLength("x".repeat(MESSAGE_WARN_CHARS)).status, "warning");
  assert.equal(evaluateDraftLength("x".repeat(MESSAGE_MAX_CHARS + 1)).status, "exceeded");
});
