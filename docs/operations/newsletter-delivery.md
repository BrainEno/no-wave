# Newsletter delivery, double opt-in outbox, and webhooks

Status: active

This document describes the runtime settings, cryptographic verification boundaries,
and delivery semantics that govern Newsletter Studio, the encrypted Double Opt-In
confirmation outbox, RFC 8058 one-click unsubscribe headers, public subscribe abuse
protection, and provider webhook verification.

## Public links and outbox encryption

- `NEWSLETTER_PUBLIC_BASE_URL` — Trusted public origin used to construct Double Opt-In
  confirmation links (`/newsletter/confirm`) and RFC 8058 `List-Unsubscribe` URLs. When
  unset, the service falls back to `AUTH_IDENTITY_BASE_URL` and then `SITE_URL`, and
  never derives confirmation origins from untrusted request `Host` headers.
- `NEWSLETTER_OUTBOX_ENCRYPTION_KEY` — Dedicated secret used to derive the HKDF-SHA256
  AES-256-GCM key that encrypts confirmation URLs persisted in `newsletter_opt_in_outbox`.
  When unset, the service falls back to `AUTH_JWT_SECRET`. In `NODE_ENV=production`, if
  neither secret is configured, startup fails closed with
  `NEWSLETTER_OUTBOX_ENCRYPTION_KEY_REQUIRED`.
- `NEWSLETTER_OUTBOX_ENCRYPTION_KEY_PREVIOUS` — Optional comma-separated previous
  secrets accepted during key rotation so in-flight encrypted opt-in outbox rows can
  still be decrypted while newly enqueued rows use the current key.

## Public subscribe abuse protection

`POST /api/v1/newsletter/subscribe` enforces:

- Payload size cap (`8192` bytes -> `413`) and field length validation (`400`).
- Durable multi-dimensional rate limiting via `auth_rate_limits` (`429` + `Retry-After`)
  across client IP (`NEWSLETTER_SUBSCRIBE_RATE_LIMIT_IP_MAX`, default `20` per 15 min),
  normalized email (`NEWSLETTER_SUBSCRIBE_RATE_LIMIT_EMAIL_MAX`, default `5` per 15 min),
  and publication (`NEWSLETTER_SUBSCRIBE_RATE_LIMIT_PUB_MAX`, default `60` per 15 min).
- Opt-in cooldown deduplication so repeated submissions within the cooldown window do
  not enqueue duplicate confirmation emails.
- Uniform non-enumerating `202` responses that never disclose whether an email is
  already active, pending, or suppressed.

## Provider webhook verification and protocol boundaries

Inbound provider webhook routes (`POST /api/v1/newsletter/webhooks/:provider`) operate
on exact raw request `Buffer` bytes, fail closed with `503` when no verification key or
secret is configured, and reject invalid or expired signatures with `401`.

- **Resend (`NEWSLETTER_WEBHOOK_SECRET_RESEND`)**: Official Svix protocol verifying
  `svix-id`, `svix-timestamp`, and `svix-signature` (`v1,<base64>`) with `whsec_...`
  HMAC-SHA256 and 5-minute replay window.
- **SendGrid (`NEWSLETTER_WEBHOOK_PUBLIC_KEY_SENDGRID`, alias `NEWSLETTER_WEBHOOK_SECRET_SENDGRID`)**:
  Official Twilio SendGrid Signed Event Webhook ECDSA P-256 SHA-256 verification over
  `timestamp_utf8 || raw_body_bytes` using `X-Twilio-Email-Event-Webhook-Signature` and
  `X-Twilio-Email-Event-Webhook-Timestamp`. Supports PEM and raw base64 SPKI public
  keys; non-ECDSA secrets fail closed with `503`. Processes official JSON array batches
  with per-event `sg_event_id` idempotency and explicit partial-invalid reporting.
- **Brevo (`NEWSLETTER_WEBHOOK_SECRET_BREVO`)** and **SMTP (`NEWSLETTER_WEBHOOK_SECRET_SMTP`)**
  (with shared fallback `NEWSLETTER_WEBHOOK_SECRET`): Gateway/reverse-proxy HMAC-SHA256
  contract (`x-nowave-signature` + `x-nowave-timestamp`). Native Brevo transactional
  webhooks do not sign payloads with this HMAC scheme; production deployments using
  Brevo or custom SMTP relays must place an authenticating webhook gateway/allowlist in
  front of these endpoints.

## Mail transport, idempotency, and ambiguous timeouts

Newsletter delivery reuses the account mail transport (`MAIL_ENABLED`, `MAIL_PROVIDER`,
`MAIL_FROM`, `MAIL_FROM_NAME`, `MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURITY`,
`MAIL_SMTP_USER`, `MAIL_SMTP_PASSWORD`, and HTTP provider keys).

- **Provider idempotency support**:
  - `resend`: `native_provider_dedupe` (honors `Idempotency-Key` header natively).
  - `sendgrid`, `brevo`, `smtp`: `tracing_header_only` (carries `X-NoWave-Idempotency-Key`
    for audit tracing, but the provider does not guarantee server-side deduplication).
- **Ambiguous timeouts**: When an upstream provider call times out (`PROVIDER_TIMEOUT`),
  the outbox records `PROVIDER_TIMEOUT_UNCERTAIN` and increments `uncertainCount` so
  operators can distinguish confirmed rejections from in-flight ambiguity where a
  non-idempotent provider may have already accepted the message.
- Every outgoing campaign email carries HTML and plain-text bodies plus CRLF-sanitized
  `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers
  pointing to the cookie-less `POST /api/v1/newsletter/unsubscribe` endpoint.

## Multi-publication subscriber identity, unsubscribe scope, and legacy `default` migration

- **Composite `(publication_id, email)` identity**: Each publication maintains an
  independent subscriber record, Double Opt-In status, token history, tier, segments,
  deliveries, and unsubscribe state for the same email address (enforced via composite
  unique index on `(publication_id, email)` in PostgreSQL migration `0048` and SQLite
  migration `0034`).
- **Publication-scoped RFC 8058 unsubscribe vs. global platform suppression**:
  - User-initiated RFC 8058 one-click unsubscribe (`POST /api/v1/newsletter/unsubscribe`)
    and delivery-matched provider `unsubscribe` webhooks update ONLY the target
    publication's subscriber row to `unsubscribed` and never write to the global
    `newsletter_suppressions` table or affect other publications subscribed by the same
    email.
  - Platform-level deliverability events (`hard_bounce`, `complaint`) and explicit
    platform suppression write to global `newsletter_suppressions`, block delivery across
    all publications, and cannot be silently overwritten by public subscribe requests.
- **Historical `publication_id = 'default'` subscribers**:
  - Public subscribe endpoints never claim or reassign `publication_id = 'default'`
    records, and creator Studio views never expose `default` subscribers.
  - Operators who need to migrate legacy `default` records into an explicit publication
    should run the auditable CLI tool (defaults to `--dry-run`; pass `--apply` after
    reviewing the JSON decision report):

```bash
node scripts/migrate-default-newsletter-subscribers.ts --target-publication <publication-id> --sqlite <path> --dry-run
node scripts/migrate-default-newsletter-subscribers.ts --target-publication <publication-id> --sqlite <path> --apply
```

  Conflicting emails (already present in the target publication) and ambiguous emails
  (associated with other non-default publications) are preserved in `default` and
  flagged in the report for manual operator review.

