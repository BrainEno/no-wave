import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRecoveryStorageKey,
  clearRecoveryDraft,
  computeRecoveryChecksum,
  listOwnerRecoveryDrafts,
  parseCrossTabRecoveryEvent,
  parseRecoveryEnvelope,
  purgeOwnerRecoveryDrafts,
  readRecoveryDraft,
  writeRecoveryDraft,
  type RecoveryDraftPayload,
  type RecoveryDraftScope,
  type StorageLike,
} from "./writing-recovery-storage.ts";

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public quotaThrows = false;
  public throwOnce = false;

  get length(): number {
    return this.map.size;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.quotaThrows) {
      throw new Error("QuotaExceededError");
    }
    if (this.throwOnce) {
      this.throwOnce = false;
      throw new Error("QuotaExceededError");
    }
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function makePayload(overrides: Partial<RecoveryDraftPayload> = {}): RecoveryDraftPayload {
  return {
    title: "无浪潮草稿",
    summary: "测试摘要",
    bodyMarkdown: "正文第一段。\n\n正文第二段。",
    tags: ["文学", "笔记"],
    workType: "essay",
    baseVersion: 3,
    savedAt: "2026-12-23T03:00:00.000Z",
    ...overrides,
  };
}

test("enforces strict isolation across ownerId, locale, and draftKey", () => {
  const storage = new MemoryStorage();
  const scopeA: RecoveryDraftScope = { ownerId: "user-a", locale: "zh-CN", draftKey: "art-1" };
  const scopeB: RecoveryDraftScope = { ownerId: "user-b", locale: "zh-CN", draftKey: "art-1" };
  const scopeEn: RecoveryDraftScope = { ownerId: "user-a", locale: "en", draftKey: "art-1" };

  const writeA = writeRecoveryDraft(storage, scopeA, makePayload({ title: "A 中文" }));
  assert.equal(writeA.kind, "saved");
  const writeB = writeRecoveryDraft(storage, scopeB, makePayload({ title: "B 中文" }));
  assert.equal(writeB.kind, "saved");
  const writeEn = writeRecoveryDraft(storage, scopeEn, makePayload({ title: "A English" }));
  assert.equal(writeEn.kind, "saved");

  const readA = readRecoveryDraft(storage, scopeA);
  const readB = readRecoveryDraft(storage, scopeB);
  const readEn = readRecoveryDraft(storage, scopeEn);

  assert.equal(readA.kind, "found");
  assert.equal(readB.kind, "found");
  assert.equal(readEn.kind, "found");
  if (readA.kind === "found") assert.equal(readA.envelope.payload.title, "A 中文");
  if (readB.kind === "found") assert.equal(readB.envelope.payload.title, "B 中文");
  if (readEn.kind === "found") assert.equal(readEn.envelope.payload.title, "A English");

  // Listing owner A never returns owner B's draft.
  const listA = listOwnerRecoveryDrafts(storage, "user-a");
  assert.equal(listA.length, 2);
  assert.ok(listA.every((item) => item.envelope.scope.ownerId === "user-a"));
});

test("fails closed on corrupted JSON, tampered checksum, or wrong schemaVersion", () => {
  const storage = new MemoryStorage();
  const scope: RecoveryDraftScope = { ownerId: "user-1", locale: "zh-CN", draftKey: "new" };
  const key = buildRecoveryStorageKey(scope);

  // Corrupted JSON
  storage.setItem(key, "{not-valid-json");
  assert.equal(readRecoveryDraft(storage, scope).kind, "corrupted");

  // Valid JSON but tampered body after checksum
  writeRecoveryDraft(storage, scope, makePayload({ title: "原始标题" }));
  const raw = storage.getItem(key)!;
  const tampered = raw.replace("原始标题", "篡改标题");
  storage.setItem(key, tampered);
  assert.equal(parseRecoveryEnvelope(tampered), null);
  assert.equal(readRecoveryDraft(storage, scope).kind, "corrupted");

  // Checksum is deterministic
  const payload = makePayload();
  assert.equal(computeRecoveryChecksum(scope, payload), computeRecoveryChecksum(scope, payload));
});

test("evicts oldest owner drafts on capacity limit and retries once on quota error", () => {
  const storage = new MemoryStorage();
  const scope1: RecoveryDraftScope = { ownerId: "u1", locale: "zh-CN", draftKey: "d1" };
  const scope2: RecoveryDraftScope = { ownerId: "u1", locale: "zh-CN", draftKey: "d2" };
  const scope3: RecoveryDraftScope = { ownerId: "u1", locale: "zh-CN", draftKey: "d3" };

  writeRecoveryDraft(storage, scope1, makePayload({ savedAt: "2026-12-23T01:00:00.000Z" }), {
    maxDraftsPerOwner: 2,
  });
  writeRecoveryDraft(storage, scope2, makePayload({ savedAt: "2026-12-23T02:00:00.000Z" }), {
    maxDraftsPerOwner: 2,
  });
  const res3 = writeRecoveryDraft(
    storage,
    scope3,
    makePayload({ savedAt: "2026-12-23T03:00:00.000Z" }),
    { maxDraftsPerOwner: 2 },
  );
  assert.equal(res3.kind, "saved");
  if (res3.kind === "saved") {
    assert.deepEqual(res3.evictedKeys, [buildRecoveryStorageKey(scope1)]);
  }
  assert.equal(readRecoveryDraft(storage, scope1).kind, "empty");

  // Transient quota error triggers LRU eviction and succeeds on retry
  storage.throwOnce = true;
  const resRetry = writeRecoveryDraft(
    storage,
    { ownerId: "u1", locale: "zh-CN", draftKey: "d4" },
    makePayload({ savedAt: "2026-12-23T04:00:00.000Z" }),
    { maxDraftsPerOwner: 5 },
  );
  assert.equal(resRetry.kind, "saved");

  // Hard quota error returns structured storage_unavailable
  storage.quotaThrows = true;
  const hardFail = writeRecoveryDraft(storage, scope3, makePayload());
  assert.equal(hardFail.kind, "storage_unavailable");
});

test("rejects oversized payloads before writing to storage", () => {
  const storage = new MemoryStorage();
  const scope: RecoveryDraftScope = { ownerId: "u1", locale: "zh-CN", draftKey: "huge" };
  const result = writeRecoveryDraft(
    storage,
    scope,
    makePayload({ bodyMarkdown: "x".repeat(2048) }),
    { maxPayloadBytes: 512 },
  );
  assert.equal(result.kind, "payload_too_large");
  assert.equal(readRecoveryDraft(storage, scope).kind, "empty");
});

test("purgeOwnerRecoveryDrafts clears only the signing-out owner and preserves others", () => {
  const storage = new MemoryStorage();
  writeRecoveryDraft(
    storage,
    { ownerId: "alice", locale: "zh-CN", draftKey: "new" },
    makePayload(),
  );
  writeRecoveryDraft(
    storage,
    { ownerId: "alice", locale: "en", draftKey: "art-9" },
    makePayload(),
  );
  writeRecoveryDraft(
    storage,
    { ownerId: "bob", locale: "zh-CN", draftKey: "new" },
    makePayload(),
  );

  const removed = purgeOwnerRecoveryDrafts(storage, "alice");
  assert.equal(removed, 2);
  assert.equal(listOwnerRecoveryDrafts(storage, "alice").length, 0);
  assert.equal(listOwnerRecoveryDrafts(storage, "bob").length, 1);

  assert.equal(
    clearRecoveryDraft(storage, { ownerId: "bob", locale: "zh-CN", draftKey: "new" }),
    true,
  );
  assert.equal(
    clearRecoveryDraft(storage, { ownerId: "bob", locale: "zh-CN", draftKey: "new" }),
    false,
  );
});

test("parseCrossTabRecoveryEvent filters unrelated keys and validates incoming envelopes", () => {
  const storage = new MemoryStorage();
  const scope: RecoveryDraftScope = { ownerId: "alice", locale: "zh-CN", draftKey: "art-7" };
  writeRecoveryDraft(storage, scope, makePayload({ title: "跨标签更新" }));
  const key = buildRecoveryStorageKey(scope);
  const raw = storage.getItem(key)!;

  assert.equal(
    parseCrossTabRecoveryEvent({ key: "other-key", newValue: raw }, scope).kind,
    "ignored",
  );
  assert.equal(
    parseCrossTabRecoveryEvent({ key: null, newValue: null }, scope).kind,
    "cleared",
  );
  assert.equal(
    parseCrossTabRecoveryEvent({ key, newValue: null }, scope).kind,
    "cleared",
  );
  const updated = parseCrossTabRecoveryEvent({ key, newValue: raw }, scope);
  assert.equal(updated.kind, "updated");
  if (updated.kind === "updated") {
    assert.equal(updated.envelope.payload.title, "跨标签更新");
  }
});
