-- ADR 0071: account lifecycle receipts and operational audit.
--
-- The statements below are identical to the SQLite counterpart
-- (`sqlite/0030_account_lifecycle_audit.sql`) — the schema-parity guard compares
-- them statement by statement, so a column added to one side and forgotten on
-- the other fails in every run. The two files are not byte-identical: each
-- header names its own counterpart, and the guard compares statements, not
-- comments.
--
-- The table is deliberately **not** part of the governance domain. The
-- moderation audit hangs off a case with `ON DELETE CASCADE`, so deleting a
-- case takes its audit rows with it. An account transition is not a moderation
-- case and must not disappear because somebody's content was deleted, so this
-- table has no foreign key at all: it stands on its own and has its own
-- retention clock (ADR 0071 §1).
--
-- The timestamps are ISO-8601 UTC **text**, in both providers, for the same
-- reason the messaging migration uses it: a row that travels between providers
-- through the provider-migration journal has to mean the same thing on both
-- sides without a coercion rule.
--
-- There is no address, no IP address, no password hash and no token in this
-- table. It answers "what happened to this account, who did it, and did the
-- notice arrive" — not "who is this person".
CREATE TABLE account_lifecycle_audit (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 300),
  subject_id text NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 300),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 300),
  action text NOT NULL CHECK (action IN ('deactivated', 'reactivated')),
  occurred_at text NOT NULL,
  receipt_status text NOT NULL CHECK (receipt_status IN ('pending', 'sent', 'failed', 'skipped')),
  receipt_outbox_id text,
  receipt_sent_at text,
  receipt_attempts integer NOT NULL DEFAULT 0 CHECK (receipt_attempts >= 0)
);
CREATE INDEX account_lifecycle_audit_subject_idx
  ON account_lifecycle_audit (subject_id, occurred_at, id);
CREATE INDEX account_lifecycle_audit_time_idx
  ON account_lifecycle_audit (occurred_at, id);
CREATE UNIQUE INDEX account_lifecycle_audit_receipt_idx
  ON account_lifecycle_audit (receipt_outbox_id);
