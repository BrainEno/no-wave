import assert from "node:assert/strict";
import test from "node:test";
import { createSocialObservability } from "./social-observability.ts";

test("createSocialObservability tracks messaging, follow graph, and comment metrics in Prometheus format", () => {
  const obs = createSocialObservability();
  obs.observeConversationCreated("ok");
  obs.observeMessageSent({ outcome: "ok", hasReply: false });
  obs.observeMessageSent({ outcome: "ok", hasReply: true });
  obs.observeMessageSent({ outcome: "error" });
  obs.observeMessageRevoked("ok");
  obs.observeConversationRead("ok");
  obs.observeFollowMutation({ action: "follow", outcome: "ok" });
  obs.observeFollowMutation({ action: "unfollow", outcome: "ok" });
  obs.observeGraphQuery("ok");
  obs.observeGraphQuery("error");
  obs.observeCommentMutation({ action: "create", outcome: "ok" });
  obs.observeCommentMutation({ action: "reply", outcome: "ok" });
  obs.observeCommentMutation({ action: "edit", outcome: "ok" });
  obs.observeCommentMutation({ action: "delete", outcome: "ok" });
  obs.observeCommentMutation({ action: "create", outcome: "error" });

  const snap = obs.snapshot();
  assert.deepEqual(snap, {
    messaging: {
      conversationsCreated: 1,
      messagesSent: 2,
      messagesSentWithReply: 1,
      messagesRevoked: 1,
      readMarks: 1,
      errors: 1,
    },
    socialGraph: {
      follows: 1,
      unfollows: 1,
      graphQueries: 1,
      errors: 1,
    },
    comments: {
      created: 1,
      replied: 1,
      edited: 1,
      deleted: 1,
      errors: 1,
    },
  });

  const text = obs.renderMetrics();
  assert.match(text, /no_wave_messaging_conversations_created_total 1/);
  assert.match(text, /no_wave_messaging_messages_sent_total\{kind="standard"\} 1/);
  assert.match(text, /no_wave_messaging_messages_sent_total\{kind="reply"\} 1/);
  assert.match(text, /no_wave_social_follows_total\{action="follow"\} 1/);
  assert.match(text, /no_wave_comments_mutations_total\{action="reply"\} 1/);
  assert.match(text, /no_wave_comments_errors_total 1/);
});
