-- Publication-scoped Newsletter Subscriber Identity & Token Binding (PostgreSQL).
--
-- Replaces the legacy global `newsletter_subscribers.email UNIQUE` constraint
-- with a composite `(publication_id, email)` uniqueness constraint so the same
-- email address can independently subscribe to, confirm, receive issues from,
-- and unsubscribe from multiple publications without cross-tenant interference.
--
-- Also binds `newsletter_subscription_tokens` explicitly to `publication_id`
-- (backfilled from the owning subscriber row) while preserving all existing
-- subscriber IDs, tokens, deliveries, outbox events, and foreign-key relations.

ALTER TABLE newsletter_subscribers
  DROP CONSTRAINT IF EXISTS newsletter_subscribers_email_key;

CREATE UNIQUE INDEX IF NOT EXISTS newsletter_subscribers_pub_email_uidx
  ON newsletter_subscribers(publication_id, email);

ALTER TABLE newsletter_subscription_tokens
  ADD COLUMN IF NOT EXISTS publication_id text;

UPDATE newsletter_subscription_tokens t
SET publication_id = s.publication_id
FROM newsletter_subscribers s
WHERE t.subscriber_id = s.id
  AND t.publication_id IS NULL;

UPDATE newsletter_subscription_tokens
SET publication_id = 'default'
WHERE publication_id IS NULL;

ALTER TABLE newsletter_subscription_tokens
  ALTER COLUMN publication_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS newsletter_subscription_tokens_pub_sub_idx
  ON newsletter_subscription_tokens(publication_id, subscriber_id, purpose, created_at DESC);
