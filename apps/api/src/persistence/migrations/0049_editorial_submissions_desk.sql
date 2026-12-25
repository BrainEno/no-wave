-- Editorial Submissions Intake, Double-Blind Peer Review & Serialization Desk (PostgreSQL).
-- Supports multi-publication scoping, idempotent manuscript intake, blind PII redaction,
-- COI-safe reader assignments, round-scoped weighted review ballots, immutable audit logs,
-- and persistent serialized work release schedules.

CREATE TABLE editorial_submissions (
  id text PRIMARY KEY,
  publication_id text NOT NULL,
  blind_token text NOT NULL UNIQUE,
  idempotency_key text NOT NULL,
  author_user_id text NOT NULL,
  author_name text NOT NULL,
  author_email text NOT NULL DEFAULT '',
  author_handle text NOT NULL DEFAULT '',
  author_affiliation text NOT NULL DEFAULT '',
  title text NOT NULL,
  body_text text NOT NULL,
  redacted_body_text text NOT NULL,
  redaction_count integer NOT NULL DEFAULT 0 CHECK (redaction_count >= 0),
  genre text NOT NULL,
  word_count integer NOT NULL CHECK (word_count > 0),
  language text NOT NULL CHECK (language IN ('zh-CN', 'zh-TW', 'en')),
  simultaneous_submission boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (
    status IN (
      'received',
      'under_review',
      'revision_requested',
      'accepted',
      'declined',
      'withdrawn'
    )
  ),
  revision_round integer NOT NULL DEFAULT 1 CHECK (revision_round >= 1),
  required_readers integer NOT NULL DEFAULT 2 CHECK (required_readers BETWEEN 1 AND 7),
  decision_note text,
  submitted_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  decided_at timestamptz,
  UNIQUE (publication_id, idempotency_key)
);

CREATE INDEX editorial_submissions_pub_status_idx
  ON editorial_submissions(publication_id, status, updated_at DESC);

CREATE INDEX editorial_submissions_author_idx
  ON editorial_submissions(author_user_id, updated_at DESC);

CREATE TABLE editorial_submission_assignments (
  id text PRIMARY KEY,
  submission_id text NOT NULL REFERENCES editorial_submissions(id) ON DELETE CASCADE,
  publication_id text NOT NULL,
  reader_user_id text NOT NULL,
  reader_role text NOT NULL CHECK (
    reader_role IN ('first_reader', 'genre_editor', 'managing_editor', 'guest_critic')
  ),
  reader_affiliation text NOT NULL DEFAULT '',
  assigned_by text NOT NULL,
  assigned_at timestamptz NOT NULL,
  UNIQUE (submission_id, reader_user_id)
);

CREATE INDEX editorial_submission_assignments_reader_idx
  ON editorial_submission_assignments(reader_user_id, assigned_at DESC);

CREATE INDEX editorial_submission_assignments_pub_idx
  ON editorial_submission_assignments(publication_id, submission_id);

CREATE TABLE editorial_submission_ballots (
  id text PRIMARY KEY,
  submission_id text NOT NULL REFERENCES editorial_submissions(id) ON DELETE CASCADE,
  publication_id text NOT NULL,
  reader_user_id text NOT NULL,
  reader_role text NOT NULL CHECK (
    reader_role IN ('first_reader', 'genre_editor', 'managing_editor', 'guest_critic')
  ),
  revision_round integer NOT NULL DEFAULT 1 CHECK (revision_round >= 1),
  voice integer NOT NULL CHECK (voice BETWEEN 1 AND 5),
  structure integer NOT NULL CHECK (structure BETWEEN 1 AND 5),
  originality integer NOT NULL CHECK (originality BETWEEN 1 AND 5),
  craft integer NOT NULL CHECK (craft BETWEEN 1 AND 5),
  thematic_fit integer NOT NULL CHECK (thematic_fit BETWEEN 1 AND 5),
  vote text NOT NULL CHECK (
    vote IN ('strong_yes', 'yes', 'neutral', 'no', 'strong_no')
  ),
  confidential_note text NOT NULL DEFAULT '',
  author_feedback text NOT NULL DEFAULT '',
  submitted_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (submission_id, reader_user_id, revision_round)
);

CREATE INDEX editorial_submission_ballots_sub_round_idx
  ON editorial_submission_ballots(submission_id, revision_round, submitted_at ASC);

CREATE TABLE editorial_submission_audit_logs (
  id text PRIMARY KEY,
  submission_id text NOT NULL REFERENCES editorial_submissions(id) ON DELETE CASCADE,
  publication_id text NOT NULL,
  actor_user_id text NOT NULL,
  action text NOT NULL CHECK (
    action IN (
      'submitted',
      'readers_assigned',
      'ballot_recorded',
      'decision_recorded',
      'revision_submitted',
      'withdrawn'
    )
  ),
  summary text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE INDEX editorial_submission_audit_logs_sub_idx
  ON editorial_submission_audit_logs(submission_id, created_at ASC);

CREATE TABLE editorial_serialization_plans (
  id text PRIMARY KEY,
  publication_id text NOT NULL,
  owner_user_id text NOT NULL,
  series_slug text NOT NULL,
  series_title text NOT NULL,
  author_name text NOT NULL,
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly')),
  launch_date_iso text NOT NULL,
  chapters_json text NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (publication_id, series_slug)
);

CREATE INDEX editorial_serialization_plans_pub_idx
  ON editorial_serialization_plans(publication_id, updated_at DESC);
