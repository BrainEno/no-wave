# Newsletter delivery, double opt-in outbox, and webhooks

Status: active

This document describes the runtime settings that govern Newsletter Studio delivery,
the encrypted Double Opt-In confirmation outbox, RFC 8058 one-click unsubscribe headers,
and provider webhook signature verification.

## Public links and outbox encryption

- `NEWSLETTER_PUBLIC_BASE_URL` — Trusted public origin used to construct Double Opt-In
  confirmation links and RFC 8058 `List-Unsubscribe` URLs. When unset, the service falls
  back to `AUTH_IDENTITY_BASE_URL` and then `SITE_URL`, and never derives confirmation
  origins from untrusted request `Host` headers.
- `NEWSLETTER_OUTBOX_ENCRYPTION_KEY` — Dedicated secret used to derive the AES-256-GCM
  key that encrypts confirmation URLs persisted in `newsletter_opt_in_outbox`. When
  unset, the service derives a domain-separated key from `AUTH_JWT_SECRET`.

## Provider webhook verification

Inbound provider webhook routes (`POST /api/v1/newsletter/webhooks/:provider`) fail
closed with `503` when no signing secret is configured and reject invalid or expired
signatures with `401` using constant-time HMAC comparison.

- `NEWSLETTER_WEBHOOK_SECRET_RESEND` — Resend/Svix signing secret (`whsec_...`) for
  verifying `svix-id`, `svix-timestamp`, and `svix-signature` headers.
- `NEWSLETTER_WEBHOOK_SECRET_SENDGRID` — SendGrid webhook HMAC signing secret.
- `NEWSLETTER_WEBHOOK_SECRET_BREVO` — Brevo webhook HMAC signing secret.
- `NEWSLETTER_WEBHOOK_SECRET_SMTP` — Custom SMTP relay webhook HMAC signing secret.
- `NEWSLETTER_WEBHOOK_SECRET` — Shared fallback HMAC signing secret consulted when a
  provider-specific secret is not set.

## Mail transport and RFC 8058

Newsletter delivery reuses the account mail transport (`MAIL_ENABLED`, `MAIL_PROVIDER`,
`MAIL_FROM`, `MAIL_FROM_NAME`, `MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURITY`,
`MAIL_SMTP_USER`, `MAIL_SMTP_PASSWORD`, and HTTP provider keys). Every outgoing campaign
email carries HTML and plain-text bodies plus CRLF-sanitized `List-Unsubscribe` and
`List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers pointing to the cookie-less
`POST /api/v1/newsletter/unsubscribe` endpoint.
