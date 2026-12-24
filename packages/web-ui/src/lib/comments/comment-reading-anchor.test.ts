import assert from "node:assert/strict";
import test from "node:test";
import {
  findNewCommentIdsSince,
  readLastSeenCommentTimestamp,
  writeLastSeenCommentTimestamp,
} from "./comment-reading-anchor.ts";

test("comment reading anchor persists last-seen timestamp and detects newly arrived nested replies", () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
  };

  assert.equal(readLastSeenCommentTimestamp("essay-1", storage), null);
  const cutoff = Date.parse("2026-12-23T10:00:00.000Z");
  writeLastSeenCommentTimestamp("essay-1", cutoff, storage);
  assert.equal(readLastSeenCommentTimestamp("essay-1", storage), cutoff);

  const newIds = findNewCommentIdsSince(
    [
      {
        id: "c1",
        content: "old",
        createdAt: "2026-12-23T09:00:00.000Z",
        replies: [
          { id: "c1-r1", content: "new reply", createdAt: "2026-12-23T10:05:00.000Z" },
        ],
      },
      { id: "c2", content: "new root", createdAt: "2026-12-23T10:10:00.000Z" },
    ],
    cutoff,
  );
  assert.deepEqual([...newIds].sort(), ["c1-r1", "c2"]);
});
