-- Publication-scoped Newsletter Subscriber Identity & Token Binding (SQLite).
--
-- Replaces the legacy global `newsletter_subscribers.email UNIQUE` constraint
-- with a composite `UNIQUE (publication_id, email)` constraint while preserving
-- all existing subscriber IDs, subscription tokens, deliveries, outbox events,
-- opt-in outbox jobs, and foreign-key relationships.
--
-- Because the SQLite migration runner wraps every migration in a transaction
-- with `PRAGMA foreign_keys = ON` (where `PRAGMA foreign_keys = OFF` is a
-- no-op), cascading child rows are parked in temporary tables before swapping
-- `newsletter_subscribers` and restored in parent-before-child order, following
-- the established pattern in `sqlite/0016_media_refs_restrict.sql`.

CREATE TABLE newsletter_subscribers_new (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL DEFAULT 'default',
  email TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en')),
  tier TEXT NOT NULL CHECK (tier IN ('free', 'patron')),
  segments_json TEXT NOT NULL DEFAULT '["all"]',
  status TEXT NOT NULL CHECK (status IN ('pending_opt_in', 'active', 'unsubscribed', 'bounced', 'complained')),
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (publication_id, email)
);

INSERT INTO newsletter_subscribers_new (
  id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at
)
SELECT
  id, publication_id, email, locale, tier, segments_json, status, created_at, confirmed_at, updated_at
FROM newsletter_subscribers;

-- Park all cascading child tables before dropping the old parent table.
CREATE TEMP TABLE parked_newsletter_subscription_tokens AS
SELECT
  t.id,
  t.subscriber_id,
  s.publication_id AS publication_id,
  t.token_hash,
  t.purpose,
  t.expires_at,
  t.consumed_at,
  t.created_at
FROM newsletter_subscription_tokens t
JOIN newsletter_subscribers s ON s.id = t.subscriber_id;

CREATE TEMP TABLE parked_newsletter_deliveries AS
SELECT
  id, campaign_id, subscriber_id, recipient_email, idempotency_key, status,
  provider_kind, provider_message_id, attempt_count, last_error_code,
  last_error_message, next_attempt_at, created_at, updated_at
FROM newsletter_deliveries;

CREATE TEMP TABLE parked_newsletter_outbox_events AS
SELECT
  id, delivery_id, campaign_id, status, lease_owner, lease_token,
  lease_expires_at, attempts, max_attempts, available_at, last_error,
  created_at, updated_at
FROM newsletter_outbox_events;

CREATE TEMP TABLE parked_newsletter_opt_in_outbox AS
SELECT
  id, subscriber_id, publication_id, recipient_email, locale, idempotency_key,
  subject, confirmation_url_encrypted, status, lease_owner, lease_token,
  lease_expires_at, attempts, max_attempts, available_at, provider_kind,
  provider_message_id, last_error_code, last_error_message, created_at, updated_at
FROM newsletter_opt_in_outbox;

DROP TABLE newsletter_subscribers;
ALTER TABLE newsletter_subscribers_new RENAME TO newsletter_subscribers;

CREATE INDEX newsletter_subscribers_status_idx
  ON newsletter_subscribers(status, updated_at DESC);

CREATE INDEX newsletter_subscribers_pub_status_idx
  ON newsletter_subscribers(publication_id, status, updated_at DESC);

CREATE UNIQUE INDEX newsletter_subscribers_pub_email_uidx
  ON newsletter_subscribers(publication_id, email);

ALTER TABLE newsletter_subscription_tokens
  ADD COLUMN publication_id TEXT NOT NULL DEFAULT 'default';

CREATE INDEX newsletter_subscription_tokens_pub_sub_idx
  ON newsletter_subscription_tokens(publication_id, subscriber_id, purpose, created_at DESC);

-- Restore child rows in parent-before-child order so every FK holds.
INSERT INTO newsletter_subscription_tokens (
  id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at
)
SELECT
  id, subscriber_id, publication_id, token_hash, purpose, expires_at, consumed_at, created_at
FROM parked_newsletter_subscription_tokens;

INSERT INTO newsletter_deliveries (
  id, campaign_id, subscriber_id, recipient_email, idempotency_key, status,
  provider_kind, provider_message_id, attempt_count, last_error_code,
  last_error_message, next_attempt_at, created_at, updated_at
)
SELECT
  id, campaign_id, subscriber_id, recipient_email, idempotency_key, status,
  provider_kind, provider_message_id, attempt_count, last_error_code,
  last_error_message, next_attempt_at, created_at, updated_at
FROM parked_newsletter_deliveries;

INSERT INTO newsletter_outbox_events (
  id, delivery_id, campaign_id, status, lease_owner, lease_token,
  lease_expires_at, attempts, max_attempts, available_at, last_error,
  created_at, updated_at
)
SELECT
  id, delivery_id, campaign_id, status, lease_owner, lease_token,
  lease_expires_at, attempts, max_attempts, available_at, last_error,
  created_at, updated_at
FROM parked_newsletter_outbox_events;

INSERT INTO newsletter_opt_in_outbox (
  id, subscriber_id, publication_id, recipient_email, locale, idempotency_key,
  subject, confirmation_url_encrypted, status, lease_owner, lease_token,
  lease_expires_at, attempts, max_attempts, available_at, provider_kind,
  provider_message_id, last_error_code, last_error_message, created_at, updated_at
)
SELECT
  id, subscriber_id, publication_id, recipient_email, locale, idempotency_key,
  subject, confirmation_url_encrypted, status, lease_owner, lease_token,
  lease_expires_at, attempts, max_attempts, available_at, provider_kind,
  provider_message_id, last_error_code, last_error_message, created_at, updated_at
FROM parked_newsletter_opt_in_outbox;

DROP TABLE parked_newsletter_subscription_tokens;
DROP TABLE parked_newsletter_deliveries;
DROP TABLE parked_newsletter_outbox_events;
DROP TABLE parked_newsletter_opt_in_outbox;
