# Configuration inventory

Status: active

Every setting the running system reads, in one table. The list is not maintained by
hand twice: `scripts/config-inventory.test.ts` scans the API, the Web server, the shared
browser proxy, the repository's own scripts and the PostgreSQL fixtures for environment
reads, and fails when this page and the code disagree, when `.env.example` and the code
disagree, or when a setting here is mentioned nowhere else in `docs/`.

Read a row as: **what the name is**, **which scope reads it**, **what happens when it is
absent**, **whether the process can run without it**, **where the read happens**, and
**what the setting is for**.

- Scope `runtime` — read by a deployed application (the API, the Web server or the shared
  browser proxy).
- Scope `tooling` — read by this repository's own scripts (`pnpm dev`, `pnpm setup:local`,
  `pnpm stack:check`). These run beside the applications, never inside a deployment.
- Scope `test` — read by the PostgreSQL integration fixtures only.

A setting the runtime reads but that is **not** in this table, or in this table but that
the runtime does not read, is a failing check. The same is true of a runtime setting that
is missing from `.env.example`: the template is what an operator copies, so a setting the
process reads has to be in it, commented or not.

## Persistence

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `DATABASE_PROVIDER` | runtime | `sqlite` (or `postgres` when `DATABASE_URL` is set) | no | `apps/api/src/infrastructure/database-config.ts` | Which persistence provider to open. A pre-existing `DATABASE_URL` without a provider still selects PostgreSQL, so an existing deployment cannot silently start on an empty SQLite file. |
| `DATABASE_PATH` | runtime | `data/no-wave.sqlite`, resolved against `apps/api` | no | `apps/api/src/infrastructure/database-config.ts`, `apps/api/src/persistence/db-transfer.ts` | Where the SQLite file lives. `:memory:` is accepted for a throwaway database. |
| `DATABASE_URL` | runtime | — | conditional | `apps/api/src/infrastructure/creator-trust-runtime.ts`, `apps/api/src/infrastructure/database-config.ts`, `apps/api/src/infrastructure/governance-runtime.ts`, `apps/api/src/infrastructure/newsletter-studio-runtime.ts`, `apps/api/src/infrastructure/persistence-runtime.ts`, `apps/api/src/infrastructure/submissions-desk-runtime.ts`, `apps/api/src/neon/health.ts`, `apps/api/src/persistence/db-transfer.ts`, `apps/api/src/persistence/postgres.ts` | The PostgreSQL connection string. Required by the `postgres` provider and by every migration; ignored by SQLite. |
| `DATABASE_URL_UNPOOLED` | runtime | falls back to `DATABASE_URL` | no | `apps/api/src/infrastructure/database-config.ts` | A direct (unpooled) connection string for migrations and multi-statement work. Query traffic keeps using `DATABASE_URL`. |
| `DATABASE_AUTO_MIGRATE` | runtime | off (`true` switches it on) | no | `apps/api/src/infrastructure/persistence-runtime.ts` | Apply pending migrations during startup instead of running `pnpm db:migrate` separately. A local convenience; leave it off anywhere that matters. |

## API process and HTTP budgets

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `HOST` | runtime | `0.0.0.0` | no | `apps/api/src/server.ts`, `apps/web-rr/server.ts` | The listen address of the API and of the Web server. Use `127.0.0.1` to keep a process on the local machine. |
| `PORT` | runtime | `4000` (API), `3100` (Web server) | no | `apps/api/src/server.ts`, `apps/web-rr/server.ts`, `apps/web-rr/vite.config.ts` | The listen port. Both processes read the same name, so a deployment that runs them side by side gives the Web process its own port explicitly. |
| `API_HEADERS_TIMEOUT_MS` | runtime | `15000` | no | `apps/api/src/infrastructure/service-settings.ts` | How long the API waits for request headers. |
| `API_REQUEST_TIMEOUT_MS` | runtime | `60000` | no | `apps/api/src/infrastructure/service-settings.ts` | The API's whole-request deadline. It must not be smaller than `API_HEADERS_TIMEOUT_MS`. |
| `API_KEEP_ALIVE_TIMEOUT_MS` | runtime | `5000` | no | `apps/api/src/infrastructure/service-settings.ts` | How long an idle keep-alive connection is held open. |
| `SHUTDOWN_GRACE_MS` | runtime | `8000` | no | `apps/api/src/infrastructure/service-settings.ts` | The absolute shutdown budget, including the resource close. |
| `SHUTDOWN_CLEANUP_MS` | runtime | `min(2000, SHUTDOWN_GRACE_MS / 4)` | no | `apps/api/src/infrastructure/service-settings.ts` | The slice of the shutdown budget reserved for closing resources. It must be smaller than `SHUTDOWN_GRACE_MS`. |
| `SERVICE_STARTUP_TIMEOUT_MS` | runtime | `30000` | no | `apps/api/src/infrastructure/startup-deadline.ts` | The bootstrap deadline. A wedged database acquisition fails the start instead of hanging forever. |
| `API_METRICS_ENABLED` | runtime | off (`true` switches it on) | no | `apps/api/src/server.ts` | Whether the API exposes its metrics endpoint. |
| `API_READINESS_TIMEOUT_MS` | runtime | `500` | no | `apps/api/src/infrastructure/service-settings.ts` | How long one readiness dependency read may take. |
| `API_READINESS_CACHE_MS` | runtime | `1000` | no | `apps/api/src/infrastructure/service-settings.ts` | How long a readiness sample is reused before a new one is taken. |
| `API_OUTBOX_MAX_PENDING_AGE_MS` | runtime | `120000` | no | `apps/api/src/infrastructure/service-settings.ts` | The age at which a pending notification makes the instance unready. |
| `SERVICE_ROLE` | runtime | `api` | no | `apps/api/src/infrastructure/service-settings.ts`, `apps/api/src/service.ts` | Which role this process runs: `api` or `notification-worker`. Anything else is refused at start-up. |

## Collection admission

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `API_COLLECTION_CONCURRENCY` | runtime | `4` | no | `apps/api/src/infrastructure/http-collection-admission.ts` | How many collection reads may run at once. |
| `API_COLLECTION_QUEUE` | runtime | `16` | no | `apps/api/src/infrastructure/http-collection-admission.ts` | How many collection reads may wait for a slot. `0` refuses them immediately. |
| `API_COLLECTION_QUEUE_TIMEOUT_MS` | runtime | `250` | no | `apps/api/src/infrastructure/http-collection-admission.ts` | How long a waiting collection read may wait. |
| `API_COLLECTION_READ_TIMEOUT_MS` | runtime | `120000` | no | `apps/api/src/transport/rest/collection-read-budget.ts` | The deadline for one collection read. |
| `API_COLLECTION_WRITE_TIMEOUT_MS` | runtime | `120000` | no | `apps/api/src/transport/rest/json-collection-budget.ts` | The deadline for one collection write. |

## Identity and sessions

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `AUTH_JWT_SECRET` | runtime | — | yes | `apps/api/src/application/newsletter-studio-service.ts`, `apps/api/src/application/rate-limit.ts`, `apps/api/src/application/services.ts`, `apps/api/src/security/authentication.ts`, `apps/api/src/security/identity-mail-link.ts`, `apps/web-rr/refresh/metrics-handler.ts`, `apps/web-rr/upstream/metrics-handler.ts` | The signing secret of the self-hosted JWT implementation and the compatibility source for the domain-separated identity-mail encryption key when no dedicated key is configured. At least 32 bytes; a shorter value makes the API answer `503 SERVICE_UNAVAILABLE` instead of signing in. |
| `AUTH_JWT_ISSUER` | runtime | — | yes | `apps/api/src/security/authentication.ts` | The issuer claim of every access token. |
| `AUTH_JWT_AUDIENCE` | runtime | — | yes | `apps/api/src/security/authentication.ts` | The audience claim of every access token. |
| `AUTH_JWT_MAX_TTL_SECONDS` | runtime | `900` | no | `apps/api/src/security/authentication.ts` | The longest access token this instance issues, between 60 and 86400 seconds. |
| `AUTH_REGISTER_IP_LIMIT` | runtime | `20` | no | `apps/api/src/application/identity-rate-limit.ts` | How many accounts one address may create in an hour. A value that does not parse falls back to the default rather than switching the throttle off. |
| `NO_WAVE_BUILD_VERSION` | runtime | `apps/api/package.json` `version` | no | `apps/api/src/infrastructure/service-version.ts` | Optional build/release version token reported by `GET /api/health` when overriding the API package version. Malformed values fall back to the package version. |
| `AUTH_IDENTITY_BASE_URL` | runtime | empty | no | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/application/newsletter-studio-service.ts` | The public origin of the identity pages, used to build recovery and verification links before they are encrypted into the outbox. |
| `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY` | runtime | derived from `AUTH_JWT_SECRET` | no | `apps/api/src/security/identity-mail-link.ts` | Optional dedicated 32+ byte secret for encrypting bearer links in the outbox and provider-migration journal; API and worker/drain must share it, and pending events must be drained before rotation. |

## Client address

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `TRUSTED_PROXY_HOPS` | runtime | `0` | no | `apps/api/src/transport/rest/client-address.ts` | How many proxy hops the API trusts when it derives a client address from `X-Forwarded-For`. Must be `0` when the signed BFF bridge is on. |
| `BFF_CLIENT_ADDRESS_SECRET` | runtime | unset | no | `apps/api/src/transport/rest/bff-client-address.ts`, `apps/web-rr/refresh/metrics-handler.ts`, `apps/web-rr/upstream/metrics-handler.ts`, `packages/web-http/src/client-address.node.ts` | The shared secret of the signed client-address bridge between the Web server and the API. 32 to 512 non-whitespace ASCII characters. Unset leaves every visitor sharing the Web's own socket address; `pnpm setup:local` generates one for local development, and every other deployment must set it explicitly on both processes. |
| `WEB_TRUSTED_PROXY_HOPS` | runtime | `0` | no | `packages/web-http/src/client-address.node.ts` | How many proxy hops the Web server trusts for the browser-facing scheme and address. |
| `WEB_TRUSTED_PROXY_PEERS` | runtime | unset | conditional | `packages/web-http/src/client-address.node.ts` | The ingress addresses the Web server accepts forwarded headers from. Required whenever `WEB_TRUSTED_PROXY_HOPS` is above zero. |

## Account mail

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `MAIL_ENABLED` | runtime | off | no | `apps/api/src/application/mail-switch.ts`, `apps/web-rr/app/lib/runtime.ts`, `packages/web-ui/src/lib/mail-feature.ts` | The switch for every feature that would put mail in somebody's inbox. Only `true`, `1`, `yes` and `on` switch it on; anything else means off. |
| `MAIL_SMTP_HOST` | runtime | unset | conditional | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/application/newsletter-studio-service.ts`, `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | The submission relay. Together with `MAIL_FROM` it is what makes a relay configuration exist at all. |
| `MAIL_SMTP_PORT` | runtime | `465` for `implicit`, otherwise `587` | no | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/application/newsletter-studio-service.ts` | The relay port. |
| `MAIL_SMTP_SECURITY` | runtime | `starttls` | no | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/application/newsletter-studio-service.ts` | `starttls`, `implicit` or `none`. An unknown value falls back to `starttls`, because a typo must not quietly turn TLS off. |
| `MAIL_SMTP_USER` | runtime | unset | no | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/application/newsletter-studio-service.ts` | The relay account name. |
| `MAIL_SMTP_PASSWORD` | runtime | unset | no | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/application/newsletter-studio-service.ts` | The relay account password. |
| `MAIL_SMTP_TIMEOUT_MS` | runtime | the transport's own default | no | `apps/api/src/application/identity-mailer.ts` | How long one SMTP exchange may take. Capped at 60000 ms. |
| `MAIL_SMTP_DELIVERY_DEADLINE_MS` | runtime | the transport's own default | no | `apps/api/src/application/identity-mailer.ts` | The whole-delivery deadline for one message. Capped at 10000 ms. |
| `MAIL_FROM` | runtime | unset | conditional | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | The sender address. Without it no relay configuration exists. |
| `MAIL_FROM_NAME` | runtime | unset | no | `apps/api/src/application/identity-mailer.ts`, `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | The sender display name. |
| `MAIL_PROVIDER` | runtime | `smtp` | no | `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | Which transport carries the letter: `smtp`, `sendgrid`, `resend` or `brevo`. Unset means `smtp`, so an existing deployment keeps working unchanged. Trimmed and case-insensitive; a name this service does not know is refused rather than guessed. |
| `MAIL_SENDGRID_API_KEY` | runtime | unset | conditional | `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | The SendGrid key, read only when `MAIL_PROVIDER=sendgrid`. Must be `SG.`-shaped. Never logged, never in a URL, never in the database. |
| `MAIL_RESEND_API_KEY` | runtime | unset | conditional | `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | The Resend key, read only when `MAIL_PROVIDER=resend`. Must be `re_`-shaped. |
| `MAIL_BREVO_API_KEY` | runtime | unset | conditional | `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | The Brevo key, read only when `MAIL_PROVIDER=brevo`. Brevo's keys have no documented prefix, so only presence is checked. |
| `MAIL_BREVO_KEY_STYLE` | runtime | `api-key` | no | `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | How Brevo's key is presented: `api-key` or `bearer`. An unknown value falls back to `api-key`. |
| `MAIL_PROVIDER_TIMEOUT_MS` | runtime | the transport's own default | no | `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | How long one provider request may take. A value that is not a whole number of milliseconds is ignored rather than passed on. Capped at 60000 ms. |
| `MAIL_PROVIDER_ENDPOINT` | runtime | the provider's own endpoint | no | `apps/api/src/infrastructure/mail/mail-provider-resolver.ts` | Where the chosen provider's request goes. Needed for SendGrid's EU region (`https://api.eu.sendgrid.com/v3/mail/send`) or a gateway in front of the provider. Must be an absolute `https:` URL; plain `http:` is accepted only on a loopback host, for a local relay. Credentials, a query string and a fragment are refused. |

## Newsletter studio and webhooks

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `NEWSLETTER_PUBLIC_BASE_URL` | runtime | falls back to `AUTH_IDENTITY_BASE_URL`, then `SITE_URL` | no | `apps/api/src/application/newsletter-studio-service.ts` | Trusted public origin used to construct Double Opt-In confirmation URLs and RFC 8058 unsubscribe URLs. |
| `NEWSLETTER_OUTBOX_ENCRYPTION_KEY` | runtime | derived from `AUTH_JWT_SECRET` (fails closed in production when both are unset) | conditional | `apps/api/src/application/newsletter-studio-service.ts` | Dedicated secret used to derive the HKDF-SHA256 AES-256-GCM key that encrypts confirmation URLs in `newsletter_opt_in_outbox`. |
| `NEWSLETTER_OUTBOX_ENCRYPTION_KEY_PREVIOUS` | runtime | unset | no | `apps/api/src/application/newsletter-studio-service.ts` | Optional comma-separated previous secrets accepted during key rotation to decrypt in-flight opt-in outbox rows. |
| `NEWSLETTER_WEBHOOK_PUBLIC_KEY_SENDGRID` | runtime | unset | conditional | `apps/api/src/application/newsletter-webhook-verifier.ts` | Official Twilio SendGrid Signed Event Webhook ECDSA P-256 public key (PEM or raw base64 SPKI) used to verify `X-Twilio-Email-Event-Webhook-Signature`. |
| `NEWSLETTER_WEBHOOK_SECRET` | runtime | unset | conditional | `apps/api/src/application/newsletter-webhook-verifier.ts` | Shared fallback HMAC signing secret for inbound newsletter delivery webhooks (Brevo/SMTP gateway) when a provider-specific secret is unset. |
| `NEWSLETTER_WEBHOOK_SECRET_RESEND` | runtime | unset | conditional | `apps/api/src/application/newsletter-webhook-verifier.ts` | Resend/Svix signing secret used to verify `POST /api/v1/newsletter/webhooks/resend` signatures. |
| `NEWSLETTER_WEBHOOK_SECRET_SENDGRID` | runtime | unset | conditional | `apps/api/src/application/newsletter-webhook-verifier.ts` | Optional alias for `NEWSLETTER_WEBHOOK_PUBLIC_KEY_SENDGRID` (must be an ECDSA P-256 public key; non-ECDSA secrets fail closed with 503). |
| `NEWSLETTER_WEBHOOK_SECRET_BREVO` | runtime | unset | conditional | `apps/api/src/application/newsletter-webhook-verifier.ts` | Brevo reverse-proxy/gateway HMAC-SHA256 signing secret used to verify `POST /api/v1/newsletter/webhooks/brevo`. |
| `NEWSLETTER_WEBHOOK_SECRET_SMTP` | runtime | unset | conditional | `apps/api/src/application/newsletter-webhook-verifier.ts` | Custom SMTP relay gateway HMAC-SHA256 signing secret used to verify `POST /api/v1/newsletter/webhooks/smtp`. |
| `NEWSLETTER_SUBSCRIBE_RATE_LIMIT_IP_MAX` | runtime | `20` | no | `apps/api/src/transport/rest/routes/newsletter.ts` | Maximum public `POST /api/v1/newsletter/subscribe` requests per client IP per 15-minute window. |
| `NEWSLETTER_SUBSCRIBE_RATE_LIMIT_EMAIL_MAX` | runtime | `5` | no | `apps/api/src/transport/rest/routes/newsletter.ts` | Maximum public `POST /api/v1/newsletter/subscribe` requests per normalized email address per 15-minute window. |
| `NEWSLETTER_SUBSCRIBE_RATE_LIMIT_PUB_MAX` | runtime | `60` | no | `apps/api/src/transport/rest/routes/newsletter.ts` | Maximum public `POST /api/v1/newsletter/subscribe` requests per publication per 15-minute window. |
| `NODE_ENV` | runtime | unset | no | `apps/api/src/application/newsletter-studio-service.ts` | Runtime environment (`production` enforces fail-closed requirement for `NEWSLETTER_OUTBOX_ENCRYPTION_KEY` or `AUTH_JWT_SECRET`). |

## Media storage

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `MEDIA_S3_BUCKET` | runtime | unset | conditional | `apps/api/src/infrastructure/media-storage.ts` | The bucket that holds uploaded media. |
| `MEDIA_S3_REGION` | runtime | falls back to `AWS_REGION` | conditional | `apps/api/src/infrastructure/media-storage.ts` | The bucket's region. |
| `MEDIA_S3_ACCESS_KEY_ID` | runtime | falls back to `AWS_ACCESS_KEY_ID` | conditional | `apps/api/src/infrastructure/media-storage.ts` | The media storage credential. |
| `MEDIA_S3_SECRET_ACCESS_KEY` | runtime | falls back to `AWS_SECRET_ACCESS_KEY` | conditional | `apps/api/src/infrastructure/media-storage.ts` | The media storage credential. |
| `MEDIA_S3_ENDPOINT` | runtime | falls back to `AWS_ENDPOINT_URL_S3` | no | `apps/api/src/infrastructure/media-storage.ts` | An S3-compatible endpoint. HTTPS unless the host is explicitly local. |
| `MEDIA_S3_FORCE_PATH_STYLE` | runtime | `false` | no | `apps/api/src/infrastructure/media-storage.ts` | Whether to address the bucket with path-style requests. |
| `AWS_REGION` | runtime | unset | conditional | `apps/api/src/infrastructure/media-storage.ts` | The generic region a hosting platform may already provide. |
| `AWS_ACCESS_KEY_ID` | runtime | unset | conditional | `apps/api/src/infrastructure/media-storage.ts` | The generic credential a hosting platform may already provide. |
| `AWS_SECRET_ACCESS_KEY` | runtime | unset | conditional | `apps/api/src/infrastructure/media-storage.ts` | The generic credential a hosting platform may already provide. |
| `AWS_ENDPOINT_URL_S3` | runtime | unset | no | `apps/api/src/infrastructure/media-storage.ts` | The generic S3-compatible endpoint a hosting platform may already provide. |
| `MEDIA_DELETE_ENABLED` | runtime | off | no | `apps/api/src/application/media-assets.ts` | Whether an asset may be deleted. Off by default: a typo must never switch on the operation that can destroy data. |

## Notion

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `NOTION_FETCH_ENABLED` | runtime | on | no | `apps/api/src/application/notion-oauth.ts`, `apps/api/src/transport/rest/routes/imports.ts` | Whether a Notion workspace may be pulled. Only the exact value `false` switches it off; a token with nowhere to go is refused. |
| `NOTION_OAUTH_CLIENT_ID` | runtime | unset | conditional | `apps/api/src/application/notion-oauth.ts` | The Notion integration's client id, needed for the one-shot OAuth exchange. |
| `NOTION_OAUTH_CLIENT_SECRET` | runtime | unset | conditional | `apps/api/src/application/notion-oauth.ts` | The Notion integration's client secret. |
| `NOTION_OAUTH_REDIRECT_URI` | runtime | unset | conditional | `apps/api/src/application/notion-oauth.ts` | The callback the Notion integration redirects to. |
| `NOTION_IMPORT_JOBS_ENABLED` | runtime | off | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Whether the queued import jobs are admitted. Enabling it is an operator action, never a migration. |
| `NOTION_IMPORT_JOB_KEY` | runtime | unset | conditional | `apps/api/src/infrastructure/notion-job-keys.ts` | The canonical 32-byte key that admits an import job. Exactly one of `NOTION_IMPORT_JOB_KEY` or `NOTION_IMPORT_JOB_KEYS` may be set. |
| `NOTION_IMPORT_JOB_KEYS` | runtime | unset | conditional | `apps/api/src/infrastructure/log-redaction.ts`, `apps/api/src/infrastructure/notion-job-keys.ts` | Up to three `id:base64` keys, with `NOTION_IMPORT_JOB_ACTIVE_KEY` naming the active one. |
| `NOTION_IMPORT_JOB_ACTIVE_KEY` | runtime | unset | conditional | `apps/api/src/infrastructure/notion-job-keys.ts` | Which of the configured import-job keys is active. |
| `NOTION_IMPORT_DRAIN_MAX_JOBS` | runtime | `1` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | How many jobs one drain run may take. |
| `NOTION_IMPORT_DRAIN_DEADLINE_MS` | runtime | `300000` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | The wall-clock budget of one drain run. |
| `NOTION_IMPORT_JOB_MAX_ATTEMPTS` | runtime | `1` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Default max attempts per queued Notion import job when the in-process worker is disabled. |
| `NOTION_IMPORT_WORKER_ENABLED` | runtime | off | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Enables the in-process durable Notion import worker inside the API server lifecycle (requires `NOTION_IMPORT_JOBS_ENABLED=true`). |
| `NOTION_IMPORT_WORKER_CONCURRENCY` | runtime | `1` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Number of concurrent claim loops in the in-process Notion import worker (`1`–`8`). |
| `NOTION_IMPORT_WORKER_POLL_INTERVAL_MS` | runtime | `2000` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Idle polling interval in milliseconds for the Notion import worker (`50`–`60000`). |
| `NOTION_IMPORT_WORKER_SWEEP_INTERVAL_MS` | runtime | `10000` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Interval in milliseconds for sweeping expired Notion import job leases (`200`–`120000`). |
| `NOTION_IMPORT_WORKER_LEASE_MS` | runtime | `180000` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Lease duration in milliseconds held by a worker while executing a Notion import job (`5000`–`1800000`). |
| `NOTION_IMPORT_WORKER_MAX_ATTEMPTS` | runtime | `3` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Bounded retry attempts before moving a failed Notion import job to the dead-letter queue (`1`–`10`). |
| `NOTION_IMPORT_WORKER_BACKOFF_BASE_MS` | runtime | `1000` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Base exponential backoff delay in milliseconds after transient job or database failures (`50`–`60000`). |
| `NOTION_IMPORT_WORKER_BACKOFF_MAX_MS` | runtime | `30000` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Maximum exponential backoff cap in milliseconds for Notion import worker retries (`backoffBaseMs`–`300000`). |
| `NOTION_IMPORT_WORKER_SHUTDOWN_GRACE_MS` | runtime | `5000` | no | `apps/api/src/infrastructure/notion-job-settings.ts` | Grace period in milliseconds on API shutdown to finish in-flight Notion import jobs before releasing leases (`100`–`60000`). |

## Messaging

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `MESSAGE_REVOKE_WINDOW_SECONDS` | runtime | `900` | no | `apps/api/src/domain/message-semantics.ts` | How long after it was written an author may still withdraw one of their own messages (ADR 0070 §6). A withdrawal outside the window is refused with `409 MESSAGE_REVOKE_WINDOW_CLOSED`. Values outside 0–86400 fall back to the default rather than opening an unbounded window. |

## Notification outbox and worker

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `OUTBOX_POLL_INTERVAL_MS` | runtime | `1000` | no | `apps/api/src/persistence/notification-worker.ts` | How often the worker looks for due events. |
| `OUTBOX_BATCH_LIMIT` | runtime | `25` | no | `apps/api/src/persistence/notification-drain.ts`, `apps/api/src/persistence/notification-worker.ts` | How many events one batch takes. |
| `OUTBOX_LEASE_SECONDS` | runtime | `60` | no | `apps/api/src/persistence/notification-drain.ts`, `apps/api/src/persistence/notification-worker.ts` | How long a worker owns a claimed event before the lease expires. |
| `OUTBOX_RETRY_DELAY_SECONDS` | runtime | `30` | no | `apps/api/src/persistence/notification-drain.ts`, `apps/api/src/persistence/notification-worker.ts` | The first retry delay. |
| `OUTBOX_MAX_RETRY_DELAY_SECONDS` | runtime | `86400` | no | `apps/api/src/persistence/notification-drain.ts`, `apps/api/src/persistence/notification-worker.ts` | The ceiling of the exponential retry delay. |
| `OUTBOX_MAX_ATTEMPTS` | runtime | `8` | no | `apps/api/src/persistence/notification-drain.ts`, `apps/api/src/persistence/notification-worker.ts` | How many delivery attempts an event gets before it is dead-lettered. |
| `OUTBOX_DRAIN_DEADLINE_MS` | runtime | `10000` | no | `apps/api/src/persistence/notification-drain.ts` | The wall-clock budget of one drain run. |
| `OUTBOX_DRAIN_MAX_BATCHES` | runtime | `20` | no | `apps/api/src/persistence/notification-drain.ts` | How many batches one drain run may take. |
| `OUTBOX_HEALTH_PORT` | runtime | `4001` | no | `apps/api/src/infrastructure/service-settings.ts` | The worker's own health port. Setting it switches the health listener on. |
| `OUTBOX_HEALTH_HOST` | runtime | `127.0.0.1` | no | `apps/api/src/infrastructure/service-settings.ts` | The address the worker's health listener binds to. |
| `OUTBOX_METRICS_HOST` | runtime | `127.0.0.1` | no | `apps/api/src/persistence/notification-worker.ts` | The address the worker's metrics listener binds to. |
| `OUTBOX_METRICS_PORT` | runtime | `0` (off) | no | `apps/api/src/persistence/notification-worker.ts` | The worker's metrics port. `0` means no metrics listener. |
| `OUTBOX_METRICS_REFRESH_INTERVAL_MS` | runtime | `5000` | no | `apps/api/src/persistence/notification-worker.ts` | How often the metrics snapshot is rebuilt. |
| `OUTBOX_METRICS_TIMEOUT_MS` | runtime | `500` | no | `apps/api/src/persistence/notification-worker.ts` | How long one metrics collection may take. |

## Maintenance and editorial

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `MAINTENANCE_MAX_PASSES` | runtime | `5` | no | `apps/api/src/persistence/maintenance.ts` | How many passes one maintenance run may make. |
| `MAINTENANCE_ARTICLE_LIMIT` | runtime | `100` | no | `apps/api/src/persistence/maintenance.ts` | How many articles one maintenance pass handles. |
| `ARTICLE_TOMBSTONE_RETENTION_DAYS` | runtime | `30` | no | `apps/api/src/application/services.ts` | How many days a deleted work stays recoverable. An out-of-range value falls back to the default rather than being clamped. |
| `EDITOR_USER_IDS` | runtime | unset | no | `apps/api/src/application/services.ts` | Comma-separated user ids that are editors whatever the `role` column says. This is the way into an empty database and the way back if the last editor is lost. |
| `MODERATION_ENABLED` | runtime | unset (off) | no | `apps/api/src/application/moderation.ts`, `apps/web-rr/app/routes/article.tsx` | The switch for the whole moderation surface (ADR 0026). Off by default: the routes answer `503 MODERATION_UNAVAILABLE`, the public reads never ask the database about holds, and the public article route renders zero moderation UI. Unset, empty and unrecognised values all mean off. |
| `ADMIN_USER_IDS` | runtime | unset | no | `apps/api/src/domain/administrators.ts` | Comma-separated user ids that may operate the instance. The whole authority — there is no role to look up and no grant to revoke — and deliberately separate from `EDITOR_USER_IDS`. It opens the moderation queue (ADR 0026) and the account lifecycle audit (ADR 0071); the latter is read whether or not `MODERATION_ENABLED` is on, because an audit that disappears with another feature is an audit that is gone exactly when it is needed. |

## Web server and upstream

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `SITE_URL` | runtime | `https://example.invalid` | no | `apps/api/src/application/newsletter-studio-service.ts`, `apps/web-rr/app/lib/runtime.ts` | The public origin of the site. Canonical URLs, hreflang alternates, sitemap entries and the links inside account mail are built from it. |
| `API_BASE_URL` | runtime | unset | conditional | `apps/web-rr/app/lib/runtime.ts` | The API origin the Web server talks to. Takes precedence over `API_SERVICE_URL`. |
| `API_SERVICE_URL` | runtime | unset | conditional | `apps/web-rr/app/lib/runtime.ts` | The API origin, used when `API_BASE_URL` is not set. |
| `API_TIMEOUT_MS` | runtime | `10000` | no | `apps/web-rr/app/lib/runtime.ts` | The budget for every API call the Web server makes. A value outside 1–120000 is refused rather than clamped. |
| `RR_BUILD_DIR` | runtime | `build/client` | no | `apps/web-rr/server.ts` | Where the built client assets live. |
| `RR_SERVER_BUILD_DIR` | runtime | `build/server/index.js` | no | `apps/web-rr/server.ts` | Where the built server entry lives. |
| `WEB_DEV_ALLOWED_ORIGINS` | runtime | unset | no | `apps/web-rr/vite.config.ts` | Extra origins the development server accepts. Development only. |
| `WEB_REQUEST_TIMEOUT_MS` | runtime | `60000` | no | `apps/web-rr/upstream/intake.ts` | The whole-request deadline of the Web server. |
| `WEB_HEADERS_TIMEOUT_MS` | runtime | `15000` | no | `apps/web-rr/upstream/intake.ts` | The header deadline of the Web server. It must not exceed `WEB_REQUEST_TIMEOUT_MS`. |
| `WEB_KEEP_ALIVE_TIMEOUT_MS` | runtime | `5000` | no | `apps/web-rr/upstream/intake.ts` | How long the Web server holds an idle connection. |
| `WEB_REQUEST_CONCURRENCY` | runtime | `56` | no | `apps/web-rr/upstream/intake.ts` | How many browser requests the Web server handles at once. |
| `WEB_REQUEST_BODY_BUDGET_BYTES` | runtime | `67108864` (64 MiB) | no | `apps/web-rr/upstream/intake.ts` | The largest request body the Web server accepts. |
| `WEB_UPSTREAM_CONCURRENCY` | runtime | `8` | no | `apps/web-rr/upstream/settings.ts` | How many upstream API calls the Web server makes at once. |
| `WEB_UPSTREAM_QUEUE` | runtime | `32` | no | `apps/web-rr/upstream/settings.ts` | How many upstream calls may wait for a slot. |
| `WEB_UPSTREAM_QUEUE_TIMEOUT_MS` | runtime | `250` | no | `apps/web-rr/upstream/settings.ts` | How long a waiting upstream call may wait. |
| `WEB_UPSTREAM_METRICS_TOKEN` | runtime | unset | no | `apps/web-rr/refresh/metrics-handler.ts`, `apps/web-rr/upstream/metrics-handler.ts` | The credential of the Web server's upstream metrics endpoint. A separate opaque operations credential; it must not reuse an application credential. |
| `WEB_REFRESH_METRICS_TOKEN` | runtime | unset | no | `apps/web-rr/refresh/metrics-handler.ts`, `apps/web-rr/upstream/metrics-handler.ts` | The credential of the Web server's refresh metrics endpoint. |

## Web refresh coordination

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `WEB_REFRESH_COORDINATOR` | runtime | `memory` | no | `apps/web-rr/refresh/settings.ts`, `packages/web-http/src/refresh-runtime.node.ts` | `memory` keeps refresh coordination inside one process; `postgres` shares it through a database. More than one instance requires `postgres`. |
| `WEB_INSTANCE_COUNT` | runtime | `1` | no | `apps/web-rr/refresh/settings.ts`, `packages/web-http/src/refresh-runtime.node.ts` | How many Web instances this deployment runs. Above one, the shared coordinator is mandatory. |
| `WEB_REFRESH_DATABASE_URL` | runtime | unset | conditional | `apps/web-rr/refresh/settings.ts` | The PostgreSQL connection the shared coordinator uses. Required when `WEB_REFRESH_COORDINATOR=postgres`. |
| `WEB_REFRESH_ENCRYPTION_KEY` | runtime | unset | conditional | `apps/web-rr/refresh/metrics-handler.ts`, `apps/web-rr/refresh/settings.ts`, `apps/web-rr/upstream/metrics-handler.ts` | The 32-byte key that encrypts a shared refresh entry. Exactly 43 base64url characters. Required when `WEB_REFRESH_COORDINATOR=postgres`. |
| `WEB_REFRESH_NAMESPACE` | runtime | `default` | no | `apps/web-rr/refresh/settings.ts` | The namespace that separates one deployment's shared entries from another's. |
| `WEB_REFRESH_MAX_ENTRIES` | runtime | `8192` | no | `apps/web-rr/refresh/settings.ts` | How many shared refresh entries the coordinator keeps. |
| `WEB_REFRESH_MAX_PENDING` | runtime | `128` | no | `apps/web-rr/refresh/settings.ts` | How many refreshes may be pending at once. |
| `WEB_REFRESH_MAX_WAITERS` | runtime | `1024` | no | `apps/web-rr/refresh/settings.ts` | How many callers may wait for a refresh. |
| `WEB_REFRESH_MAX_WAITERS_PER_KEY` | runtime | `64` | no | `apps/web-rr/refresh/settings.ts` | How many callers may wait for one refresh key. |
| `WEB_REFRESH_DATABASE_CONCURRENCY` | runtime | `4` | no | `apps/web-rr/refresh/settings.ts` | How many shared-coordinator database operations run at once. It must not exceed `WEB_REFRESH_MAX_PENDING`. |
| `WEB_REFRESH_DRIVER_TIMEOUT_MS` | runtime | `2000` | no | `apps/web-rr/refresh/settings.ts` | The deadline of one shared-coordinator database operation. |
| `WEB_REFRESH_ROTATION_TIMEOUT_MS` | runtime | `15000` | no | `apps/web-rr/refresh/settings.ts` | The deadline of one shared refresh rotation. |
| `WEB_REFRESH_WAIT_TIMEOUT_MS` | runtime | `20000` | no | `apps/web-rr/refresh/settings.ts` | How long a caller waits for a shared refresh. |
| `WEB_REFRESH_SWEEP_INTERVAL_MS` | runtime | `30000` | no | `apps/web-rr/refresh/settings.ts` | How often expired shared entries are swept. |

## Tooling and tests

These names are read by this repository's own scripts and by the PostgreSQL integration
fixtures, not by a deployment. They are listed here because `.env.example` offers them to
a developer.

| Variable | Scope | Default | Required | Read by | Purpose |
| --- | --- | --- | --- | --- | --- |
| `WEB_PORT` | tooling | `3000` | no | `scripts/lib/local-dev-config.ts` | The port the development Web process binds to. `PORT` is the API's; the two must differ. |
| `WEB_HOST` | tooling | `0.0.0.0` | no | `scripts/lib/local-dev-config.ts` | The address the development Web process binds to. |
| `DEV_RECOVERY_TIMEOUT_MS` | tooling | `15000` | no | `scripts/lib/local-dev-config.ts` | How long the development supervisor waits for a crashed or reloading child to come back before it stops the whole chain. |
| `NW_RUNTIME` | tooling | `auto` (the runtime that runs the command) | no | `scripts/lib/runtime-target.ts` | Which runtime the launcher and the development chain start services with: `auto`, `node` or `bun`. `auto` keeps the runtime that runs the command, which is what every command did before the runtime became selectable. The command-line option `--nw-runtime` wins over this variable. |
| `NW_NODE_BINARY` | tooling | unset | no | `scripts/lib/node-binary.ts`, `scripts/lib/runtime-target.ts` | An explicit path to the Node.js binary. Used when the current process is not Node.js — by the tests that assert Node's own behaviour, and by the runtime switch when it is asked for Node.js. It must name an executable file; a path that is not there is an error, never a silent fallback. |
| `NW_BUN_BINARY` | tooling | unset | no | `scripts/lib/runtime-target.ts` | An explicit path to the Bun binary, for the runtime switch. It must name an executable file; a path that is not there is an error, never a silent fallback. |
| `TEST_DATABASE_URL` | test | unset | no | `apps/api/src/persistence/test-support/notification-integrity-fixture.ts`, `apps/api/src/persistence/test-support/notion-ownership-fixture.ts`, `apps/api/src/persistence/test-support/persistence-adapter-contract-fixtures.ts`, `apps/api/src/persistence/test-support/postgres-integration-fixtures.ts`, `apps/api/src/persistence/test-support/provider-migration-identity-featured-fixtures.ts`, `apps/api/src/persistence/test-support/refresh-quota-fixture.ts` | The PostgreSQL database the integration suites run against. Without it those suites skip instead of failing. |

## See also

- `.env.example` — the template an operator copies. Every runtime setting above appears in
  it, and every name in it appears above.
- `docs/operations/` — what each area of the system does with its settings.
- `docs/development/local-development.md` — the local chain, its ports and its recovery
  deadline.
