-- Additive Newsletter Studio & Double Opt-In Outbox schema (SQLite):
-- publication ownership/RBAC, durable drafts, editorial calendar events,
-- encrypted double opt-in confirmation outbox, and publication scoping on subscribers.

ALTER TABLE newsletter_subscribers
  ADD COLUMN publication_id TEXT NOT NULL DEFAULT 'default';

CREATE INDEX newsletter_subscribers_pub_status_idx
  ON newsletter_subscribers(publication_id, status, updated_at DESC);

CREATE TABLE newsletter_publications (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT 'No Wave',
  default_locale TEXT NOT NULL DEFAULT 'zh-CN' CHECK (default_locale IN ('zh-CN', 'en')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX newsletter_publications_owner_idx
  ON newsletter_publications(owner_user_id, updated_at DESC);

CREATE TABLE newsletter_drafts (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL REFERENCES newsletter_publications(id) ON DELETE CASCADE,
  issue_number INTEGER NOT NULL CHECK (issue_number > 0),
  subject TEXT NOT NULL,
  preview_text TEXT NOT NULL DEFAULT '',
  markdown_body TEXT NOT NULL DEFAULT '',
  segment TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL CHECK (status IN ('draft', 'scheduled', 'dispatched')),
  scheduled_for TEXT,
  campaign_id TEXT REFERENCES newsletter_campaigns(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX newsletter_drafts_pub_updated_idx
  ON newsletter_drafts(publication_id, updated_at DESC);

CREATE TABLE newsletter_calendar_events (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL REFERENCES newsletter_publications(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  date_iso TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('essay', 'newsletter', 'salon', 'deadline')),
  status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'ready', 'published')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX newsletter_calendar_events_pub_date_idx
  ON newsletter_calendar_events(publication_id, date_iso ASC);

CREATE TABLE newsletter_opt_in_outbox (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL REFERENCES newsletter_subscribers(id) ON DELETE CASCADE,
  publication_id TEXT NOT NULL DEFAULT 'default',
  recipient_email TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  idempotency_key TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  confirmation_url_encrypted TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'leased', 'completed', 'dead_letter')),
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at TEXT NOT NULL,
  provider_kind TEXT,
  provider_message_id TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX newsletter_opt_in_outbox_claimable_idx
  ON newsletter_opt_in_outbox(available_at, created_at, id)
  WHERE status IN ('pending', 'leased');
