-- Durable Newsletter Orchestration schema (SQLite):
-- subscribers, cryptographic double opt-in & RFC 8058 unsubscribe tokens,
-- suppression list, campaigns, per-recipient deliveries, idempotency ledger,
-- persistent lease-based outbox, and deduplicated provider webhook events.

CREATE TABLE newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  tier TEXT NOT NULL CHECK (tier IN ('free', 'patron')),
  segments_json TEXT NOT NULL DEFAULT '["all"]',
  status TEXT NOT NULL CHECK (status IN ('pending_opt_in', 'active', 'unsubscribed', 'bounced', 'complained')),
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX newsletter_subscribers_status_idx
  ON newsletter_subscribers(status, updated_at DESC);

CREATE TABLE newsletter_subscription_tokens (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL REFERENCES newsletter_subscribers(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  purpose TEXT NOT NULL CHECK (purpose IN ('opt_in', 'unsubscribe')),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX newsletter_subscription_tokens_subscriber_idx
  ON newsletter_subscription_tokens(subscriber_id, purpose, created_at DESC);

CREATE TABLE newsletter_suppressions (
  email TEXT PRIMARY KEY,
  reason TEXT NOT NULL CHECK (reason IN ('unsubscribed', 'hard_bounce', 'complaint')),
  source_event_id TEXT,
  suppressed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE newsletter_campaigns (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL,
  issue_number INTEGER NOT NULL CHECK (issue_number > 0),
  segment TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  html_body TEXT NOT NULL,
  text_body TEXT NOT NULL,
  unsubscribe_base_url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'dispatching', 'completed', 'halted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX newsletter_campaigns_pub_issue_idx
  ON newsletter_campaigns(publication_id, issue_number, segment);

CREATE TABLE newsletter_deliveries (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES newsletter_campaigns(id) ON DELETE CASCADE,
  subscriber_id TEXT NOT NULL REFERENCES newsletter_subscribers(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'retrying', 'accepted', 'delivered', 'bounced', 'complained', 'failed')),
  provider_kind TEXT,
  provider_message_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code TEXT,
  last_error_message TEXT,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (campaign_id, subscriber_id)
);

CREATE INDEX newsletter_deliveries_provider_msg_idx
  ON newsletter_deliveries(provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX newsletter_deliveries_status_idx
  ON newsletter_deliveries(campaign_id, status);

CREATE TABLE newsletter_idempotency_records (
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, idempotency_key)
);

CREATE TABLE newsletter_outbox_events (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL UNIQUE REFERENCES newsletter_deliveries(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES newsletter_campaigns(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'leased', 'completed', 'dead_letter')),
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX newsletter_outbox_claimable_idx
  ON newsletter_outbox_events(available_at, created_at, id)
  WHERE status IN ('pending', 'leased');

CREATE TABLE newsletter_provider_events (
  id TEXT PRIMARY KEY,
  provider_kind TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  provider_message_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('delivered', 'hard_bounce', 'soft_bounce', 'complaint', 'unsubscribe')),
  recipient_email TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  received_at TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  UNIQUE (provider_kind, provider_event_id)
);

CREATE INDEX newsletter_provider_events_msg_idx
  ON newsletter_provider_events(provider_message_id)
  WHERE provider_message_id IS NOT NULL;
