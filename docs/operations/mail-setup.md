# Account mail: encrypted outbox, off until enabled

Status: active

Related: [ADR 0014](../architecture/decisions/0014-password-recovery-and-email-verification.md), [ADR 0015](../architecture/decisions/0015-transactional-mail-over-a-generic-smtp-relay.md), [ADR 0059](../architecture/decisions/0059-identity-mail-through-a-private-outbox.md), [ADR 0073](../architecture/decisions/0073-pluggable-transactional-mail-providers.md)

Password-recovery and email-verification requests do **not** connect to SMTP. With mail enabled, the API writes the token digest and an encrypted link intent to the durable outbox in the same transaction as the token, then returns the same `202` response for known and unknown addresses. The resident notification worker or scheduled `drain:notifications` process performs SMTP delivery later. Mail is still off by default, and this repository has not authorized or observed a production relay deployment.

This page describes the switch, privacy and key contract, required process configuration, rollout, and monitoring. Do not enable the feature until the API, Web, worker/drain, database and relay configuration agree.

## The switch and request behavior

| | Behaviour |
|---|---|
| Variable | `MAIL_ENABLED` |
| Off (default) | unset, empty, or any value other than `true`, `1`, `yes`, `on` |
| On | `true`, `1`, `yes`, `on` — trimmed and case-insensitive |
| Processes | API, Web and notification worker/one-shot drain must use the same value |
| Read | from each process's environment at runtime; changing a deployment secret requires restarting/redeploying that process, not rebuilding the Web app |
| When off | API endpoints return `409 MAIL_DISABLED` before spending a rate limit or issuing a token; Web hides the relevant forms/actions |
| When the transport is not configured | API endpoints return `409 MAIL_PROVIDER_NOT_READY` on the same terms; the Web tier shows "mail sending is not configured" instead of a form |

`MAIL_ENABLED` is a runtime decision, not a substitute for an SMTP relay. With it on, `POST /api/v1/auth/forgot-password` and `POST /api/v1/me/email-verification` return `202 {"data":{"ok":true}}`. An unknown address receives the same response but creates no token or outbox event. SMTP latency is entirely outside the request path. See [ADR 0059](../architecture/decisions/0059-identity-mail-through-a-private-outbox.md).

**Keep the value aligned across roles.** If API is off, it creates no new events. If a worker/drain sees an already queued identity-mail event while its own value is off, it records a `skipped` outcome and acknowledges that event; it will not resume sending it when mail is turned on later. A stopped worker leaves events pending; a running worker with mail disabled consumes them as skipped. After re-enabling, a user must request a fresh link.

The switch is deliberately not `NEXT_PUBLIC_*`. The Web uses it at request time; `/forgot-password`, `/reset-password` and `/verify-email` are dynamic routes rather than build-time snapshots. See `packages/web-ui/src/lib/mail-feature.ts` and `apps/web-rr/app/lib/runtime.ts`.

## Privacy and cryptographic key

The durable event contains exactly `purpose`, a SHA-256 digest of the token and an AES-256-GCM-encrypted link. Its event key is derived from purpose and token digest. Neither the outbox nor provider-migration journal stores a bearer token, recipient address or plaintext link. The delivery process decrypts the link only in memory after checking that the token is unconsumed, unexpired, still belongs to the account's current email address, and (for verification) the account has not already been verified. Expired, consumed, replaced or otherwise inactive links are skipped and acknowledged.

Configure the same identity-mail key on API and worker/drain:

- **Recommended:** `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY`, a dedicated secret of at least 32 bytes.
- **Compatibility fallback:** if it is unset, the application derives a domain-separated AES key from `AUTH_JWT_SECRET`. In that case API and delivery processes must share the same JWT secret. Prefer the dedicated key so JWT rotation does not strand queued events.

Do not put either key in logs, the database, migration journal or client configuration. **Do not rotate the selected key while identity-mail events are pending.** Stop new requests or drain the queue, verify there is no pending identity mail, then rotate all roles together. An event that cannot be authenticated fails delivery, is retried under the outbox policy, and can eventually be dead-lettered; key material or plaintext links must never be added to a diagnostic to recover it.

`AUTH_IDENTITY_BASE_URL` is the public origin used by the API to build links before encrypting them. Set the scheme and host without a trailing slash. `AUTH_IDENTITY_MAIL_LOG_LINK` is removed; no configuration can opt into logging a recovery or verification link. Logs intentionally omit the recipient, ciphertext, plaintext link, bearer token and raw SMTP exception text.

## Choose the transport first

Account mail has four transports: the generic SMTP submission relay (the default, and what this repository has always used) and three HTTP providers with free plans — **SendGrid**, **Resend** and **Brevo**. `MAIL_PROVIDER` picks one; unset means `smtp`, so an existing deployment keeps working without touching its configuration.

The comparison, the free allowances, the per-provider gotchas and how to switch are in [Account mail: provider choice](mail-providers.md). What follows is the rest of the contract, which is the same whichever transport is in use.

## Configure delivery roles

Use the same persistence provider/database and `MAIL_ENABLED=true` on API, Web and the notification worker or scheduled drain. Configure the transport on every process that can deliver (resident worker and any one-shot drain):

```dotenv
MAIL_ENABLED=true
AUTH_IDENTITY_BASE_URL=https://your-public-site.example
AUTH_IDENTITY_MAIL_ENCRYPTION_KEY=<dedicated-secret-of-at-least-32-bytes>

MAIL_SMTP_HOST=smtp-relay.example
MAIL_SMTP_PORT=587
MAIL_SMTP_SECURITY=starttls
MAIL_SMTP_USER=<relay-user>
MAIL_SMTP_PASSWORD=<relay-password>
MAIL_FROM=no-reply@your-domain.example
MAIL_FROM_NAME=No Wave
```

For an HTTP provider, replace the `MAIL_SMTP_*` block with `MAIL_PROVIDER` and that provider's key variable (`MAIL_SENDGRID_API_KEY`, `MAIL_RESEND_API_KEY` or `MAIL_BREVO_API_KEY`). `MAIL_FROM` is required for every transport: the sender's address is what the provider must be able to verify, and verifying it needs the domain's DNS records — that part is the same whoever delivers the letter.

`MAIL_SMTP_HOST` and `MAIL_FROM` are required for an SMTP relay; `MAIL_SMTP_TIMEOUT_MS` optionally bounds an SMTP exchange (capped at 60 seconds), while `MAIL_SMTP_DELIVERY_DEADLINE_MS` bounds the whole SMTP attempt including its one retry (default 2 seconds, capped at 10 seconds). The other relay settings are described in the [configuration inventory](configuration-inventory.md) and [.env.example](../../.env.example). `starttls` is the secure default; `implicit` is available for implicit TLS, and exact `none` is intended only for a local test relay. Never use a production relay without TLS. Verify the sender with the provider and publish the provider's SPF/DKIM/DMARC instructions before a real send.

A missing relay must not masquerade as successful delivery: when `MAIL_ENABLED=true` but either `MAIL_SMTP_HOST` or `MAIL_FROM` is missing, `resolveIdentityMailer` reports `MAIL_RELAY_NOT_CONFIGURED`. The outbox event is retried and eventually dead-lettered under its finite policy; it is never acknowledged as delivered, and the worker emits the normal failure observation/alert signal. `createLogMailer` is available only when explicitly injected for tests or local diagnostics, not as the production resolver fallback. Before enabling account mail, verify both SMTP settings are present on every delivery process.

The API does not need SMTP credentials to answer the HTTP request. The Web needs `MAIL_ENABLED` for its UI. The worker/drain needs the database, `MAIL_ENABLED`, the shared encryption key (or fallback JWT secret), and SMTP configuration. `AUTH_IDENTITY_BASE_URL` is used when the API creates a link; the worker delivers the encrypted link already in the event.

## Start and verify

1. Apply the supported SQLite and PostgreSQL migrations using the approved migration procedure. Do not start old writers/workers against an incompatible schema; see the release cautions in [notification-worker operations](notification-worker.md).
2. Provision the shared encryption key and SMTP credentials using the platform's secret store. Confirm no values enter `.env.example`, Git, container image layers or browser bundles.
3. Set the same database, `MAIL_ENABLED`, and encryption key on API and worker/drain. Ensure `MAIL_SMTP_HOST`, `MAIL_FROM` and other relay settings are present on each delivery process. Keep Web's switch aligned.
4. Start/restart the API, Web, and either the supervised resident worker or the external scheduler for `pnpm --filter @no-wave/api drain:notifications`. The worker and drain use the same dispatcher and are safe against concurrent claims, but SMTP delivery remains at-least-once: a crash after relay acceptance and before database acknowledgement can cause a duplicate message.
5. Verify with a controlled address. Confirm that the request returns `202` before the slow SMTP test relay acknowledges; inspect the event's purpose/digest/ciphertext only in restricted test tooling, and confirm no bearer token or plaintext link appears in the database/journal/logs. Then verify the real controlled inbox and the worker's success observation. Do not use a production account for test links.
6. Check worker health/readiness, its `/metrics` scrape, pending/dead-letter gauges and `identity_mail_delivered` / `identity_mail_failed` logs. A `sent` observation means the configured SMTP client returned; it is not proof that a provider placed the message in an inbox. Missing relay configuration must appear as a failure and remain retryable, never as `sent`.

The API `/ready` endpoint is not proof of end-to-end mail delivery. A stopped worker leaves requests responsive and events durable, but delivery pauses. Configure a supervisor or external scheduler and monitor its process health, freshness, pending backlog and dead letters.

## SMTP retry and delivery semantics

The SMTP client has its own bounded attempt deadline (`MAIL_SMTP_DELIVERY_DEADLINE_MS`, default 2000 ms, capped at 10000 ms) and retries once only for failures known to occur before the relay could accept the message (for example, a refused connection). Failures after SMTP has begun can have an ambiguous outcome and are not retried inside that SMTP call. The outbox then applies its durable exponential retry budget (`OUTBOX_RETRY_DELAY_SECONDS`, `OUTBOX_MAX_RETRY_DELAY_SECONDS`, `OUTBOX_MAX_ATTEMPTS`). When the budget is exhausted, the event is dead-lettered; there is no automatic replay or public retry endpoint. Repair the underlying cause and explicitly approve an operational redrive, or ask the user to request a new link.

## Monitoring and log privacy

Actual identity-mail delivery runs in the worker/drain process. Enable its private metrics endpoint with `OUTBOX_METRICS_PORT` and scrape each process separately; it exposes `api_identity_mail_deliveries_total{purpose,outcome}` and `api_identity_mail_delivery_duration_ms` alongside outbox pending/dead-letter/health metrics. The API exporter only observes request-side outcomes such as `MAIL_DISABLED`; use the worker's exporter for SMTP success/failure. Metrics are in-memory and reset on process restart.

Worker log events include `identity_mail_delivered`, `identity_mail_skipped` and `identity_mail_failed`. They include only bounded operational fields such as event ID, purpose, duration, error code and error name; they do not include addresses, tokens, links, payloads or exception text. Restrict `/metrics` to a private monitoring network; it has no authentication.

Use the repository's [finite read-only operational monitor](operational-monitor.md) with a `notification-worker` target. The `mail_delivery_failures` rule evaluates failed-counter increments over a full five-minute window; combine it with `notification_backlog`, `notification_dead_letters`, worker readiness and telemetry freshness rules. A quiet `sent` counter does not prove a failure on a quiet site, and a successful SMTP acknowledgement does not prove inbox delivery. See [API observability](api-observability.md) and [worker operations](notification-worker.md).

## What the deployment can actually do

`GET /api/v1/mail` answers `{ enabled, provider, ready, reason }`: the switch, the transport in use, whether a letter would be sent **right now**, and why not when it would not (`MAIL_DISABLED`, `MAIL_PROVIDER_UNSET`, `MAIL_PROVIDER_INCOMPLETE`).

It exists because `MAIL_ENABLED=true` is not the same as "a letter will arrive". With a provider named but not configured, the request is **refused** with `409 MAIL_PROVIDER_NOT_READY`: no token is issued, no durable intent is written, and the visitor is not sent to an empty mailbox. (This is a change from the earlier behaviour, where the API answered 202 and the letter went nowhere. The two refusals are distinct: `MAIL_DISABLED` means the site has not enabled mail, `MAIL_PROVIDER_NOT_READY` means it has enabled mail but has not finished configuring a delivery service.) The Web tier reads the capability and says the same thing before offering a form: the recovery pages and the account page show **"mail sending is not configured"** rather than a form whose promise cannot be kept.

The answer is public, because it is a fact about the deployment and not about a person — the recovery page needs it before a visitor has an account. It names the transport, and it carries no key, no host, no account and no address.

Check it after configuring a deployment:

```bash
curl -s https://your-api.example/api/v1/mail
# {"data":{"enabled":true,"provider":"sendgrid","ready":true,"reason":null}}
```

`ready` of `false` with `MAIL_PROVIDER_INCOMPLETE` means the key or the sender is missing. `MAIL_PROVIDER_UNSET` means `MAIL_PROVIDER` names a transport this service does not know.

## Turning mail off

Set `MAIL_ENABLED=false` (or unset it) in API, Web and worker/drain and restart those processes. This stops new requests and hides the Web entry points. **Any already queued identity-mail event processed by the worker while disabled will be skipped and acknowledged**, not held for later delivery; senders must request fresh links after mail is enabled again. If preserving pending events is required for a temporary pause, stop the worker/drain before it can claim them, then restart it with mail enabled when ready.

## Related configuration

- `.env.example` and the [configuration inventory](configuration-inventory.md)
- [ADR 0059 — encrypted identity-mail outbox](../architecture/decisions/0059-identity-mail-through-a-private-outbox.md)
- [ADR 0014 — recovery and verification semantics](../architecture/decisions/0014-password-recovery-and-email-verification.md)
- [ADR 0015 — SMTP transport](../architecture/decisions/0015-transactional-mail-over-a-generic-smtp-relay.md)
- [Notification worker and one-shot drain](notification-worker.md)
- [Operational monitor](operational-monitor.md)

## Deployment boundary

No production relay account, DNS/domain policy, external monitor or deployed worker has been created or tested by this repository change. Verify provider terms, sender approval and production deployment configuration independently. Do not mark real-world delivery as complete from unit tests or a loopback relay test alone.
