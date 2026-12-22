import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";

import {
  summarizeWritingPersistenceState,
  type WritingPersistenceInput,
} from "./writing-recovery-contract.ts";
import { parseWritingBackup } from "./writing-backup.ts";
import {
  bindWritingUnload,
  canLeaveWriting,
  WritingSession,
  type WritingDraft,
} from "./writing-session.ts";
import {
  WritingRecoveryController,
  type RecoverySnapshot,
} from "./writing-recovery-controller.ts";
import { IndexedWritingRecoveryStore } from "./writing-recovery-store.ts";

function makeDraft(overrides: Partial<WritingDraft> = {}): WritingDraft {
  return {
    title: "无浪潮初稿",
    summary: "一段摘要",
    locale: "zh-CN",
    workType: "other",
    editorState: {
      root: {
        type: "root",
        version: 1,
        children: [
          {
            type: "paragraph",
            version: 1,
            children: [{ type: "text", version: 1, text: "正文第一段。" }],
          },
        ],
      },
    },
    ...overrides,
  };
}

test("persistence contract summary strictly separates server-confirmed, local-cached, memory-only, storage-unavailable, and unconfirmed-submit states", () => {
  const base: WritingPersistenceInput = {
    guard: { dirty: false, revision: 0 },
    lastConfirmedServerSaveAt: "2026-12-22T10:00:00.000Z",
    lastLocalCacheAt: null,
    localRecoveryEnabled: false,
    hasUncertainSubmit: false,
    storageFaultMessage: null,
  };

  const clean = summarizeWritingPersistenceState(base, "zh-CN");
  assert.equal(clean.kind, "server-confirmed");
  assert.equal(clean.shouldWarnBeforeUnload, false);
  assert.equal(clean.blocksSilentReplay, false);
  assert.match(clean.headline, /已保存到服务器/);

  const memOnly = summarizeWritingPersistenceState(
    { ...base, guard: { dirty: true, revision: 1 } },
    "zh-CN",
  );
  assert.equal(memOnly.kind, "unsaved-memory-only");
  assert.equal(memOnly.shouldWarnBeforeUnload, true);
  assert.match(memOnly.guidance, /刷新或关闭标签页将丢失/);

  const localCached = summarizeWritingPersistenceState(
    {
      ...base,
      guard: { dirty: true, revision: 2 },
      localRecoveryEnabled: true,
      lastLocalCacheAt: "2026-12-22T10:05:00.000Z",
    },
    "zh-CN",
  );
  assert.equal(localCached.kind, "local-cached-unsaved");
  assert.equal(localCached.shouldWarnBeforeUnload, true);
  assert.match(localCached.guidance, /不是服务器自动保存/);

  const storageFailed = summarizeWritingPersistenceState(
    {
      ...base,
      guard: { dirty: true, revision: 3 },
      localRecoveryEnabled: true,
      storageFaultMessage: "QuotaExceededError",
    },
    "zh-CN",
  );
  assert.equal(storageFailed.kind, "storage-unavailable");
  assert.equal(storageFailed.shouldWarnBeforeUnload, true);
  assert.match(storageFailed.guidance, /JSON 备份/);
  assert.match(storageFailed.guidance, /QuotaExceededError/);

  // Unconfirmed submit always wins precedence and blocks silent replay.
  const unconfirmed = summarizeWritingPersistenceState(
    {
      ...base,
      guard: { dirty: false, revision: 3 },
      localRecoveryEnabled: true,
      lastLocalCacheAt: "2026-12-22T10:06:00.000Z",
      hasUncertainSubmit: true,
      storageFaultMessage: "QuotaExceededError",
    },
    "en",
  );
  assert.equal(unconfirmed.kind, "unconfirmed-submit");
  assert.equal(unconfirmed.shouldWarnBeforeUnload, true);
  assert.equal(unconfirmed.blocksSilentReplay, true);
  assert.match(unconfirmed.guidance, /duplicate article/i);
});

test("beforeunload guard and WritingSession leave token track same-tick edits and server acknowledgements", () => {
  const initial = makeDraft();
  const session = new WritingSession(initial);
  const target = new EventTarget();
  let pendingCreate = false;

  const unbind = bindWritingUnload(() => session.getSnapshot().dirty || pendingCreate, target);
  try {
    const cleanEvent = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(cleanEvent);
    assert.equal(cleanEvent.defaultPrevented, false);

    const edited = makeDraft({ title: "修改后的标题" });
    const dirtyGuard = session.update(edited);
    assert.equal(dirtyGuard.dirty, true);
    const dirtyEvent = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(dirtyEvent);
    assert.equal(dirtyEvent.defaultPrevented, true);

    const token = { editorKey: "draft:new", revision: dirtyGuard.revision };
    assert.equal(canLeaveWriting(token, "draft:new", dirtyGuard, false), true);
    assert.equal(canLeaveWriting(token, "draft:new", dirtyGuard, true), false);

    const acked = session.acknowledge(edited);
    assert.equal(acked.dirty, false);
    const afterAck = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(afterAck);
    assert.equal(afterAck.defaultPrevented, false);

    pendingCreate = true;
    const pendingEvent = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(pendingEvent);
    assert.equal(pendingEvent.defaultPrevented, true);
  } finally {
    unbind();
  }
});

test("multi-tab branches, cross-account isolation, and uncertain submit fences hold end-to-end on IndexedWritingRecoveryStore", async (t) => {
  const factory = new IDBFactory();
  const dbName = randomUUID();
  const storeA = new IndexedWritingRecoveryStore({ factory: () => factory, name: dbName });
  const storeB = new IndexedWritingRecoveryStore({ factory: () => factory, name: dbName });
  const storeOther = new IndexedWritingRecoveryStore({ factory: () => factory, name: dbName });

  let nowMs = Date.parse("2026-12-22T12:00:00.000Z");
  const clock = () => nowMs;

  const articleId = randomUUID();
  const snap1: RecoverySnapshot = {
    dirty: true,
    base: { articleId, locale: "zh-CN", revision: "3" },
    draft: makeDraft({ title: "Tab 1 版本" }),
  };
  const snap2: RecoverySnapshot = {
    dirty: true,
    base: { articleId, locale: "zh-CN", revision: "3" },
    draft: makeDraft({ title: "Tab 2 版本" }),
  };

  const tab1 = new WritingRecoveryController({
    store: storeA,
    actor: async () => "author-a",
    snapshot: () => structuredClone(snap1),
    now: clock,
    delayMs: 10000,
    identityLost: () => {},
  });
  const tab2 = new WritingRecoveryController({
    store: storeB,
    actor: async () => "author-a",
    snapshot: () => structuredClone(snap2),
    now: clock,
    delayMs: 10000,
    identityLost: () => {},
  });
  const otherUser = new WritingRecoveryController({
    store: storeOther,
    actor: async () => "author-b",
    snapshot: () => structuredClone(snap1),
    now: clock,
    delayMs: 10000,
    identityLost: () => {},
  });

  t.after(() => {
    tab1.dispose();
    tab2.dispose();
    otherUser.dispose();
    storeA.close();
    storeB.close();
    storeOther.close();
  });

  await tab1.connect("author-a");
  await tab1.enable();
  tab1.noteChange();
  assert.equal(await tab1.flush(), true);

  nowMs += 2000;
  await tab2.connect("author-a");
  assert.equal(
    tab2.getSnapshot().status,
    "ready",
    "second tab for the same account inherits explicit consent",
  );
  tab2.noteChange();
  assert.equal(await tab2.flush(), true);

  // Both tabs preserve separate branches without silently overwriting each other.
  await tab1.connect("author-a");
  assert.equal(tab1.getSnapshot().entries.length, 2);
  assert.deepEqual(
    tab1
      .getSnapshot()
      .entries.map((entry) => parseWritingBackup(entry.backup).draft.title)
      .sort(),
    ["Tab 1 版本", "Tab 2 版本"],
  );

  // Recording an in-flight/uncertain server write marks the bundle so refresh never replays silently.
  await tab1.beforeServerWrite();
  const uncertainEntry = tab1
    .getSnapshot()
    .entries.find(
      (entry) => parseWritingBackup(entry.backup).draft.title === "Tab 1 版本",
    );
  assert.equal(
    uncertainEntry?.outcomeUnknown,
    true,
    "beforeServerWrite must persist outcomeUnknown marker",
  );

  // Account switch: author-b sees zero entries from author-a.
  await otherUser.connect("author-b");
  assert.equal(otherUser.getSnapshot().status, "off");
  assert.equal(otherUser.getSnapshot().entries.length, 0);
});

test("storage-unavailable store reports a fault and drives storage-unavailable persistence guidance", async (t) => {
  const unavailableStore = new IndexedWritingRecoveryStore({
    factory: () => {
      throw new Error("IndexedDB unavailable");
    },
    name: randomUUID(),
  });
  const snap: RecoverySnapshot = {
    dirty: true,
    base: { articleId: null, locale: "zh-CN", revision: null },
    draft: makeDraft({ title: "离线无存储草稿" }),
  };
  const controller = new WritingRecoveryController({
    store: unavailableStore,
    actor: async () => "author-a",
    snapshot: () => structuredClone(snap),
    now: () => Date.parse("2026-12-22T12:10:00.000Z"),
    delayMs: 10000,
    identityLost: () => {},
  });
  t.after(() => {
    controller.dispose();
    unavailableStore.close();
  });

  await controller.connect("author-a");
  const snapState = controller.getSnapshot();
  assert.equal(snapState.status, "error");
  assert.ok(snapState.error.length > 0, "unavailable storage must surface a visible error");

  const summary = summarizeWritingPersistenceState(
    {
      guard: { dirty: snap.dirty, revision: 1 },
      lastConfirmedServerSaveAt: null,
      lastLocalCacheAt: null,
      localRecoveryEnabled: true,
      hasUncertainSubmit: false,
      storageFaultMessage: snapState.error,
    },
    "zh-CN",
  );
  assert.equal(summary.kind, "storage-unavailable");
  assert.equal(summary.shouldWarnBeforeUnload, true);
  assert.match(summary.guidance, /JSON 备份/);
});
