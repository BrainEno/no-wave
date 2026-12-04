-- SQLite counterpart to the PostgreSQL moderation schema (ADR 0026).
-- Keep this migration SQLite-native; do not execute PostgreSQL migrations here.
-- The columns, the checks and the partial indexes are the same ones the
-- PostgreSQL migration declares, so the two providers store the same records
-- and answer the same questions.
--
-- The shapes here are the ones the moderation service relies on:
--
--  * a *case* collects the reports about one target. It is the queue entry,
--    and it is what a reviewer reads. There is at most one open case per
--    target, so a second reader cannot split the queue by reporting the same
--    thing twice (ADR 0026 P7);
--  * a *decision* is what an eligible reviewer concluded. There is at most one
--    per case: a second decision would overwrite the record of what was done,
--    and the appeal would have nothing to appeal;
--  * a *hold* is the one reversible action the first release can take. It is
--    separate from the decision so that a reversal releases exactly the hold
--    it was made for, and nothing else;
--  * an *appeal* is the subject's answer. At most one per decision.
--
-- Timestamps are epoch milliseconds in a bigint column, like the other
-- provider-local operational tables: the two providers then keep byte-identical
-- schemas, and every comparison the retention sweep makes is a numeric one.
--
-- The columns that carry a report's free text are deliberately separate from
-- the audit trail. The evidence is deleted 90 days after the case closes; the
-- audit record says what was decided and by whom, and outlives it by a year.
CREATE TABLE moderation_cases (
  id text PRIMARY KEY CHECK (length(id) = 36),
  status text NOT NULL CHECK (status IN ('open', 'decided', 'appealed', 'closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  target_type text NOT NULL CHECK (target_type IN ('article', 'comment', 'profile', 'message')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 300),
  subject_id text CHECK (subject_id IS NULL OR length(subject_id) BETWEEN 1 AND 300),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  closed_at bigint,
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
-- One open case per target. A closed case does not block a later report: the
-- partial index is what makes that true.
CREATE UNIQUE INDEX moderation_cases_open_target_idx
  ON moderation_cases (target_type, target_id) WHERE status IN ('open', 'decided', 'appealed');
CREATE INDEX moderation_cases_queue_idx ON moderation_cases (status, created_at, id);
CREATE INDEX moderation_cases_subject_idx ON moderation_cases (subject_id, created_at, id) WHERE subject_id IS NOT NULL;

CREATE TABLE moderation_reports (
  id text PRIMARY KEY CHECK (length(id) = 36),
  case_id text NOT NULL REFERENCES moderation_cases(id) ON DELETE CASCADE,
  reporter_id text NOT NULL CHECK (length(reporter_id) BETWEEN 1 AND 300),
  target_type text NOT NULL CHECK (target_type IN ('article', 'comment', 'profile', 'message')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 300),
  reason text NOT NULL CHECK (reason IN ('spam', 'harassment', 'hate', 'sexual_content', 'violence',
    'self_harm', 'misinformation', 'copyright_or_privacy', 'personal_data', 'other')),
  note text CHECK (note IS NULL OR length(note) <= 2000),
  -- The one-message snapshot a message report carries. It is the only copy of
  -- the reported text that outlives the conversation.
  evidence text CHECK (evidence IS NULL OR length(evidence) <= 8000),
  idempotency_key_hash text NOT NULL CHECK (length(idempotency_key_hash) = 64),
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  created_at bigint NOT NULL,
  UNIQUE (reporter_id, idempotency_key_hash),
  UNIQUE (reporter_id, target_type, target_id, reason)
);
CREATE INDEX moderation_reports_case_idx ON moderation_reports (case_id, created_at, id);

CREATE TABLE moderation_decisions (
  id text PRIMARY KEY CHECK (length(id) = 36),
  case_id text NOT NULL REFERENCES moderation_cases(id) ON DELETE CASCADE,
  reviewer_id text NOT NULL CHECK (length(reviewer_id) BETWEEN 1 AND 300),
  action text NOT NULL CHECK (action IN ('no_action', 'visibility_hold')),
  reason_category text NOT NULL CHECK (reason_category IN ('no_action', 'harmful_content', 'harassment',
    'hate', 'sexual_content', 'violence', 'self_harm', 'misinformation', 'privacy_or_copyright', 'spam')),
  -- The deadline is written when the notice is, not when the decision is: a
  -- decision whose notice failed must not burn the subject's appeal window.
  notice_sent_at bigint,
  appeal_deadline bigint,
  idempotency_key_hash text NOT NULL CHECK (length(idempotency_key_hash) = 64),
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  created_at bigint NOT NULL,
  UNIQUE (reviewer_id, idempotency_key_hash)
);
CREATE UNIQUE INDEX moderation_decisions_case_idx ON moderation_decisions (case_id);
CREATE INDEX moderation_decisions_unnoticed_idx ON moderation_decisions (created_at, id) WHERE notice_sent_at IS NULL;

CREATE TABLE moderation_holds (
  id text PRIMARY KEY CHECK (length(id) = 36),
  case_id text NOT NULL REFERENCES moderation_cases(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('article', 'comment', 'profile', 'message')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 300),
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at bigint NOT NULL,
  released_at bigint,
  -- A released hold is kept: it is the record that the target was hidden and
  -- then restored, and the audit trail points at it.
  CHECK ((active = 1) = (released_at IS NULL))
);
CREATE UNIQUE INDEX moderation_holds_case_idx ON moderation_holds (case_id);
CREATE INDEX moderation_holds_active_idx ON moderation_holds (target_type, active, target_id);

CREATE TABLE moderation_appeals (
  id text PRIMARY KEY CHECK (length(id) = 36),
  decision_id text NOT NULL REFERENCES moderation_decisions(id) ON DELETE CASCADE,
  case_id text NOT NULL REFERENCES moderation_cases(id) ON DELETE CASCADE,
  subject_id text NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 300),
  status text NOT NULL CHECK (status IN ('pending', 'upheld', 'reversed')),
  note text CHECK (note IS NULL OR length(note) <= 2000),
  resolver_id text CHECK (resolver_id IS NULL OR length(resolver_id) BETWEEN 1 AND 300),
  idempotency_key_hash text NOT NULL CHECK (length(idempotency_key_hash) = 64),
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  created_at bigint NOT NULL,
  resolved_at bigint,
  UNIQUE (subject_id, idempotency_key_hash),
  CHECK ((status = 'pending') = (resolved_at IS NULL))
);
CREATE UNIQUE INDEX moderation_appeals_decision_idx ON moderation_appeals (decision_id);

-- The audit trail records who did what. It never carries evidence text: a
-- reviewer reading a case leaves a trace, but the trace does not copy the
-- report.
CREATE TABLE moderation_audit (
  id text PRIMARY KEY CHECK (length(id) = 36),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 300),
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  case_id text REFERENCES moderation_cases(id) ON DELETE CASCADE,
  created_at bigint NOT NULL
);
CREATE INDEX moderation_audit_case_idx ON moderation_audit (case_id, created_at, id);
CREATE INDEX moderation_audit_created_idx ON moderation_audit (created_at, id);
