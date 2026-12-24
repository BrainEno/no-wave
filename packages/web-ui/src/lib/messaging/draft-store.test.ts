import assert from "node:assert/strict";
import test from "node:test";
import {
  clearChatDraft,
  purgeChatDraftsForOtherActors,
  readChatDraft,
  writeChatDraft,
  type StorageLike,
} from "./draft-store.ts";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
  };
}

test("chat draft store isolates actors, expires stale drafts, and clears cleanly", () => {
  const storage = makeMemoryStorage();
  let nowMs = 1_000_000;

  assert.equal(
    writeChatDraft("actor-1", "conv-a", { body: "稍后回复你", replyToMessageId: "m-9" }, { storage, now: () => nowMs }),
    true,
  );
  assert.equal(
    writeChatDraft("actor-2", "conv-a", { body: "另一个账号的草稿" }, { storage, now: () => nowMs }),
    true,
  );

  const d1 = readChatDraft("actor-1", "conv-a", { storage, now: () => nowMs });
  assert.equal(d1?.body, "稍后回复你");
  assert.equal(d1?.replyToMessageId, "m-9");

  assert.equal(purgeChatDraftsForOtherActors("actor-1", { storage }), 1);
  assert.equal(readChatDraft("actor-2", "conv-a", { storage, now: () => nowMs }), null);
  assert.equal(readChatDraft("actor-1", "conv-a", { storage, now: () => nowMs })?.body, "稍后回复你");

  // Expire after 8 days
  nowMs += 8 * 24 * 60 * 60_000;
  assert.equal(readChatDraft("actor-1", "conv-a", { storage, now: () => nowMs }), null);

  writeChatDraft("actor-1", "conv-b", { body: "临时消息" }, { storage, now: () => nowMs });
  clearChatDraft("actor-1", "conv-b", { storage });
  assert.equal(readChatDraft("actor-1", "conv-b", { storage, now: () => nowMs }), null);
});
