-- Editorial Submissions Intake, Double-Blind Peer Review & Serialization Desk (SQLite).
-- Supports multi-publication scoping, idempotent manuscript intake, blind PII redaction,
-- COI-safe reader assignments, round-scoped weighted review ballots, immutable audit logs,
-- and persistent serialized work release schedules.

CREATE TABLE editorial_submissions (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL,
  blind_token TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_email TEXT NOT NULL DEFAULT '',
  author_handle TEXT NOT NULL DEFAULT '',
  author_affiliation TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body_text TEXT NOT NULL,
  redacted_body_text TEXT NOT NULL,
  redaction_count INTEGER NOT NULL DEFAULT 0 CHECK (redaction_count >= 0),
  genre TEXT NOT NULL,
  word_count INTEGER NOT NULL CHECK (word_count > 0),
  language TEXT NOT NULL CHECK (language IN ('zh-CN', 'zh-TW', 'en')),
  simultaneous_submission INTEGER NOT NULL DEFAULT 0 CHECK (simultaneous_submission IN (0, 1)),
  status TEXT NOT NULL CHECK (
    status IN (
      'received',
      'under_review',
      'revision_requested',
      'accepted',
      'declined',
      'withdrawn'
    )
  ),
  revision_round INTEGER NOT NULL DEFAULT 1 CHECK (revision_round >= 1),
  required_readers INTEGER NOT NULL DEFAULT 2 CHECK (required_readers BETWEEN 1 AND 7),
  decision_note TEXT,
  submitted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT,
  UNIQUE (publication_id, idempotency_key)
);

CREATE INDEX editorial_submissions_pub_status_idx
  ON editorial_submissions(publication_id, status, updated_at DESC);

CREATE INDEX editorial_submissions_author_idx
  ON editorial_submissions(author_user_id, updated_at DESC);

CREATE TABLE editorial_submission_assignments (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES editorial_submissions(id) ON DELETE CASCADE,
  publication_id TEXT NOT NULL,
  reader_user_id TEXT NOT NULL,
  reader_role TEXT NOT NULL CHECK (
    reader_role IN ('first_reader', 'genre_editor', 'managing_editor', 'guest_critic')
  ),
  reader_affiliation TEXT NOT NULL DEFAULT '',
  assigned_by TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  UNIQUE (submission_id, reader_user_id)
);

CREATE INDEX editorial_submission_assignments_reader_idx
  ON editorial_submission_assignments(reader_user_id, assigned_at DESC);

CREATE INDEX editorial_submission_assignments_pub_idx
  ON editorial_submission_assignments(publication_id, submission_id);

CREATE TABLE editorial_submission_ballots (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES editorial_submissions(id) ON DELETE CASCADE,
  publication_id TEXT NOT NULL,
  reader_user_id TEXT NOT NULL,
  reader_role TEXT NOT NULL CHECK (
    reader_role IN ('first_reader', 'genre_editor', 'managing_editor', 'guest_critic')
  ),
  revision_round INTEGER NOT NULL DEFAULT 1 CHECK (revision_round >= 1),
  voice INTEGER NOT NULL CHECK (voice BETWEEN 1 AND 5),
  structure INTEGER NOT NULL CHECK (structure BETWEEN 1 AND 5),
  originality INTEGER NOT NULL CHECK (originality BETWEEN 1 AND 5),
  craft INTEGER NOT NULL CHECK (craft BETWEEN 1 AND 5),
  thematic_fit INTEGER NOT NULL CHECK (thematic_fit BETWEEN 1 AND 5),
  vote TEXT NOT NULL CHECK (
    vote IN ('strong_yes', 'yes', 'neutral', 'no', 'strong_no')
  ),
  confidential_note TEXT NOT NULL DEFAULT '',
  author_feedback TEXT NOT NULL DEFAULT '',
  submitted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (submission_id, reader_user_id, revision_round)
);

CREATE INDEX editorial_submission_ballots_sub_round_idx
  ON editorial_submission_ballots(submission_id, revision_round, submitted_at ASC);

CREATE TABLE editorial_submission_audit_logs (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES editorial_submissions(id) ON DELETE CASCADE,
  publication_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (
    action IN (
      'submitted',
      'readers_assigned',
      'ballot_recorded',
      'decision_recorded',
      'revision_submitted',
      'withdrawn'
    )
  ),
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX editorial_submission_audit_logs_sub_idx
  ON editorial_submission_audit_logs(submission_id, created_at ASC);

CREATE TABLE editorial_serialization_plans (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  series_slug TEXT NOT NULL,
  series_title TEXT NOT NULL,
  author_name TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly')),
  launch_date_iso TEXT NOT NULL,
  chapters_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (publication_id, series_slug)
);

CREATE INDEX editorial_serialization_plans_pub_idx
  ON editorial_serialization_plans(publication_id, updated_at DESC);
