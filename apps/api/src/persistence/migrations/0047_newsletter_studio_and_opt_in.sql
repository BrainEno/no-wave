-- Additive Newsletter Studio & Double Opt-In Outbox schema (PostgreSQL):
-- publication ownership/RBAC, durable drafts, editorial calendar events,
-- encrypted double opt-in confirmation outbox, and publication scoping on subscribers.

ALTER TABLE newsletter_subscribers
  ADD COLUMN IF NOT EXISTS publication_id text NOT NULL DEFAULT 'default';

CREATE INDEX IF NOT EXISTS newsletter_subscribers_pub_status_idx
  ON newsletter_subscribers(publication_id, status, updated_at DESC);

CREATE TABLE newsletter_publications (
  id text PRIMARY KEY,
  owner_user_id text NOT NULL,
  title text NOT NULL,
  subtitle text NOT NULL DEFAULT '',
  from_name text NOT NULL DEFAULT 'No Wave',
  default_locale text NOT NULL DEFAULT 'zh-CN' CHECK (default_locale IN ('zh-CN', 'en')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX newsletter_publications_owner_idx
  ON newsletter_publications(owner_user_id, updated_at DESC);

CREATE TABLE newsletter_drafts (
  id text PRIMARY KEY,
  publication_id text NOT NULL REFERENCES newsletter_publications(id) ON DELETE CASCADE,
  issue_number integer NOT NULL CHECK (issue_number > 0),
  subject text NOT NULL,
  preview_text text NOT NULL DEFAULT '',
  markdown_body text NOT NULL DEFAULT '',
  segment text NOT NULL DEFAULT 'all',
  status text NOT NULL CHECK (status IN ('draft', 'scheduled', 'dispatched')),
  scheduled_for timestamptz,
  campaign_id text REFERENCES newsletter_campaigns(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX newsletter_drafts_pub_updated_idx
  ON newsletter_drafts(publication_id, updated_at DESC);

CREATE TABLE newsletter_calendar_events (
  id text PRIMARY KEY,
  publication_id text NOT NULL REFERENCES newsletter_publications(id) ON DELETE CASCADE,
  title text NOT NULL,
  date_iso text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('essay', 'newsletter', 'salon', 'deadline')),
  status text NOT NULL CHECK (status IN ('planned', 'in_progress', 'ready', 'published')),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX newsletter_calendar_events_pub_date_idx
  ON newsletter_calendar_events(publication_id, date_iso ASC);

CREATE TABLE newsletter_opt_in_outbox (
  id text PRIMARY KEY,
  subscriber_id text NOT NULL REFERENCES newsletter_subscribers(id) ON DELETE CASCADE,
  publication_id text NOT NULL DEFAULT 'default',
  recipient_email text NOT NULL,
  locale text NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  idempotency_key text NOT NULL UNIQUE,
  subject text NOT NULL,
  confirmation_url_encrypted text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'leased', 'completed', 'dead_letter')),
  lease_owner text,
  lease_token text,
  lease_expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL,
  provider_kind text,
  provider_message_id text,
  last_error_code text,
  last_error_message text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX newsletter_opt_in_outbox_claimable_idx
  ON newsletter_opt_in_outbox(available_at, created_at, id)
  WHERE status IN ('pending', 'leased');
