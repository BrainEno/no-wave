-- Durable Newsletter Orchestration schema (PostgreSQL):
-- subscribers, cryptographic double opt-in & RFC 8058 unsubscribe tokens,
-- suppression list, campaigns, per-recipient deliveries, idempotency ledger,
-- persistent lease-based outbox, and deduplicated provider webhook events.

CREATE TABLE newsletter_subscribers (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  locale text NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  tier text NOT NULL CHECK (tier IN ('free', 'patron')),
  segments_json text NOT NULL DEFAULT '["all"]',
  status text NOT NULL CHECK (status IN ('pending_opt_in', 'active', 'unsubscribed', 'bounced', 'complained')),
  created_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  updated_at timestamptz NOT NULL
);

CREATE INDEX newsletter_subscribers_status_idx
  ON newsletter_subscribers(status, updated_at DESC);

CREATE TABLE newsletter_subscription_tokens (
  id text PRIMARY KEY,
  subscriber_id text NOT NULL REFERENCES newsletter_subscribers(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  purpose text NOT NULL CHECK (purpose IN ('opt_in', 'unsubscribe')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL
);

CREATE INDEX newsletter_subscription_tokens_subscriber_idx
  ON newsletter_subscription_tokens(subscriber_id, purpose, created_at DESC);

CREATE TABLE newsletter_suppressions (
  email text PRIMARY KEY,
  reason text NOT NULL CHECK (reason IN ('unsubscribed', 'hard_bounce', 'complaint')),
  source_event_id text,
  suppressed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE newsletter_campaigns (
  id text PRIMARY KEY,
  publication_id text NOT NULL,
  issue_number integer NOT NULL CHECK (issue_number > 0),
  segment text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  subject text NOT NULL,
  html_body text NOT NULL,
  text_body text NOT NULL,
  unsubscribe_base_url text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'dispatching', 'completed', 'halted')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX newsletter_campaigns_pub_issue_idx
  ON newsletter_campaigns(publication_id, issue_number, segment);

CREATE TABLE newsletter_deliveries (
  id text PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES newsletter_campaigns(id) ON DELETE CASCADE,
  subscriber_id text NOT NULL REFERENCES newsletter_subscribers(id) ON DELETE CASCADE,
  recipient_email text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('queued', 'retrying', 'accepted', 'delivered', 'bounced', 'complained', 'failed')),
  provider_kind text,
  provider_message_id text,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code text,
  last_error_message text,
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (campaign_id, subscriber_id)
);

CREATE INDEX newsletter_deliveries_provider_msg_idx
  ON newsletter_deliveries(provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX newsletter_deliveries_status_idx
  ON newsletter_deliveries(campaign_id, status);

CREATE TABLE newsletter_idempotency_records (
  scope text NOT NULL,
  idempotency_key text NOT NULL,
  result_json text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (scope, idempotency_key)
);

CREATE TABLE newsletter_outbox_events (
  id text PRIMARY KEY,
  delivery_id text NOT NULL UNIQUE REFERENCES newsletter_deliveries(id) ON DELETE CASCADE,
  campaign_id text NOT NULL REFERENCES newsletter_campaigns(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending', 'leased', 'completed', 'dead_letter')),
  lease_owner text,
  lease_token text,
  lease_expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL,
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX newsletter_outbox_claimable_idx
  ON newsletter_outbox_events(available_at, created_at, id)
  WHERE status IN ('pending', 'leased');

CREATE TABLE newsletter_provider_events (
  id text PRIMARY KEY,
  provider_kind text NOT NULL,
  provider_event_id text NOT NULL,
  provider_message_id text,
  event_type text NOT NULL CHECK (event_type IN ('delivered', 'hard_bounce', 'soft_bounce', 'complaint', 'unsubscribe')),
  recipient_email text NOT NULL,
  payload_json text NOT NULL,
  received_at timestamptz NOT NULL,
  processed_at timestamptz NOT NULL,
  UNIQUE (provider_kind, provider_event_id)
);

CREATE INDEX newsletter_provider_events_msg_idx
  ON newsletter_provider_events(provider_message_id)
  WHERE provider_message_id IS NOT NULL;
