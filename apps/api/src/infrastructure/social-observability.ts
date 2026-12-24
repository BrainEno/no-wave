/**
 * Non-blocking, low-cardinality Prometheus observability for social features:
 * - Online chat / direct messaging (conversations, messages, replies, revokes, reads)
 * - Follow graph (follows, unfollows, mutual-follow queries)
 * - Article comments (top-level comments, replies, edits, deletions)
 *
 * Security & cardinality guardrail: never embed actor IDs, conversation IDs,
 * article slugs, or message bodies in metric labels.
 */

export type SocialOperationOutcome = "ok" | "error";

export type SocialObservabilitySnapshot = Readonly<{
  messaging: Readonly<{
    conversationsCreated: number;
    messagesSent: number;
    messagesSentWithReply: number;
    messagesRevoked: number;
    readMarks: number;
    errors: number;
  }>;
  socialGraph: Readonly<{
    follows: number;
    unfollows: number;
    graphQueries: number;
    errors: number;
  }>;
  comments: Readonly<{
    created: number;
    replied: number;
    edited: number;
    deleted: number;
    errors: number;
  }>;
}>;

export type SocialObservability = Readonly<{
  observeConversationCreated: (outcome: SocialOperationOutcome) => void;
  observeMessageSent: (input: { outcome: SocialOperationOutcome; hasReply?: boolean }) => void;
  observeMessageRevoked: (outcome: SocialOperationOutcome) => void;
  observeConversationRead: (outcome: SocialOperationOutcome) => void;
  observeFollowMutation: (input: { action: "follow" | "unfollow"; outcome: SocialOperationOutcome }) => void;
  observeGraphQuery: (outcome: SocialOperationOutcome) => void;
  observeCommentMutation: (input: {
    action: "create" | "reply" | "edit" | "delete";
    outcome: SocialOperationOutcome;
  }) => void;
  snapshot: () => SocialObservabilitySnapshot;
  renderMetrics: () => string;
}>;

export function createSocialObservability(): SocialObservability {
  let conversationsCreated = 0;
  let messagesSent = 0;
  let messagesSentWithReply = 0;
  let messagesRevoked = 0;
  let readMarks = 0;
  let messagingErrors = 0;

  let follows = 0;
  let unfollows = 0;
  let graphQueries = 0;
  let socialGraphErrors = 0;

  let commentsCreated = 0;
  let commentsReplied = 0;
  let commentsEdited = 0;
  let commentsDeleted = 0;
  let commentErrors = 0;

  const snapshot = (): SocialObservabilitySnapshot =>
    Object.freeze({
      messaging: Object.freeze({
        conversationsCreated,
        messagesSent,
        messagesSentWithReply,
        messagesRevoked,
        readMarks,
        errors: messagingErrors,
      }),
      socialGraph: Object.freeze({
        follows,
        unfollows,
        graphQueries,
        errors: socialGraphErrors,
      }),
      comments: Object.freeze({
        created: commentsCreated,
        replied: commentsReplied,
        edited: commentsEdited,
        deleted: commentsDeleted,
        errors: commentErrors,
      }),
    });

  const renderMetrics = (): string => {
    const lines = [
      "# HELP no_wave_messaging_conversations_created_total Direct-message conversations created.",
      "# TYPE no_wave_messaging_conversations_created_total counter",
      `no_wave_messaging_conversations_created_total ${conversationsCreated}`,
      "# HELP no_wave_messaging_messages_sent_total Direct messages accepted by the API.",
      "# TYPE no_wave_messaging_messages_sent_total counter",
      `no_wave_messaging_messages_sent_total{kind="standard"} ${Math.max(0, messagesSent - messagesSentWithReply)}`,
      `no_wave_messaging_messages_sent_total{kind="reply"} ${messagesSentWithReply}`,
      "# HELP no_wave_messaging_messages_revoked_total Direct messages withdrawn by their sender.",
      "# TYPE no_wave_messaging_messages_revoked_total counter",
      `no_wave_messaging_messages_revoked_total ${messagesRevoked}`,
      "# HELP no_wave_messaging_read_marks_total Conversation read-cursor updates.",
      "# TYPE no_wave_messaging_read_marks_total counter",
      `no_wave_messaging_read_marks_total ${readMarks}`,
      "# HELP no_wave_messaging_errors_total Failed messaging API operations.",
      "# TYPE no_wave_messaging_errors_total counter",
      `no_wave_messaging_errors_total ${messagingErrors}`,
      "# HELP no_wave_social_follows_total Completed author follow/unfollow mutations.",
      "# TYPE no_wave_social_follows_total counter",
      `no_wave_social_follows_total{action="follow"} ${follows}`,
      `no_wave_social_follows_total{action="unfollow"} ${unfollows}`,
      "# HELP no_wave_social_graph_queries_total Completed follower/following graph reads.",
      "# TYPE no_wave_social_graph_queries_total counter",
      `no_wave_social_graph_queries_total ${graphQueries}`,
      "# HELP no_wave_social_graph_errors_total Failed social graph operations.",
      "# TYPE no_wave_social_graph_errors_total counter",
      `no_wave_social_graph_errors_total ${socialGraphErrors}`,
      "# HELP no_wave_comments_mutations_total Completed article comment mutations.",
      "# TYPE no_wave_comments_mutations_total counter",
      `no_wave_comments_mutations_total{action="create"} ${commentsCreated}`,
      `no_wave_comments_mutations_total{action="reply"} ${commentsReplied}`,
      `no_wave_comments_mutations_total{action="edit"} ${commentsEdited}`,
      `no_wave_comments_mutations_total{action="delete"} ${commentsDeleted}`,
      "# HELP no_wave_comments_errors_total Failed article comment mutations.",
      "# TYPE no_wave_comments_errors_total counter",
      `no_wave_comments_errors_total ${commentErrors}`,
    ];
    return lines.join("\n") + "\n";
  };

  return Object.freeze({
    observeConversationCreated: (outcome) => {
      if (outcome === "ok") conversationsCreated += 1;
      else messagingErrors += 1;
    },
    observeMessageSent: ({ outcome, hasReply = false }) => {
      if (outcome === "ok") {
        messagesSent += 1;
        if (hasReply) messagesSentWithReply += 1;
      } else {
        messagingErrors += 1;
      }
    },
    observeMessageRevoked: (outcome) => {
      if (outcome === "ok") messagesRevoked += 1;
      else messagingErrors += 1;
    },
    observeConversationRead: (outcome) => {
      if (outcome === "ok") readMarks += 1;
      else messagingErrors += 1;
    },
    observeFollowMutation: ({ action, outcome }) => {
      if (outcome === "ok") {
        if (action === "follow") follows += 1;
        else unfollows += 1;
      } else {
        socialGraphErrors += 1;
      }
    },
    observeGraphQuery: (outcome) => {
      if (outcome === "ok") graphQueries += 1;
      else socialGraphErrors += 1;
    },
    observeCommentMutation: ({ action, outcome }) => {
      if (outcome === "ok") {
        if (action === "create") commentsCreated += 1;
        else if (action === "reply") commentsReplied += 1;
        else if (action === "edit") commentsEdited += 1;
        else commentsDeleted += 1;
      } else {
        commentErrors += 1;
      }
    },
    snapshot,
    renderMetrics,
  });
}
