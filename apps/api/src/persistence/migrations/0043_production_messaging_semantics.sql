-- ADR 0070: production-grade messaging semantics.
--
-- This migration extends the messaging lifecycle and the safety relations around
-- it. It never removes a row: participant-level deletion, revocation and account
-- deactivation are all *states*, and the records stay where they are (ADR 0070
-- §1, §6, §7).
--
-- The statements below are byte-identical to the SQLite counterpart
-- (`sqlite/0029_production_messaging_semantics.sql`): the schema-parity guard
-- compares them statement by statement, so a column added to one side and
-- forgotten on the other fails in every run.
--
-- The new timestamps are ISO-8601 UTC **text**, in both providers. That is not
-- a shortcut: a row that travels from one provider to the other through the
-- provider-migration journal has to mean the same thing on both sides, and a
-- text column carrying one canonical format needs no coercion rule, while a
-- `timestamptz` on one side and an epoch integer on the other would need one
-- — and that rule would be a second opinion about what a timestamp is.

-- §5 Reply and quote. Plain columns, not foreign keys: the reference must be to
-- a message *in the same conversation*, which a foreign key cannot express, so
-- the store checks it. The column stays `text` in both providers so the two
-- schemas remain identical.
ALTER TABLE messages ADD COLUMN reply_to_message_id text;
ALTER TABLE messages ADD COLUMN quoted_message_id text;

-- §6 Revocation. The row survives; the body is replaced by a tombstone and the
-- API answers an empty body plus this marker.
ALTER TABLE messages ADD COLUMN revoked_at text;

-- §1 Participant-level deletion. `deleted_at` is when this participant hid the
-- conversation from their own view. While it is set the conversation is not
-- available to them at all, and new activity in it clears the marker.
ALTER TABLE conversation_participants ADD COLUMN deleted_at text;

-- §7 Account deactivation. There was no reusable status column, so the status
-- is explicit: an account is either active or deactivated, and the moment of
-- deactivation is kept next to it.
ALTER TABLE auth_accounts ADD COLUMN status text NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'deactivated'));
ALTER TABLE auth_accounts ADD COLUMN deactivated_at text;

-- §2 Blocks. One row per block, recorded from the blocker's side; the platform
-- enforces a block symmetrically, so the row is the evidence of who blocked
-- whom rather than the direction of the visibility rule.
CREATE TABLE message_blocks (
  blocker_id text NOT NULL CHECK (length(blocker_id) BETWEEN 1 AND 300),
  blocked_id text NOT NULL CHECK (length(blocked_id) BETWEEN 1 AND 300),
  created_at text NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX message_blocks_blocked_idx ON message_blocks (blocked_id);

-- §3 Receiving preferences. An empty `conversation_id` is the global default;
-- a real one is the per-conversation override, which wins over the default.
CREATE TABLE message_receiving_preferences (
  user_id text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 300),
  conversation_id text NOT NULL CHECK (length(conversation_id) <= 300),
  mode text NOT NULL CHECK (mode IN ('all', 'following_only', 'none')),
  updated_at text NOT NULL,
  PRIMARY KEY (user_id, conversation_id)
);
CREATE INDEX message_receiving_preferences_conversation_idx
  ON message_receiving_preferences (conversation_id);

-- §4 Delivery. One row per recipient per message, written in the same
-- transaction as the message itself. `state` records the decision that was
-- made at that moment; a suppressed row is how a preference or a block stays
-- reviewable instead of being an absence.
CREATE TABLE message_deliveries (
  message_id text NOT NULL CHECK (length(message_id) BETWEEN 1 AND 300),
  user_id text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 300),
  state text NOT NULL CHECK (state IN ('delivered', 'suppressed')),
  delivered_at text,
  read_at text,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX message_deliveries_user_idx ON message_deliveries (user_id, message_id);
