/**
 * The messaging semantics of ADR 0070, run against every provider.
 *
 * The behaviours here are the ones a message system is judged by, and each of
 * them is a promise about what a person sees rather than about a column:
 *
 * - a message that is replayed is one message, not two (§4);
 * - a reply and a quote point at the message they name (§5);
 * - a withdrawal leaves a tombstone, not a hole, and only the author can make
 *   one, and only inside the window (§6);
 * - a block hides both sides and stops the sending (§2);
 * - a receiving preference is decided when the message is written, and the
 *   recipient does not see what it excluded (§3, §4);
 * - deleting a conversation is per participant, and new activity brings it
 *   back for that participant alone (§1);
 * - a deactivated account cannot write (§7).
 *
 * The suite runs against SQLite and PostgreSQL through the shared fixtures, so
 * a behaviour that only one engine implements fails here rather than in
 * production. The PostgreSQL half is skipped when no `TEST_DATABASE_URL` is
 * set, which is why the *schema* has its own parity gate
 * (`messaging-schema-parity.test.ts`): a skipped half says nothing about the
 * schema.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  AccountDeactivatedError,
  ConversationAccessError,
  ConversationInputError,
  MessageBlockedError,
  MessageRevokeWindowClosedError,
  MessageRevokedError,
} from "../domain/errors.ts";
import { REVOKED_MESSAGE_BODY, DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS } from "../domain/message-semantics.ts";
import { registerForEngines, registerPostgresStore } from "./test-support/persistence-adapter-contract-fixtures.ts";

registerPostgresStore();

function registerMessagingContracts(adapterName: string, fixture: () => Promise<unknown>, options = {}) {
  test(`${adapterName}: a replayed message is one message with one delivery record`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const sender = `messaging-sender-${suffix}`;
    const recipient = `messaging-recipient-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: sender, participantIds: [recipient] });
      const input = {
        conversationId: conversation.id, senderId: sender, body: "One message, twice.", idempotencyKey: `messaging-once-${suffix}`,
      };
      const first = await runtime.store.persistMessage(input);
      const replay = await runtime.store.persistMessage(input);
      assert.equal(replay.duplicate, true);
      assert.equal(replay.id, first.id);
      assert.deepEqual(first.delivery, { delivered: 1, read: 0, suppressed: 0 });
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: the author sees the delivery counts and the recipient does not`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const sender = `messaging-author-${suffix}`;
    const recipient = `messaging-reader-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: sender, participantIds: [recipient] });
      const message = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: sender, body: "Did you get this?", idempotencyKey: `messaging-delivery-${suffix}`,
      });
      const authorView = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: sender, limit: 10 });
      assert.deepEqual(authorView[0]?.delivery, { delivered: 1, read: 0, suppressed: 0 });
      const recipientView = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: recipient, limit: 10 });
      // The counts are the author's. A recipient learns nothing about the
      // other recipients' state, and here there are none besides them.
      assert.equal(recipientView[0]?.delivery, null);
      await runtime.store.markConversationAsRead({ conversationId: conversation.id, actorId: recipient });
      const afterRead = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: sender, limit: 10 });
      assert.deepEqual(afterRead[0]?.delivery, { delivered: 1, read: 1, suppressed: 0 });
      assert.equal(message.body, "Did you get this?");
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a reply and a quote point at the messages they name`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const sender = `messaging-reply-author-${suffix}`;
    const other = `messaging-reply-other-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: sender, participantIds: [other] });
      const first = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: sender, body: "The original.", idempotencyKey: `messaging-first-${suffix}`,
      });
      const second = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: other, body: "The answer.", idempotencyKey: `messaging-second-${suffix}`,
        replyToMessageId: first.id, quotedMessageId: first.id,
      });
      assert.equal(second.replyToMessageId, first.id);
      assert.equal(second.quotedMessageId, first.id);
      const view = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: sender, limit: 10 });
      const stored = view.find((message: any) => message.id === second.id);
      assert.equal(stored?.replyToMessageId, first.id);
      assert.equal(stored?.quotedMessageId, first.id);
      // A message with no references has none.
      assert.equal(view.find((message: any) => message.id === first.id)?.replyToMessageId, null);
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a withdrawal leaves a tombstone and only the author may make one`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const author = `messaging-withdraw-author-${suffix}`;
    const other = `messaging-withdraw-other-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: author, participantIds: [other] });
      const message = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: author, body: "Never mind.", idempotencyKey: `messaging-withdraw-${suffix}`,
      });
      const now = new Date().toISOString();
      const revoked = await runtime.store.revokeMessage({
        messageId: message.id, conversationId: conversation.id, actorId: author, now, windowSeconds: DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS,
      });
      assert.equal(revoked?.body, REVOKED_MESSAGE_BODY);
      assert.ok(revoked?.revokedAt, "a withdrawn message says when it was withdrawn");
      // The row and its place in the conversation survive: a withdrawal is not
      // a delete.
      const view = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: other, limit: 10 });
      assert.equal(view.length, 1);
      assert.equal(view[0]?.body, REVOKED_MESSAGE_BODY);
      // Withdrawing it again is the same answer, not a failure.
      const again = await runtime.store.revokeMessage({
        messageId: message.id, conversationId: conversation.id, actorId: author, now, windowSeconds: DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS,
      });
      assert.equal(again?.id, message.id);
      // Somebody else's message cannot be withdrawn, and the answer does not
      // say that it exists.
      const notMine = await runtime.store.revokeMessage({
        messageId: message.id, conversationId: conversation.id, actorId: other, now, windowSeconds: DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS,
      });
      assert.equal(notMine, null);
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a withdrawal outside the window is refused and the message stays`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const author = `messaging-window-author-${suffix}`;
    const other = `messaging-window-other-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: author, participantIds: [other] });
      const message = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: author, body: "Too late.", idempotencyKey: `messaging-window-${suffix}`,
      });
      const late = new Date(Date.now() + (DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS + 60) * 1000).toISOString();
      await assert.rejects(
        Promise.resolve().then(() => runtime.store.revokeMessage({
          messageId: message.id, conversationId: conversation.id, actorId: author, now: late, windowSeconds: DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS,
        })),
        MessageRevokeWindowClosedError,
      );
      const view = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: other, limit: 10 });
      assert.equal(view[0]?.body, "Too late.");
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a message cannot answer a withdrawn message`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const author = `messaging-tombstone-author-${suffix}`;
    const other = `messaging-tombstone-other-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: author, participantIds: [other] });
      const message = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: author, body: "Gone soon.", idempotencyKey: `messaging-tombstone-${suffix}`,
      });
      await runtime.store.revokeMessage({
        messageId: message.id, conversationId: conversation.id, actorId: author, now: new Date().toISOString(), windowSeconds: DEFAULT_MESSAGE_REVOKE_WINDOW_SECONDS,
      });
      await assert.rejects(
        Promise.resolve().then(() => runtime.store.persistMessage({
          conversationId: conversation.id, senderId: other, body: "What did you say?", idempotencyKey: `messaging-tombstone-reply-${suffix}`,
          replyToMessageId: message.id,
        })),
        MessageRevokedError,
      );
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a block hides both sides and stops the sending`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const blocker = `messaging-blocker-${suffix}`;
    const blocked = `messaging-blocked-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: blocker, participantIds: [blocked] });
      const message = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: blocker, body: "Before the block.", idempotencyKey: `messaging-block-${suffix}`,
      });
      const block = await runtime.store.createMessageBlock({ actorId: blocked, blockedUserId: blocker });
      assert.equal(block.blockerId, blocked);
      assert.equal(block.blockedId, blocker);
      // Blocking the same person twice is one block.
      const again = await runtime.store.createMessageBlock({ actorId: blocked, blockedUserId: blocker });
      assert.deepEqual(again, block);
      const blocks = await runtime.store.listMessageBlocks({ actorId: blocked });
      assert.equal(blocks.length, 1);
      // Neither side sees the *other* side's messages any more. A participant
      // still sees what they wrote themselves: the block hides the other
      // person, it does not delete the reader's own history.
      const blockedView = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: blocked, limit: 10 });
      assert.deepEqual(blockedView.map((entry: any) => entry.body), []);
      const blockerView = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: blocker, limit: 10 });
      assert.deepEqual(blockerView.map((entry: any) => entry.body), ["Before the block."]);
      // And a message cannot be sent across the block, from either side.
      await assert.rejects(
        Promise.resolve().then(() => runtime.store.persistMessage({
          conversationId: conversation.id, senderId: blocker, body: "Still there?", idempotencyKey: `messaging-blocked-send-${suffix}`,
        })),
        MessageBlockedError,
      );
      await assert.rejects(
        Promise.resolve().then(() => runtime.store.persistMessage({
          conversationId: conversation.id, senderId: blocked, body: "Answer me.", idempotencyKey: `messaging-blocked-answer-${suffix}`,
        })),
        MessageBlockedError,
      );
      // Lifting the block restores both sides.
      assert.equal(await runtime.store.deleteMessageBlock({ actorId: blocked, blockedUserId: blocker }), true);
      assert.equal(await runtime.store.deleteMessageBlock({ actorId: blocked, blockedUserId: blocker }), false);
      const restored = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: blocker, limit: 10 });
      assert.deepEqual(restored.map((entry: any) => entry.body), ["Before the block."]);
      assert.equal(message.body, "Before the block.");
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a user cannot block themself`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const user = `messaging-self-block-${suffix}`;
    try {
      await assert.rejects(
        Promise.resolve().then(() => runtime.store.createMessageBlock({ actorId: user, blockedUserId: user })),
        ConversationInputError,
      );
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a receiving preference decides at the moment the message is written`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const sender = `messaging-preference-sender-${suffix}`;
    const recipient = `messaging-preference-recipient-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: sender, participantIds: [recipient] });
      // The default is `all`: a preference nobody set still receives.
      const defaults = await runtime.store.getMessageReceivingPreference({ actorId: recipient, conversationId: null });
      assert.equal(defaults.mode, "all");
      assert.equal(defaults.conversationId, null);

      await runtime.store.setMessageReceivingPreference({ actorId: recipient, conversationId: null, mode: "none" });
      const suppressed = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: sender, body: "Never mind.", idempotencyKey: `messaging-suppressed-${suffix}`,
      });
      // A suppressed delivery is a recorded decision, not a missing row.
      assert.deepEqual(suppressed.delivery, { delivered: 0, read: 0, suppressed: 1 });
      // And the recipient does not see the message at all.
      const recipientView = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: recipient, limit: 10 });
      assert.deepEqual(recipientView.map((entry: any) => entry.body), []);

      // The per-conversation row wins over the global one.
      await runtime.store.setMessageReceivingPreference({ actorId: recipient, conversationId: conversation.id, mode: "all" });
      const scoped = await runtime.store.getMessageReceivingPreference({ actorId: recipient, conversationId: conversation.id });
      assert.equal(scoped.mode, "all");
      assert.equal(scoped.conversationId, conversation.id);
      const delivered = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: sender, body: "This one arrives.", idempotencyKey: `messaging-delivered-${suffix}`,
      });
      assert.deepEqual(delivered.delivery, { delivered: 1, read: 0, suppressed: 0 });
      const visible = await runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: recipient, limit: 10 });
      assert.deepEqual(visible.map((entry: any) => entry.body), ["This one arrives."]);
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a deleted conversation comes back for that participant only, and only with new activity`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const keeper = `messaging-delete-keeper-${suffix}`;
    const deleter = `messaging-delete-deleter-${suffix}`;
    try {
      const conversation = await runtime.store.createConversation({ actorId: keeper, participantIds: [deleter] });
      await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: keeper, body: "Before.", idempotencyKey: `messaging-delete-${suffix}`,
      });
      await runtime.store.deleteConversation({ conversationId: conversation.id, actorId: deleter });
      // The conversation is gone for the participant who deleted it, and still
      // there for the other one.
      assert.equal((await runtime.store.listConversations({ actorId: deleter, limit: 10 })).length, 0);
      assert.equal((await runtime.store.listConversations({ actorId: keeper, limit: 10 })).length, 1);
      await assert.rejects(
        Promise.resolve().then(() => runtime.store.listConversationMessages({ conversationId: conversation.id, actorId: deleter, limit: 10 })),
        ConversationAccessError,
      );
      // New activity brings it back — for that participant alone.
      await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: keeper, body: "After.", idempotencyKey: `messaging-delete-after-${suffix}`,
      });
      assert.equal((await runtime.store.listConversations({ actorId: deleter, limit: 10 })).length, 1);
      assert.equal((await runtime.store.listConversations({ actorId: keeper, limit: 10 })).length, 1);
    } finally { await runtime.cleanup(undefined, suffix); }
  });

  test(`${adapterName}: a deactivated account cannot write`, options, async () => {
    const runtime = await fixture() as any;
    const suffix = randomUUID();
    const sender = `messaging-deactivated-${suffix}`;
    const other = `messaging-active-${suffix}`;
    try {
      // The status lives on the account row, so the account has to exist
      // before it can be switched off.
      await runtime.store.createIdentityAccount({
        userId: sender,
        email: `messaging-deactivated-${suffix}@example.test`,
        passwordHash: "hash-before",
        session: {
          sessionId: randomUUID(), userId: sender, accessTokenId: randomUUID(),
          refreshHash: (suffix.replace(/-/g, "") + "b").padEnd(64, "b"),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          accessExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        },
      });
      const conversation = await runtime.store.createConversation({ actorId: sender, participantIds: [other] });
      // ADR 0071: a deactivation and its audit row are one fact, written in
      // one transaction, so the switch-off carries its audit with it.
      const deactivatedAt = new Date().toISOString();
      const switched = await runtime.store.setIdentityAccountStatus({
        userId: sender, status: "deactivated", deactivatedAt,
        audit: {
          id: randomUUID(),
          actorId: sender,
          action: "deactivated",
          occurredAt: deactivatedAt,
        },
        receipt: null,
      });
      assert.equal(switched.updated, true);
      await assert.rejects(
        Promise.resolve().then(() => runtime.store.persistMessage({
          conversationId: conversation.id, senderId: sender, body: "Still here?", idempotencyKey: `messaging-deactivated-${suffix}`,
        })),
        AccountDeactivatedError,
      );
      // The other side is unaffected: a deactivated account is not a reason to
      // stop somebody else's messages.
      const written = await runtime.store.persistMessage({
        conversationId: conversation.id, senderId: other, body: "Hello.", idempotencyKey: `messaging-deactivated-other-${suffix}`,
      });
      assert.equal(written.body, "Hello.");
    } finally {
      await runtime.cleanup(undefined, suffix);
    }
  });
}

registerForEngines(registerMessagingContracts);
