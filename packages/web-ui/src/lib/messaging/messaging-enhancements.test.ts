import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMatchSnippet,
  searchThreadMessages,
  splitHighlightSegments,
  stepSearchMatchIndex,
} from "./message-search.ts";
import { createParticipantDirectory } from "./participant-directory.ts";
import {
  evaluateMessageRevokeEligibility,
  formatRemainingRevokeWindow,
  summarizeThreadActivity,
} from "./conversation-health.ts";
import type { ThreadMessageRecord } from "./thread-model.ts";

const SAMPLE_MESSAGES: readonly ThreadMessageRecord[] = [
  {
    id: "m1",
    senderId: "alice",
    body: "Hello! Did you read the new literary essay about Tokyo?",
    createdAt: "2026-12-23T10:00:00.000Z",
    revokedAt: null,
  },
  {
    id: "m2",
    senderId: "bob",
    body: "Yes, that essay was remarkable. Especially the Tokyo subway chapter.",
    createdAt: "2026-12-23T10:02:00.000Z",
    revokedAt: null,
    replyToMessageId: "m1",
  },
  {
    id: "m3",
    senderId: "alice",
    body: "",
    createdAt: "2026-12-23T10:03:00.000Z",
    revokedAt: "2026-12-23T10:04:00.000Z",
  },
];

test("searchThreadMessages finds matches, counts occurrences, and filters withdrawn/replies", () => {
  const res = searchThreadMessages(SAMPLE_MESSAGES, { query: "Tokyo" });
  assert.equal(res.matches.length, 2);
  assert.equal(res.totalOccurrences, 2);
  assert.ok(res.matchedIds.has("m1"));
  assert.ok(res.matchedIds.has("m2"));
  assert.ok(!res.matchedIds.has("m3"));

  const repliesOnly = searchThreadMessages(SAMPLE_MESSAGES, { query: "essay", onlyReplies: true });
  assert.equal(repliesOnly.matches.length, 1);
  assert.equal(repliesOnly.matches[0]?.messageId, "m2");
});

test("splitHighlightSegments and buildMatchSnippet highlight case-insensitively", () => {
  const segs = splitHighlightSegments("Read Essay and essay again", "essay");
  const matched = segs.filter((s) => s.matched).map((s) => s.text);
  assert.deepEqual(matched, ["Essay", "essay"]);

  const longText = "A".repeat(80) + "target" + "B".repeat(80);
  const snippet = buildMatchSnippet(longText, "target", 10);
  assert.ok(snippet.startsWith("…"));
  assert.ok(snippet.endsWith("…"));
  assert.ok(snippet.includes("target"));
});

test("stepSearchMatchIndex wraps forward and backward safely", () => {
  assert.equal(stepSearchMatchIndex(-1, 3, "next"), 0);
  assert.equal(stepSearchMatchIndex(2, 3, "next"), 0);
  assert.equal(stepSearchMatchIndex(0, 3, "prev"), 2);
  assert.equal(stepSearchMatchIndex(0, 0, "next"), -1);
});

test("participantDirectory caches profiles with TTL and tracks mutual status", () => {
  const dir = createParticipantDirectory({ ttlMs: 1_000 });
  dir.upsert(
    [{ id: "u1", displayName: "北岛", username: "beidao" }],
    new Set(["u1"]),
    10_000,
  );
  assert.equal(dir.resolveDisplayName("u1"), "北岛");
  assert.equal(dir.isMutual("u1"), true);
  assert.deepEqual(dir.findMissingIds(["u1", "u2"], 10_500), ["u2"]);
  assert.deepEqual(dir.findMissingIds(["u1"], 12_000), ["u1"]);
  dir.clear();
  assert.equal(dir.size(), 0);
});

test("evaluateMessageRevokeEligibility and summarizeThreadActivity compute accurate bounds", () => {
  const nowMs = Date.parse("2026-12-23T10:02:30.000Z");
  const eligible = evaluateMessageRevokeEligibility({
    message: SAMPLE_MESSAGES[0],
    viewerId: "alice",
    nowMs,
  });
  assert.equal(eligible.allowed, true);
  assert.equal(eligible.remainingMs, 150_000);
  assert.match(formatRemainingRevokeWindow(eligible.remainingMs, "zh-CN"), /2 分 30 秒/);
  assert.match(formatRemainingRevokeWindow(eligible.remainingMs, "en"), /2m 30s/);

  const notSender = evaluateMessageRevokeEligibility({
    message: SAMPLE_MESSAGES[0],
    viewerId: "bob",
    nowMs,
  });
  assert.equal(notSender.reason, "not-sender");

  const alreadyRevoked = evaluateMessageRevokeEligibility({
    message: SAMPLE_MESSAGES[2],
    viewerId: "alice",
    nowMs,
  });
  assert.equal(alreadyRevoked.reason, "already-revoked");

  const stats = summarizeThreadActivity(SAMPLE_MESSAGES);
  assert.equal(stats.totalMessages, 3);
  assert.equal(stats.activeMessages, 2);
  assert.equal(stats.withdrawnMessages, 1);
  assert.equal(stats.replyMessages, 1);
  assert.deepEqual(stats.participants, ["alice", "bob"]);
});
