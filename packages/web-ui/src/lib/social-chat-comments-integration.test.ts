import assert from "node:assert/strict";
import test from "node:test";
import {
  formatQuoteExcerpt,
  normalizePastedMessageText,
  resolveComposerShortcut,
  validateMessageBeforeSubmit,
} from "./messaging/message-composer-shortcuts.ts";
import {
  createUnreadBadgeSyncBus,
  parseUnreadSyncEvent,
  type UnreadSyncTransport,
} from "./messaging/unread-badge-sync.ts";
import { createAuthorRelationshipCache } from "./social/author-relationship-cache.ts";
import {
  isSafeCommentLinkHref,
  validateCommentSubmission,
} from "./comments/comment-moderation-guard.ts";

test("message composer shortcuts, paste normalization, and submit validation work cleanly", () => {
  assert.equal(resolveComposerShortcut({ key: "Enter", metaKey: true }).kind, "submit");
  assert.equal(resolveComposerShortcut({ key: "Enter", ctrlKey: true }).kind, "submit");
  assert.equal(resolveComposerShortcut({ key: "Enter", metaKey: true, isComposing: true }).kind, "noop");
  assert.equal(resolveComposerShortcut({ key: "Escape", hasReplyTarget: true }).kind, "cancel-reply");
  assert.equal(resolveComposerShortcut({ key: "Escape", hasReplyTarget: false }).kind, "noop");

  assert.equal(normalizePastedMessageText("a\r\n\r\n\r\n\r\n\r\nb  "), "a\n\n\nb");
  assert.equal(formatQuoteExcerpt("Hello   world", 100), "Hello world");
  assert.equal(formatQuoteExcerpt("a".repeat(50), 10), "aaaaaaaaa…");

  assert.equal(validateMessageBeforeSubmit({ draft: "   ", sending: false, viewerId: "u1" }).ok, false);
  assert.equal(validateMessageBeforeSubmit({ draft: "hi", sending: true, viewerId: "u1" }).ok, false);
  assert.equal(validateMessageBeforeSubmit({ draft: "hi", sending: false, viewerId: null }).ok, false);
  assert.deepEqual(
    validateMessageBeforeSubmit({ draft: "  hello  ", sending: false, viewerId: "u1" }),
    { ok: true, trimmed: "hello" },
  );
});

test("unread badge sync bus isolates events per actor and validates payloads", () => {
  const listeners = new Set<(raw: string) => void>();
  const memoryTransport: UnreadSyncTransport = {
    postMessage(raw) {
      for (const l of listeners) l(raw);
    },
    subscribe(l) {
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
  };

  const receivedAlice: string[] = [];
  const receivedBob: string[] = [];
  const busAlice = createUnreadBadgeSyncBus("alice", memoryTransport);
  const busBob = createUnreadBadgeSyncBus("bob", memoryTransport);
  busAlice.subscribe((e) => receivedAlice.push(e.type));
  busBob.subscribe((e) => receivedBob.push(e.type));

  busAlice.publish({ type: "conversation-read", actorId: "alice", conversationId: "c1", timestampMs: 1000 });
  assert.deepEqual(receivedAlice, ["conversation-read"]);
  assert.deepEqual(receivedBob, []);
  assert.equal(parseUnreadSyncEvent("not-json"), null);
  assert.equal(parseUnreadSyncEvent(JSON.stringify({ type: "inbox-unread-total", actorId: "a", totalUnread: -1, timestampMs: 1 })), null);

  busAlice.close();
  busBob.close();
});

test("author relationship cache handles optimistic mutual follow transitions and rollback", () => {
  const cache = createAuthorRelationshipCache();
  const seen: string[] = [];
  cache.subscribe((_id, val) => {
    if (val) seen.push(val.status);
  });

  cache.set({ userId: "author-1", isFollowing: false, followsViewer: true, followerCount: 10 }, 1000);
  assert.equal(cache.get("author-1")?.status, "followed_by");

  const { previous, next } = cache.applyOptimisticFollow("author-1", true, 2000);
  assert.equal(next?.status, "mutual");
  assert.equal(next?.followerCount, 11);

  cache.rollback("author-1", previous);
  assert.equal(cache.get("author-1")?.status, "followed_by");
  assert.equal(cache.get("author-1")?.followerCount, 10);
  assert.deepEqual(seen, ["followed_by", "mutual", "followed_by"]);
});

test("comment moderation guard enforces length, paragraph limits, rapid duplicates, and safe URLs", () => {
  assert.equal(validateCommentSubmission({ text: "  \n  " }).ok, false);
  assert.equal(validateCommentSubmission({ text: "x".repeat(5001) }).ok, false);
  assert.equal(
    validateCommentSubmission({ text: Array.from({ length: 21 }, (_, i) => `p${i}`).join("\n") }).ok,
    false,
  );
  assert.equal(
    validateCommentSubmission({
      text: "Same comment",
      lastSubmittedText: "Same comment",
      lastSubmittedAtMs: 10_000,
      nowMs: 12_000,
    }).ok,
    false,
  );
  assert.equal(
    validateCommentSubmission({
      text: "Same comment",
      lastSubmittedText: "Same comment",
      lastSubmittedAtMs: 10_000,
      nowMs: 25_000,
    }).ok,
    true,
  );

  assert.equal(isSafeCommentLinkHref("https://example.com/essay"), true);
  assert.equal(isSafeCommentLinkHref("/articles/night-train"), true);
  assert.equal(isSafeCommentLinkHref("javascript:alert(1)"), false);
  assert.equal(isSafeCommentLinkHref("//evil.example.com"), false);
});
