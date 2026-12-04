# API Security and Persistence Foundation

This package is the backend API of the independent no-wave rebuild. Versioned REST under `/api/v1` is the sole business HTTP API. The Web public-content caller has migrated to REST, and the GraphQL schema, runtime, `/graphql` endpoint, direct dependencies, and transport-specific tests have been removed. SQLite is the default provider for new/local installs, PostgreSQL remains supported when selected, and MongoDB is planned but not yet implemented. All providers must pass the shared persistence behavior contracts; unsupported providers fail closed.

## Runtime probes

- `GET /health` is a liveness probe and does not require persistence.
- `GET /ready` is a readiness probe: it returns `200` only when a configured persistence store passes its health check, otherwise `503` with a sanitized response. Both responses are non-cacheable.

## 有限只读运维告警

`pnpm --silent --filter @no-wave/api ops:monitor --help` 提供一次性的
`check` / `inspect` / `status` / `ack` / `reconfigure`（status 离线令旧绿灯到期）。明确配置私有 API、worker metrics
目标后评估 HTTP5xx、积压/死信、独立 DB 健康、邮件失败与遥测可用性；unknown
不作健康，事件先落盘再输出，须显式确认交付。命令不加载 `.env`、不连接业务数据库、
不修改 outbox、不自动重投/修复。metrics 默认关闭，生产调度与告警接线没有启用。

配置、私有 POSIX 日志、退出码、恢复/确认与真实演练边界见
[运维规程](../../docs/operations/operational-monitor.md)。

另有 `pnpm --silent --filter @no-wave/api ops:handoff --help`：离线签名事件包、
独立持久收件箱、回执恢复/公钥核验、等待年龄/分页/对账，以及显式 settle/consume。
不联网、不加载 `.env`、不访问业务 store；持久接收不等于通知到人，只有显式
settle 才确认原 monitor 前缀。配置、双向公钥 pin、容量和中断恢复见
[交接规程](../../docs/operations/alert-handoff.md)；未启用外部渠道、调度器或生产账号。

`pnpm --silent --filter @no-wave/api ops:evidence --help` 提供只持独立公钥的离线
`review` / `compare` / `check` / `trace`：审阅跨批次历史，保留删除/替换证据造成的
回退，核验独立已知检查点，并分页定位事件及完整发现。任何过滤或导航 token 都不
授予确认/消费权限，也不隐藏全局冲突；签名历史不代表当前健康或通知到人。不改变
既有 v1 产物或业务行为，详见[历史证据规程](../../docs/operations/alert-evidence.md)
与 [ADR 0044](../../docs/architecture/decisions/0044-public-only-alert-evidence-review.md)。

## Write idempotency

The reviewed mutation-by-mutation classification and follow-up acceptance plan for `Idempotency-Key` is maintained in [the REST write idempotency inventory](../../docs/audit/rest-write-idempotency-inventory.md). Keep that inventory current when adding or changing a REST mutation. The current comment-create implementation is a first slice; do not assume all write routes support replay semantics.

## Write rate limits

All business write routes under `/api/v1` use the shared persistent rate-limit port. Limits are enforced independently by verified user ID and the TCP peer IP, with a route-specific bucket; requests without a valid viewer identity are still covered by the IP bucket. Bucket identifiers are HMAC digests, not raw account IDs or IP addresses. The API ignores client-supplied `X-Forwarded-For`; deployments behind a reverse proxy must configure trusted edge/proxy rate limiting rather than forwarding untrusted client values.

| Write operation | Per verified user | Per socket IP | Window |
| --- | ---: | ---: | --- |
| Create article | 10 | 30 | 1 hour |
| Update article | 20 | 60 | 1 hour |
| Update profile | 20 | 60 | 1 hour |
| Create comment | 20 | 60 | 1 minute |
| Send message | 30 | 120 | 1 minute |
| Follow/unfollow, set article-like state | 60 | 120 | 1 minute |
| Create/delete taxonomy, delete comment | 30–60 | 60–120 | 1 minute |
| Other conversation/session/notification writes | 60 | 120 | 1 minute |

The existing registration/login/refresh/logout policies remain separately stricter. Rate-limit state is stored using the same atomic persistent counter contract on SQLite and PostgreSQL, so counters are not limited to a single API process. Exceeded limits return `429 RATE_LIMITED` and a positive `Retry-After` number of seconds. Authentication writes still fail closed if JWT configuration is missing or invalid.

## 默认关闭的 durable Notion import jobs

#331 的有限审阅切片：认证 start/list/status/cancel、原幂等键回执查询、外部 key ring
加密，以及独立 `pnpm --filter @no-wave/api jobs:notion drain|inspect|check|sweep`。
不改变同步导入／UI，不保存 Notion 凭据，不自动刷新输入或重放崩溃后的 mutation。
过期 running 只能 interrupted；进度不是完整 checkpoint，作者须检查作品和媒体并重新预览。
状态查询的短等待有独立物理查询上限，不是导入执行器。源／目标有活跃 job 时拒绝 provider transfer。

默认 `NOTION_IMPORT_JOBS_ENABLED=false`；新 admission/drain 需要明确开启与外部密钥。
完整操作、容量、轮换／恢复和未完成发布门禁见[操作规程](../../docs/operations/notion-import-jobs.md)
与 [ADR 0041（Proposed）](../../docs/architecture/decisions/0041-default-off-notion-import-jobs.md)。
此代码不授权生产启用、自动调度、merge 或部署，整个 #331 仍未完成。

## Versioned REST API

The versioned REST transport exposes business endpoints under `/api/v1`, with JSON responses and `Cache-Control: no-store`. Unknown legacy paths, including `/graphql`, return a sanitized JSON `404 NOT_FOUND` response.

- `POST /api/v1/auth/forgot-password` — ask for a recovery link with `{"email": "..."}`. Answers `202 {"data":{"ok":true}}` whether or not the address has an account: telling the two apart would be an account-enumeration oracle. The work (issue a single-use token, hand it to the mailer) only happens when there is an account behind the address.
- `POST /api/v1/auth/reset-password` — spend a recovery link with `{"token": "...", "password": "..."}`. The token is a 32-byte base64url value that arrives by mail and is redeemed in the body, never in a path; it works once and expires after 30 minutes. The password is held to registration rules (12–128 characters), and **every session of the account is revoked** — a recovered account is signed out everywhere. `401` for a token that was never issued, is already spent or has expired; `400` for a malformed token or a weak password.
- `POST /api/v1/auth/verify-email` — spend a verification link with `{"token": "..."}`. Stamps `email_verified_at` on the account. Verification **gates nothing**: an unverified address still signs in, publishes and comments; it only records that the address was reachable once.
- `POST /api/v1/me/email-verification` — authenticated, sends (or re-sends) the verification link for the signed-in account's own address. `202 {"data":{"ok":true,"alreadyVerified":false}}`; an already verified address is not mailed again.

**Mail is switched off unless you switch it on.** `MAIL_ENABLED` gates every
endpoint that would put a link in somebody's inbox — `POST /api/v1/auth/forgot-password`
and `POST /api/v1/me/email-verification`. While it is off they answer
`409 {"error":{"code":"MAIL_DISABLED"}}`: no token is issued, no rate limit is
spent, and the answer is the same for every address, so switching mail off
cannot turn recovery into an enumeration oracle. The Web app reads the same
variable and stops showing the pages and buttons that lead here, so the two
tiers cannot disagree about what this deployment can do. Unset, empty and
unrecognised values all mean off. See
[Account mail: off until you switch it on](../../docs/operations/mail-setup.md) for
the whole procedure: what off does, how to switch it on once a relay exists, and
which log line tells you which state you are in.

Outbound account mail goes through the `IdentityMailer` port (`apps/api/src/application/identity-mailer.ts`), but SMTP is **not called by an API request**. With mail enabled, password-reset and verification token issuance plus an encrypted `identity.mail.requested` outbox event commit atomically; unknown addresses receive the same `202` response and do not create an event. A resident notification worker or `pnpm --filter @no-wave/api drain:notifications` delivers due events asynchronously. See [ADR 0059](../../docs/architecture/decisions/0059-identity-mail-through-a-private-outbox.md).

The durable payload contains only purpose, a token digest and an AES-GCM encrypted link; neither bearer token, recipient address nor plaintext link is written to the outbox, migration journal or logs. `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY` is the recommended dedicated 32+ byte key shared by API and worker/drain; if unset, a domain-separated key is derived from `AUTH_JWT_SECRET`, which then must also match across roles. Drain pending mail before rotating keys. `AUTH_IDENTITY_BASE_URL` is the public origin used by the API to build links. The old `AUTH_IDENTITY_MAIL_LOG_LINK` option was removed; links are never logged.

The delivery process uses generic SMTP submission rather than a provider SDK ([ADR 0015](../../docs/architecture/decisions/0015-transactional-mail-over-a-generic-smtp-relay.md)): Brevo, Resend, SMTP2GO and a mailbox host use the same code with different environment variables. `MAIL_SMTP_HOST` and `MAIL_FROM` must be set on the worker/drain for a real relay; if either is missing while mail is enabled, delivery fails with `MAIL_RELAY_NOT_CONFIGURED` and the event is retried rather than acknowledged as delivered. The log-only mailer is available only when explicitly injected for tests/local diagnostics. TLS is `starttls` by default — a relay that does not advertise STARTTLS is refused before any credential is sent, and an unrecognized `MAIL_SMTP_SECURITY` value falls back to `starttls`, never to plaintext.

| Variable | Meaning |
| --- | --- |
| `MAIL_ENABLED` | `false` by default. Must agree across API, Web, worker and drain; while off, requests answer `409 MAIL_DISABLED` and create no outbox event |
| `AUTH_IDENTITY_BASE_URL` | Public origin used by the API to build recovery and verification links before encryption |
| `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY` | Optional dedicated 32+ byte key shared by API/worker/drain; defaults to a domain-separated derivation from `AUTH_JWT_SECRET` |
| `MAIL_SMTP_HOST` | Relay hostname on the worker/drain; a real SMTP relay also requires `MAIL_FROM` |
| `MAIL_SMTP_PORT` | default 587 (`starttls`), 465 (`implicit`) |
| `MAIL_SMTP_SECURITY` | `starttls` (default), `implicit`, or `none` for a local relay |
| `MAIL_SMTP_USER` / `MAIL_SMTP_PASSWORD` | relay credentials; never written to a log |
| `MAIL_SMTP_TIMEOUT_MS` | per-reply wait, capped at 60 000 ms |
| `MAIL_FROM` | envelope sender and `From` header |
| `MAIL_FROM_NAME` | optional display name (encoded when it is not ASCII) |

The worker records delivery observations as `api_identity_mail_deliveries_total{purpose,outcome}` and logs `identity_mail_delivered`, `identity_mail_skipped` or `identity_mail_failed` with only the event ID, purpose, duration and bounded error code/name — never address, link, token, ciphertext or raw exception text. The API's same-named metric family only sees request-side outcomes such as `MAIL_DISABLED`; use the worker's private `/metrics` exporter and [mail alerting procedure](../../docs/operations/api-observability.md#alerting-on-account-mail) for SMTP outcomes. Failed attempts re-enter the durable outbox retry/dead-letter policy, so the user can request a fresh link without an HTTP error. See also [worker operations](../../docs/operations/notification-worker.md).

The SMTP client retries once, only for a connection failure known to have occurred **before** the relay could accept anything (for example, a refused connection). The retry shares a total budget with the first attempt (`MAIL_SMTP_DELIVERY_DEADLINE_MS`, default 2000 ms, capped at 10 000). After the SMTP call fails, the outbox applies its persisted backoff/attempt budget. Delivery is at-least-once: if the relay accepts a message and the worker crashes before database acknowledgement, a duplicate mail is possible. SMTP acceptance is not proof the message reached the recipient's inbox.

- `POST /api/v1/auth/register` and `POST /api/v1/auth/login` — create an unverified email/password account or sign in; return access and refresh tokens in JSON.
- `POST /api/v1/auth/refresh` and `POST /api/v1/auth/logout` — rotate or revoke a refresh-token session. Reuse revokes the whole session family.
- `GET /api/v1/health` — liveness probe.
- `GET /api/v1/articles?locale=zh-CN&query=&sort=latest&limit=20&offset=0` — published article search and pagination; `sort` is `latest` (publication date) or `popular` (likes inside the last 30 days).
- `GET /api/v1/articles/:slug?locale=zh-CN` — one published article.
- `GET /api/v1/me/articles?locale=zh-CN&limit=50` — the authenticated actor's own drafts and published articles.
- `GET /api/v1/me/feed?locale=zh-CN&limit=20&offset=0` — the following feed: published work by the accounts the actor follows, newest first, merged across authors before pagination.
- `POST /api/v1/articles` — create an article as the authenticated actor.
- `PUT /api/v1/articles/:articleId` — update an article using either application `contentBlocks` or write-only Lexical `editorState`; ownership is checked against the authenticated actor, and Lexical input is normalized to application version 1.
- `GET /api/v1/authors/:userId?locale=zh-CN` — public author profile addressed by stable `userId`.
- `GET /api/v1/authors/:userId/articles?query=&limit=20&offset=0` — published articles for that author; the author filter runs in persistence before pagination.
- `GET /api/v1/categories?locale=zh-CN&query=&limit=100&offset=0` — localized category discovery and pagination.
- `GET /api/v1/categories/:slug?locale=zh-CN` — localized category detail.
- `GET /api/v1/categories/:slug/articles?locale=zh-CN&limit=20&offset=0` — published localized articles in a category.
- `GET /api/v1/tags?locale=zh-CN&query=&limit=100&offset=0` — localized public hashtag discovery and pagination.
- `GET /api/v1/tags/:slug?locale=zh-CN` — one localized hashtag, or `404 NOT_FOUND`.
- `GET /api/v1/tags/:slug/articles?locale=zh-CN&limit=20&offset=0` — published localized articles associated with a hashtag.

The versioned REST API accepts `zh-CN` and `en` for new works. `zh-TW` is legacy-only (issue #417): existing `zh-TW` works can still be read and updated, but creating a work with `zh-TW` returns `400 BAD_USER_INPUT`. Requests specifying any other locale also return `400 BAD_USER_INPUT`; search terms are limited to 200 characters and limits are 1–100. Comment creation accepts legacy `content` plain text or exactly one of `contentBlocks` / `editorState` for rich comments. Rich comments use version 1, are limited to 20 paragraph blocks and 5,000 fallback characters, and allow only application-v1 inline marks and safe links. The existing `content` field remains the canonical plain-text fallback for older clients; versioned blocks are stored separately and exposed alongside it.
Article write requests require `Authorization: Bearer <JWT>` with a valid issuer, audience, expiry and `jti`; revoked sessions fail with `401 UNAUTHENTICATED`. The server derives `authorId`/`actorId` from the verified JWT and rejects client-supplied identity fields. Write bodies must use `Content-Type: application/json`, contain a JSON object, and fit within 2 MiB. For article create/update, send exactly one of `contentBlocks` (the application-owned JSON block array) or `editorState` (a serialized Lexical EditorState object). The write-only `editorState` ingress is validated by the strict adapter and immediately normalized to application content version `1`; Lexical JSON is never persisted or returned. Existing `contentBlocksVersion` behavior is unchanged: it defaults to `0` for legacy block arrays and may be set to `1` for rich text; an `editorState` request must use version `1` if the field is supplied. Image/custom nodes and all unsupported metadata still fail closed. `locale` accepts `zh-CN`, `en` and the legacy `zh-TW`; the authoring desk offers `zh-CN` and `en` for new work and preserves an existing work's locale. Create returns `201`, update returns `200`, and domain failures map to the documented sanitized status codes. Invalid query values return `400 BAD_USER_INPUT`, unknown article/category resources return `404 NOT_FOUND`, and missing persistence returns `503 SERVICE_UNAVAILABLE`. Domain errors thrown by application services map to stable REST statuses: `BAD_USER_INPUT` → 400, `FORBIDDEN` → 403, `NOT_FOUND` → 404, and `CONFLICT` / `IDEMPOTENCY_CONFLICT` → 409. The adapter does not forward domain exception text; unknown domain codes and unexpected exceptions return a generic `500 INTERNAL_SERVER_ERROR` response without internal details. Category article requests resolve the category before listing content, so unknown categories do not produce a misleading successful empty list.

## SQLite-first local setup

Fresh installations use SQLite by default at `./data/no-wave.sqlite`, resolved against this package directory (so `apps/api/data/no-wave.sqlite` when started through pnpm). The location may be changed with `DATABASE_PATH`; local database files and their WAL sidecars are ignored by Git. Run migrations before starting the API:

```sh
pnpm --filter @no-wave/api migrate   # or `pnpm db:migrate` from the repository root
pnpm --filter @no-wave/api start     # or `pnpm dev:api` / `pnpm dev` for API + Web
```

`pnpm --filter @no-wave/api dev` runs the API under `node --watch`. From the
repository root, `pnpm dev` starts the API and the Web dev server together with
the readiness gates described in
[Local development](../../docs/development/local-development.md), and
`pnpm check:local` verifies database -> API -> Web connectivity.

`AUTH_JWT_SECRET` must be at least 32 bytes. The REST layer reports a missing or
short secret as `503 SERVICE_UNAVAILABLE` on the authentication routes, so the
root tooling checks it before starting the process.

Migrations remain an explicit step. Startup fails closed when the SQLite schema is missing or behind. `DATABASE_AUTO_MIGRATE=true` is an opt-in for controlled local/test setup only; it should not replace a reviewed release migration step.

An existing environment that sets only `DATABASE_URL` continues to select PostgreSQL for backwards compatibility. For new PostgreSQL deployments, set `DATABASE_PROVIDER=postgres` explicitly.

## Scheduled maintenance

The API cleans up expired sessions, closed rate-limit windows, spent revocations
and article tombstones past `ARTICLE_TOMBSTONE_RETENTION_DAYS`. It also runs a
bounded sweep of both whenever it happens to write — every 128 write rate-limit
checks and every 32 article writes — but an instance that nobody writes to would
never clean anything up, so the cleanup has its own trigger:

```sh
pnpm --filter @no-wave/api maintenance
```

A one-shot process, in the shape of `drain:notifications`: it opens the configured
persistence runtime, checks `health()`, sweeps what is due in up to
`MAINTENANCE_MAX_PASSES` passes (default `5`, maximum `20`) of at most
`MAINTENANCE_ARTICLE_LIMIT` tombstones (default `100`, maximum `500`), logs one
JSON summary line and exits `0`, or `1` if a sweep failed or the run could not
start. Out-of-range settings are a startup error, never a silent clamp. A run that
removed nothing is a normal `info` line, not a warning.

The sweeps read `ARTICLE_TOMBSTONE_RETENTION_DAYS` exactly as the recycle bin
does, so the date a user is shown and the date their words go cannot drift apart.
A failing sweep is reported through `onBackgroundFailure` — the API adds these to
`api_background_task_failures_total{task}` and logs `background_task_failed` with
the error **class only** — and never fails the write or delete that carried it.

Schedule it (hourly is enough), and read
[scheduled maintenance](../../docs/operations/scheduled-maintenance.md) for the
cron/Action/systemd examples, exit codes and the list of things this run
deliberately does not do.

## PostgreSQL setup

Set `DATABASE_PROVIDER=postgres` and `DATABASE_URL` to a developer-owned PostgreSQL database, then run:

```sh
pnpm --filter @no-wave/api migrate
pnpm --filter @no-wave/api start
```

Migrations are explicit release steps; API startup does not silently change the schema. Never run the migration command against production without a reviewed release plan and backup. **Stop old API instances and workers before enabling this version**: older logout does not revoke new refresh families, and older workers do not serialize delivery with conversation changes. See the [authentication contract](../../docs/architecture/api-authentication.md) for configuration, limitations and rollout details.

## Persistence API

- `createSqliteClient()` opens a local SQLite database with foreign keys, a busy timeout and WAL for file-backed databases.
- `runSqliteMigrations(db)` applies ordered SQLite-native migrations transactionally; `pnpm --filter @no-wave/api migrate` selects the matching migration runner for the chosen provider.
- `createSqliteStore(db)` composes the SQLite domain slices into the full persistence adapter and is the default fresh-install provider.
- `createPostgresClient()`, `runMigrations(sql)` and `createPostgresStore(sql)` remain the supported PostgreSQL adapter and migration path.
- `src/application/persistence-ports.ts` defines the required domain-grouped adapter contract, and `src/application/services.ts` is the application-facing composition seam. Domain validation and errors live under `src/domain/`; PostgreSQL-specific queries, transactions, constraints and row mapping remain in `src/persistence/`. Type-position `any` is banned in non-test sources here and enforced by `src/typed-boundaries.test.ts`; the REST response projections are typed from the same contracts (see `docs/architecture/persistence-adapter-contract.md`). This package typechecks under `strict: true`, like the other three: the only dynamic seam left is the named driver row bag per provider (`postgres.Row`, `SqliteRow`), and every mapper downstream of it answers a declared record.
- `DATABASE_PROVIDER` selects the adapter at startup. New installs default to SQLite; a legacy `DATABASE_URL` with no provider keeps PostgreSQL selected. PostgreSQL remains supported. MongoDB is not yet registered and fails explicitly; there is no silent fallback to another engine. Changing this setting alone is not a live data migration.
- Message writes require an existing conversation membership. Sender identity must come from the server-verified actor, never a client-supplied `senderId`.
- Reusing an idempotency key with a different payload fails with `IDEMPOTENCY_CONFLICT`.
- JWTs require a non-empty `jti`; the API checks its durable revocation on each authenticated request and fails closed. For self-hosted sessions, REST logout revokes the whole refresh family and all issued access-token IDs. An independently issued token can only have its own `jti` revoked locally.

The REST-only migration is complete: public reads and authenticated writes are exposed through the documented versioned REST routes under `/api/v1`; there is no GraphQL transport or `/graphql` endpoint. The historical operation-by-operation inventory remains in `docs/audit/rest-graphql-parity.md` as a migration record, not as a live API contract. Conversation lists are scoped to the authenticated actor and include participant IDs plus the latest message summary; message history is returned oldest-first within the requested latest-message window. Message reads check database membership; sends derive `senderId` from the verified JWT subject and commit the message with its outbox intent. The notification inbox is scoped to the verified JWT subject, and read-state updates include the recipient in the SQL predicate so another user cannot inspect or mark a notification. Unread counts and batch read operations are also scoped to the authenticated actor. Notification payloads are exposed as JSON-serialized strings. The reusable outbox dispatcher claims and fences events, acknowledges successful delivery and schedules failures for retry. `pnpm --filter @no-wave/api worker:notifications` runs the resident worker; `pnpm --filter @no-wave/api drain:notifications` runs a bounded one-shot drain. Both use the same SQLite or PostgreSQL persistence configuration as the API and dispatch both `message.created` notifications and `identity.mail.requested` account mail. Identity mail never waits on an HTTP request: its token and encrypted mail intent commit transactionally, then the worker/drain uses the configured SMTP relay. For account mail, API, Web, worker and drain must agree on `MAIL_ENABLED`; delivery processes also need the shared identity-mail key and SMTP settings. The worker's optional `OUTBOX_METRICS_PORT` exposes private queue and account-mail delivery metrics. See [notification-worker operations](../../docs/operations/notification-worker.md) and [account mail setup](../../docs/operations/mail-setup.md). No external push provider is configured, so this worker persists in-app notifications rather than sending web push. Do not advertise external push delivery or the entire messaging/notification feature set as production-ready until those pieces are complete.

### Outbox leases and worker rollout

- Each claim gets a new internal `lease_token`. Acknowledgement and retry require that token and a still-active lease; an expired, released or superseded claim cannot complete or postpone an event. A successful retry schedule releases the token. PostgreSQL checks expiry after acquiring the row lock; SQLite uses its write lock and database clock.
- `OUTBOX_BATCH_LIMIT` is the maximum number processed in one dispatch, but events are claimed **one at a time**, just before delivery. This avoids letting later events' leases expire while they wait behind a slow earlier event; it increases database round trips. Claims are not renewed automatically, so configure `OUTBOX_LEASE_SECONDS` longer than the expected maximum time for a single delivery and monitor slow/repeated attempts.
- Delivery is **at least once**, not exactly once. A worker can persist notifications and then crash or lose its lease before acknowledgement. The next worker may invoke delivery again; inbox writes deduplicate by recipient and event key. Any future external push consumer must provide its own idempotency and cannot assume a lease prevents side effects after expiry. Do not expose or log lease tokens.
- Worker output is newline-delimited structured JSON. Failed-event records include only the event ID/type, attempt count, error class, and whether rescheduling succeeded; request payloads, tokens and raw exception messages are intentionally omitted. `retryScheduled: false` with no `retryScheduleErrorName` means the claim was no longer eligible for retry (for example, its lease was lost); a non-null `retryScheduleErrorName` means retry scheduling itself failed. Aggregate batch logs report claimed/delivered/failed counts. Queue-depth metrics, alert thresholds and external log shipping remain separate operations work.
- **Upgrade/rollback coordination:** stop and drain all old notification workers first. After an approved backup/release plan, apply the additive PostgreSQL migration `0010_outbox_lease_tokens` using the explicit migration command, then start only workers with the new code. Existing pending/delivered rows are preserved; previously leased rows become claimable when their existing `available_at` expires. Do not run old and new workers together: old workers can still acknowledge without a token. For rollback, stop all workers and assess the loss of fencing before restarting an older version; removing the column is not required for old code. No production migration is implied by this change.
- Message writes, recipient selection and inbox inserts serialize with membership edits and deletion using the conversation lock. This prevents a removed sender from writing after removal commits and prevents deletion from missing a late outbox event. The notification consumer resolves active members at **delivery time**, excluding the original sender even if they have left; a later joiner can receive an older pending message notification. A stale event after deletion creates nothing. Existing partial inbox deliveries are preserved and deduplicated; a payload conflict rolls back the new transaction. Old workers and API instances must be stopped before upgrade because they bypass this serialization. See [ADR 0009](../../docs/architecture/decisions/0009-message-notification-recipient-timing.md).

### Article persistence contract

Author profiles are stored with shared account-level avatar/website fields and per-locale display name/bio translations. User discovery supports localized display-name/ID search, following/follower lists, follower/following counts, and viewer-specific follow state. Follow and unfollow mutations derive the follower from JWT identity; a newly created follow writes an idempotent relationship and a durable `user.followed` notification in the same transaction; `updateMyProfile` derives the profile owner from the verified JWT. Published article results expose a nullable localized `author` profile when the owner has configured that locale. Articles are stored independently of the legacy MongoDB backend. Each article has one unique slug, author identity derived from verified JWT `sub`, draft/published state, and translated content rows keyed by `zh-TW` or `en`. Public list/detail queries return published content only; `myArticles` includes the authenticated owner's drafts. Article bodies are stored as validated JSON content blocks (`paragraph`, `heading`, `quote`, `list`, `image`, `code`) with a persisted `contentBlocksVersion`. Version 0 is the backward-compatible plain-text contract. Version 1 adds optional `inlines` arrays to text blocks and `itemInlines` arrays to list blocks; each run is `{ text, marks?, href? }`, marks are unique values from `bold`, `italic`, `underline`, `strikethrough`, and `code`, and concatenated run text must exactly equal the block/list-item plain-text fallback. Link URLs are limited to valid HTTP(S) URLs without credentials or site-root-relative paths; protocol-relative URLs, executable schemes, arbitrary HTML and unsupported node properties are rejected. A document is limited to 200 blocks, 1,000 inline runs per text/list-item entry, 50,000 characters per code block and 1,000,000 serialized characters. `contentBlocks` is returned as a JSON array by REST. Create/update operations enforce author ownership, reject duplicate slugs, and validate body shape before persistence. Category/tag records and their localized labels are persisted separately from articles. `createTag(name, locale)` supports user-created Unicode hashtags (including Traditional Chinese), strips a leading `#`, normalizes full-width/case variants, generates a stable collision-resistant slug, and reuses the same global tag across users instead of giving each user a private tag. Tag reuse and article association are open to any authenticated author; tag labels are not overwritten by later duplicate creates. The legacy `createTaxonomy(kind: "category", ...)` category path remains creator-scoped.  article-to-taxonomy links are replaceable transactionally during article creation/update, public taxonomy queries filter to published articles in the requested locale, and default-language labels are used as a display fallback. Taxonomy edits and deletion are limited to the creating user pending role-aware administrative policy. Authenticated `likedArticles` returns only the viewer's liked, published articles that have the requested translation. `relatedArticles` ranks other published articles in the requested locale by shared category/tag links, then same author and recency. `setArticleLike` is a retry-safe, idempotent like/unlike operation; `toggleArticleLike` remains available for compatibility. A newly created like writes a durable `article.liked` notification for the author in the same transaction, except when the author likes their own article. New comments notify the article author, and replies notify the parent comment author; the comment and its notifications commit atomically. Article likes are unique per user and article; their toggle operation locks the published article row to serialize concurrent toggles. Comment threads are stored as a parent-child relation with cascading reply deletion; public reads expose only published articles in the requested locale, and comments can only be deleted by their author.

## Client address behind a proxy (ADR 0027)

Every per-IP decision in the API — write rate-limit buckets, `login` /
`register` / `refresh` attempts and anonymous article-view dedupe — uses the TCP
peer by default. An arbitrary forwarding header must never choose its own bucket.

**Web BFF deployment:** configure the same separate `BFF_CLIENT_ADDRESS_SECRET`
on Web and API, and keep API `TRUSTED_PROXY_HOPS=0`. The Web resolves socket and
explicitly named proxy provenance and signs each upstream request. The API uses
that address only after bounded proof verification; absent/bad proofs fall back
to the socket, never legacy XFF. Keys must be 32–512 non-whitespace ASCII
characters; use at least 32 random bytes encoded as hex, not the JWT key. Web
`WEB_TRUSTED_PROXY_HOPS` defaults to 0; nonzero requires a bounded
`WEB_TRUSTED_PROXY_PEERS` IP/CIDR list covering the observed and intermediate
proxies. See [deployment examples](../../docs/operations/portable-stack.md#visitor-address-provenance).

The positional policy below is retained **only with the bridge disabled**.
Nonzero API hops together with a bridge key fail startup.

On a deployment with a reverse proxy, a platform router or a container ingress in
front of the API, the socket peer **is** that proxy: every visitor then shares one
bucket, so the per-IP limits silently become a global cap. Say how many proxies
are in front of the API instead of trusting the header wholesale:

| Variable | Default | Bounds | Meaning |
| --- | --- | --- | --- |
| `TRUSTED_PROXY_HOPS` | `0` | 0–5 | Legacy direct-API mode only: the number of reviewed, non-bypassable appending proxies; `1` for one ingress, `2` for a CDN plus ingress |

The address is read that many entries from the **right** of the chain, which is the
one the outermost trusted proxy appended; anything a client writes to the left of
it cannot move that position. A chain shorter than the configured number of hops
is not trusted and falls back to the peer, and an invalid value refuses to start
the process. See [ADR 0027](../../docs/architecture/decisions/0027-client-address-behind-a-proxy.md).

## Integration tests

Use a disposable PostgreSQL database only:

```sh
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/no_wave_test pnpm --filter @no-wave/api test:integration
```

PostgreSQL tests skip when `TEST_DATABASE_URL` is unset; SQLite contract tests still run. Never set it to a production URL. Use a database dedicated to this test run: tests apply migrations, create/remove test records, claim from the whole outbox, and exercise bounded cleanup of expired authentication state. Test files run serially because they share the database; individual contracts still exercise concurrency.

## Security policy helpers

- `requireAuthenticatedActor(context)` accepts identity only from the server-verified `context.user.id`.
- `resolveMessageSender(context)` returns that authenticated actor; client input such as `senderId` is deliberately ignored.
- `assertResourceOwner(actorId, ownerId)` fails closed when ownership cannot be established.
- `assertConversationParticipant(actorId, participantIds)` fails closed for missing or non-member participant lists.
- `AuthorizationError` distinguishes `UNAUTHENTICATED` from `FORBIDDEN`.

These helpers do not replace resource-level database checks in each resolver. See `docs/architecture/postgres-migration-plan.md` for persistence and optional data-import boundaries, `docs/architecture/decisions/0005-clean-architecture-and-replication.md` for multi-provider and failover tradeoffs, and `docs/architecture/persistence-adapter-contract.md` for the shared adapter acceptance contract.


## Authentication and access-token policy

The standalone API issues self-hosted access/refresh credentials as well as verifying compatible independently issued JWTs. It uses salted scrypt passwords, one-time refresh rotation and durable session-family revocation; authentication bodies are limited to 4 KiB. The initial registration flow does **not** verify email, implement account recovery or define browser-safe token storage, so it is not a production-ready account system. See the complete [authentication contract](../../docs/architecture/api-authentication.md) for API requests, TTLs, throttling, unverified-email and enumeration risks, missing controls, and deployment/rollback constraints.

The verifier pins `HS256`, private type `application/vnd.no-wave.access+jwt`, issuer/audience, `iat`/`exp`, `sub` and `jti`; its default maximum access lifetime is 15 minutes. It is not an OAuth/OIDC or RFC 9068 implementation. The API never trusts client identity headers or actor IDs and fails closed when revocation cannot be checked. Never commit or log passwords, bearer/refresh credentials, cookies or signing secrets.

## REST transport

The API exposes a versioned REST business contract under `/api/v1`. REST handlers call the shared application-service facade and do not access PostgreSQL directly. All REST JSON responses use `Cache-Control: no-store`. Private endpoints derive the acting user exclusively from a verified bearer JWT, reject revoked sessions and never accept client-supplied actor/owner IDs.

`GET /api/v1/openapi.json` serves the machine-readable contract for this surface — an OpenAPI 3.1 document generated from the same route table the dispatcher matches against (50 paths, 65 operations, including which operations answer anonymously and which need a session). The checked-in copy is `docs/api/openapi.json`; `pnpm openapi:check` compares it byte-for-byte with the generated document and the root test list runs it, and `pnpm openapi:write` refreshes it after an intentional change. A route added without an operation fails the API at start-up rather than leaving the published contract incomplete. What the document does and does not claim, plus a "register → publish → read" journey over `curl`, is in [docs/api/openapi.md](../../docs/api/openapi.md).


### Public read routes

- `GET /api/v1/health` — liveness response, independent of persistence.
- `GET /api/v1/me` — authenticated current-user identity (`{ id }`).
- `GET /api/v1/me/profile?locale=zh-CN` — current user profile; requires authentication.
- `GET /api/v1/users?query=&locale=zh-CN&limit=20` — user search; accepts an optional valid JWT for viewer-specific follow state.
- `GET /api/v1/users/:userId/followers?locale=zh-CN&limit=50` and `GET /api/v1/users/:userId/following?locale=zh-CN&limit=50` — relationship lists with complete AuthorProfile records.
- `PUT /api/v1/users/:userId/role` — assign the `editor` or `member` role to another account. Editor-only; see "Editorial roles" below.
- `GET /api/v1/featured` — the editorial shelf (read).
- `GET /api/v1/me/liked-articles?locale=zh-CN&limit=50` — authenticated liked-article list.
- `GET /api/v1/articles?locale=zh-CN&query=&sort=latest&limit=20&offset=0` — published article search and pagination.
  `sort=popular` ranks by like count over the work's whole life — the tab is "most saved", not "trending this month", so a work that collected its saves two years ago still outranks one published yesterday (ADR 0016, decision 5). Ties fall back to publication date, and the ordering composes with `query` and the author filter instead of replacing them. An unknown `sort` is a `400 BAD_INPUT`.
- `GET /api/v1/articles/:slug?locale=zh-CN` — one published article, or `404 NOT_FOUND`.
- `GET /api/v1/articles/:slug/related?locale=zh-CN&limit=6` — related published articles.
- `GET /api/v1/articles/:slug/like?locale=zh-CN` — like count and optional viewer liked state.
- `GET /api/v1/authors/:userId?locale=zh-CN` — public author profile addressed by stable `userId`.
- `GET /api/v1/authors/:userId/articles?locale=zh-CN&query=&sort=latest&limit=20&offset=0` — published articles by that author, filtered before pagination and ordered with the same `sort` choices.
- `GET /api/v1/categories?locale=zh-CN&query=&limit=100&offset=0` and `GET /api/v1/categories/:slug?locale=zh-CN` — category discovery and detail.
- `GET /api/v1/categories/:slug/articles?locale=zh-CN&limit=20&offset=0` — published articles in a category.
- `GET /api/v1/tags?locale=zh-CN&query=&limit=100&offset=0` and `GET /api/v1/tags/:slug?locale=zh-CN` — hashtag discovery and detail.
- `GET /api/v1/tags/:slug/articles?locale=zh-CN&limit=20&offset=0` — published articles associated with a hashtag.
- `GET /api/v1/conversations?limit=50` — authenticated participant-scoped conversation list with last activity, unread count and last-message summary.
- `GET /api/v1/conversations/:conversationId/messages?limit=100&before=:messageId` — authenticated message history; preserves the latest-window/oldest-first ordering and same-conversation cursor validation.
- `GET /api/v1/me/notifications?limit=50` and `GET /api/v1/me/notifications/unread-count` — authenticated notification inbox and unread count.
- `GET /api/v1/articles/:slug/comments?locale=zh-CN&limit=50` — public comment tree for a published article.

### Authenticated article, profile and community routes

All routes below require a valid, non-revoked bearer JWT, except for public comment listing. JSON write bodies require `Content-Type: application/json` and are limited to 2 MiB. Unsupported body fields are rejected.

- `GET /api/v1/me/articles?locale=zh-CN&limit=50` — the signed-in user's own articles, including drafts.
- `GET /api/v1/me/feed?locale=zh-CN&limit=20&offset=0` — the following feed: published work by the accounts the actor follows, newest first across all followed authors. Drafts, unfollowed authors and locales without a translation are excluded; following nobody returns an empty list, not the public feed. Pagination is bounded like every other article list (`limit` 1–100, `offset` 0–100000).
- `POST /api/v1/articles/:slug/comments` — create a comment or reply. Legacy requests keep `content` plain text (version 0); alternatively send exactly one of `contentBlocks` or write-only serialized Lexical `editorState` (version 1). Version 1 permits paragraph-only blocks with bold, italic, underline, strikethrough, inline code and safe HTTP(S) or site-root-relative links; images, headings, lists, code blocks and unsupported Lexical metadata are rejected. The server derives the author from JWT, and the plain-text `content` fallback must match the versioned blocks exactly.
- `POST /api/v1/articles` — create an article. Accepts an optional `Idempotency-Key` header (1–300 trimmed characters): a retry with the same key and the same request returns the work the first attempt published rather than a second copy under a uniquified slug, and reusing the key with a different work returns `409 IDEMPOTENCY_CONFLICT`. The authoring desk mints one key per create intent and reuses it while the payload is unchanged, so a retry after a timeout returns the work instead of a second copy; the header stays optional for direct API clients, which simply have no replay protection without it. Body fields: `slug`, `title`, optional `summary`, `locale` (`zh-CN`, `zh-TW`, or `en`), exactly one of `contentBlocks` (application JSON array) or write-only `editorState` (serialized Lexical state), optional `contentBlocksVersion` (`0` by default for `contentBlocks`; `1` for rich text or any `editorState` ingress), `publish`, `workType`, `categoryIds` and `tagIds`. `workType` must be one of three types (ADR 0054): `novel` (小说, all prose fiction, short stories and serials included), `poetry` (诗歌) or `other` (其他文体); any other value answers `400 BAD_USER_INPUT`, and the database refuses the six folded types (`short_story`, `serial`, `essay`, `criticism`, `literary_criticism`, `nonfiction`) on its own. The author is derived from JWT identity; storage and responses use application-owned blocks, never raw Lexical JSON.
- `PUT /api/v1/articles/:articleId` — update an article; the actor is derived from JWT and ownership is enforced in the application/persistence layer. Uses the same fields as create, and requires boolean `publish`.
- `PUT /api/v1/me/profile` — update the current user's profile using `displayName`, optional `bio`, `avatarUrl`, `websiteUrl` and optional `locale`. The profile owner is derived from JWT identity.
- `POST /api/v1/users/:userId/follow` and `DELETE /api/v1/users/:userId/follow` — idempotently follow or unfollow the target stable user ID. The returned profile includes the complete AuthorProfile data contract, including counts, timestamps, avatar/website, locale and viewer-specific follow state.
- `GET /api/v1/featured?locale=zh-CN&limit=20&offset=0` — the editorial shelf: published works in the order the editors chose. Public; `limit` is 1–100 and defaults to 20.
- `PUT /api/v1/featured` — replace the whole shelf. The body is exactly `{ "articleIds": ["<uuid>", ...] }`, in the order they should appear, at most 20 ids, no duplicates. It must be sent by an editor (`401` anonymous, `403` otherwise); every id must be a published work (`400` if any is not, and nothing changes). An empty array clears the shelf and is a legitimate answer, not an error. The response is the shelf as it is now stored.
- `PUT /api/v1/users/:userId/role` — assign a role to another account. The body is exactly `{ "role": "editor" | "member" }`; unsupported fields or values are a `400 BAD_INPUT`. The caller must already be an editor (`403 FORBIDDEN` otherwise), and **nobody may change their own role** (`400 BAD_INPUT`) — a single-editor instance whose editor demotes itself has no way back in. A user ID with no profile is a `404 NOT_FOUND`. The response is the updated AuthorProfile, whose `role` field is how a client learns whether to show editorial controls; no separate endpoint asks.
- `PUT /api/v1/me/email` — move the signed-in account to another address with `{"password": "...", "email": "..."}`. The current password is required: whoever controls the address controls the account's recovery, so a session on its own must not be able to move it. The address is trimmed and lowercased, must be unique, and is then **unverified** — what was on file was proof of the old one. Nothing is gated on verification and no mail is sent, so this works while mail is off; ask for a verification mail separately with `POST /api/v1/me/email-verification`. No session is revoked: the devices already signed in are still the owner's. `200 {"data":{"ok":true,"email":"...","emailVerifiedAt":null}}`; `409` when the address belongs to another account; `400` for a malformed address or a body that is not exactly these two fields; `401` for a wrong password or a missing session. Asking for the address the account already has is not a change: it answers `200` with the current verification state and rewrites nothing.
- `PUT /api/v1/me/password` — change the password of the signed-in account with `{"currentPassword": "...", "newPassword": "..."}`. The current password is required as well, so a stolen session on its own can neither take the account over nor lock the owner out, and the new one is held to registration rules (12–128 characters). Every **other** session of the account is revoked and the one making the request is spared, so the answer `{"data":{"ok":true,"revokedSessions":N}}` says how many devices were signed out and this one was not. `400` for a weak new password or a body that is not exactly these two fields; `401` for a wrong current password or a missing session. Unlike recovery through the mail, this path needs no mail at all.
- `DELETE /api/v1/me/session` — revoke the self-hosted session family associated with the verified access token; for external JWTs revoke only the presented `jti`.
- `POST /api/v1/tags` — create or reuse a normalized hashtag; the actor is derived from JWT.
- `POST /api/v1/taxonomies` and `DELETE /api/v1/taxonomies/:taxonomyId` — create or delete a localized category or tag. **A category is editorial (ADR 0016): only an editor may create one, translate one, or delete one (`403 FORBIDDEN` otherwise), and any editor may do so to a category somebody else created, because the public taxonomy is maintained as a group.** A tag is the author's own words: any authenticated account may create one, and only its creator may delete it.
- `POST /api/v1/conversations` — create a conversation with the authenticated actor plus submitted participants. Requires an `Idempotency-Key` header (1–300 trimmed characters): a retry reopens the conversation the first attempt created instead of leaving a second conversation that quietly stops being answered, and reusing the key with different participants returns `409 IDEMPOTENCY_CONFLICT`.
- `POST /api/v1/conversations/:conversationId/messages` — send a message with a required `Idempotency-Key` header and JSON body `{"body":"..."}`. The sender is JWT-derived; persistence commits the message and transactional outbox intent together.
- `GET /api/v1/conversations/:conversationId` — one conversation as one of its members sees it (participants, last activity, unread count, last message). A conversation the caller is not an active member of is `404 NOT_FOUND`, because membership is the only way to learn that it exists.
- `PATCH /api/v1/conversations/:conversationId/participants` — manage participants under the existing creator/member rules and return the complete Conversation.
- `PUT /api/v1/conversations/:conversationId/read` and `DELETE /api/v1/conversations/:conversationId` — update the current participant's read state or delete a conversation under creator/member rules.
- `PUT /api/v1/me/notifications/:notificationId/read` and `POST /api/v1/me/notifications/read-all` — recipient-scoped single/batch read-state updates; batch response is the changed-row count.
- `PUT /api/v1/articles/:slug/like?locale=zh-CN` — set an explicit like state with JSON body `{"liked": true}` or `{"liked": false}`. This is retry-safe state setting rather than a toggle.
- `POST /api/v1/articles/:slug/comments?locale=zh-CN` — create a comment or reply with `{"content": "...", "parentCommentId": null}`; replies must reference a comment on the same article. Supplying an optional `Idempotency-Key` (1–300 trimmed characters) makes a retry with the same normalized request return the same persisted comment and avoids duplicate comment notifications; reusing the key with a different request returns `409 IDEMPOTENCY_CONFLICT`. Only a SHA-256 key digest is stored, not the raw header. The full contract — which routes require a key, how digests and fingerprints are computed, and what a replay returns — is in [docs/architecture/rest-idempotency.md](../../docs/architecture/rest-idempotency.md).
- `DELETE /api/v1/comments/:commentId` — delete the current user's own comment. Returns `{"data":{"deleted":true}}` when deleted; the domain layer enforces ownership.

### Media addresses and the application-relative `src`

- `POST /api/v1/me/media` answers with `src: /api/media/<id>` — the **application** path, not this API's versioned one. It is deliberately the address a content body keeps: the Web app serves `/api/media/<id>` from its own origin and relays to `/api/v1/media/<id>`.
- The API therefore answers `GET /api/media/<id>` as well. It is an alias, not a second implementation: the request is rewritten to `/api/v1/media/<id>` before route resolution, so it goes through the same handler, the same `405` allow-list and the same immutable cache headers. A client that talks to the API directly can use the address in a content body as it stands.
- **Do not change the shape of `src`.** The authoring editor only accepts `/api/media/<uuid>`, and every body already saved carries that form.
- Uploaded assets are immutable (ETag plus a one-year immutable cache policy), there is no delete or replace endpoint, and each upload is a new id. An upload that no body ever references is an orphan; reclaiming those is an operational follow-up, not an endpoint.

### Path parameters: which identifier each method takes

One path slot can carry different identifiers per method, and the parameter names in the route table say which:

| Path | Methods | The slot is |
| --- | --- | --- |
| `/api/v1/articles/:article` | `GET` | the slug (`[a-z0-9]+(-[a-z0-9]+)*`) |
| `/api/v1/articles/:article` | `PUT`, `DELETE` | the article id |
| `/api/v1/articles/:id/restore` | `POST` | the article id |
| `/api/v1/articles/:slug/like`, `/comments`, `/related` | `GET` | the slug |
| `/api/v1/authors/:userId`, `/api/v1/users/:userId/follow`, `/followers`, `/following` | all | the user id |
| `/api/v1/users/:userId/role` | PUT | the user id |
| `/api/v1/tags/:slug`, `/api/v1/categories/:slug` | `GET` | the taxonomy slug |

Identifiers are opaque strings. A path segment is only decoded and bounded — decodable, non-empty, at most 300 characters and free of surrounding whitespace — and its **shape is not validated**: an identifier that names nothing is a `404` from the store, which is the only place that can tell.

### Validation and error behavior

Repeated query parameter names are rejected with `400 BAD_USER_INPUT` because all current REST query parameters are scalar; rejected requests close the connection when a write body may remain unread. The versioned REST API accepts locales `zh-CN` and `en` for new works, with legacy `zh-TW` kept for existing works; unsupported locales return `400 BAD_USER_INPUT` instead of silently falling back. Article responses include the complete documented article data contract, enriched with `author`, `categories`, and `tags` from the shared services. REST `contentBlocks` is a JSON array. A `query` matches the title, the summary and — block by block, never as the JSON it is stored as — the body of every published work, so a reader who remembers one line can find the story it belongs to. Search terms are limited to 200 characters. Article discovery accepts **either** an `offset` (an integer from 0 to 100000) **or** a `cursor`, never both — they are two different answers to "where does this page start", and accepting both would mean silently deciding which one wins. A cursor is `base64url("<publishedAt>|<id>")` of the **last work the reader already saw**, which the client builds itself from the page it just received (`publishedAt` is the ISO timestamp in the response, `id` the work's own). That is why the response stays a plain array with no `nextCursor`: an empty page is the end. Cursors are supported with `sort=latest` only — "most saved" is ranked by a count that changes while it is read, so a boundary drawn through it would drift under the reader. Sending both, sending a cursor the server cannot decode, or sending one with `sort=popular` is a `400 BAD_INPUT`. The advantage over an offset is the one that matters to a reader mid-scroll: a work published above them does not push the next page's contents down, so nothing is repeated and nothing is skipped. Pagination limits are integers from 1 to 100 with bounded non-negative offsets. Domain validation, ownership rules, transactions and notification-outbox behavior remain in the existing application and persistence layers. Errors are mapped to stable HTTP codes and sanitized messages.

This remains a staged migration. The article rich-text contract is application-owned and versioned; Lexical JSON and client-supplied HTML are not accepted as canonical content. The current version-1 scope includes inline marks and hyperlinks inside existing block types. A pure serialized-Lexical adapter supports paragraphs, h2–h4 headings, quotes without attribution, ordered/unordered lists, inline text/link/marks, and code. It rejects custom image nodes, quote attribution, nested lists, unsupported CSS/alignment/direction metadata, and other payload features that the application contract cannot preserve; comment rich text and approved media upload integration remain open tasks. The REST-only migration is complete. The historical parity audit records the previous GraphQL operation inventory and the intentional move from a non-idempotent like toggle to explicit `PUT liked` state-setting semantics. Taxonomy, conversation/message and notification routes reuse the existing persistence authorization, cursor, idempotency and outbox behavior. Request-level REST tests and the full CI gate now validate the supported contract.



## Editorial roles (ADR 0016)

Categories and the featured shelf are editorial: only an editor may shape them. Two values exist,
stored in `user_profiles.role`: `member` (the default for every account, including every account
created before the column existed) and `editor`.

The column is the source of truth, because a role is account state — it has to survive a redeploy, be
visible to the client through the profile it already fetches, and be auditable.

`EDITOR_USER_IDS` (comma-separated user IDs) is honoured **in addition to** the column. It exists for
bootstrapping: an empty database has no editor, and only an editor may write the column, so without an
outside way in the role system would be a lock with the key on the wrong side. It is also the way back
in if the last editor account is ever lost. Changing it needs a redeploy; changing the column does not.

There is deliberately no `admin`. Moderation and reporting are issue #72 and get their own design —
this column is too small to grow into one, on purpose.


## The featured shelf (ADR 0016)

The shelf is a table (`featured_articles`), not a column on the article and not a category. A category
is a set — an article is in one or it is not — while the shelf is an **ordered list**, and order is
the whole point: 20 works in the sequence an editor chose.

Its primary key is `article_id`, so a work can hold at most one slot and a double click cannot
produce two rows that later need reconciling. It cascades on a hard delete. A soft-deleted work keeps
its row but stops being listed, because the reader-facing query joins `published`; when its author
publishes it again it returns to the slot the editor gave it. Restoring puts a work back in the
drafts, not back on the front page, so a restored work stays off the shelf until it is published.

The write replaces the list whole rather than moving one item: two editors rearranging different
works are indistinguishable from one editor rearranging three, and a whole-list `PUT` is idempotent,
leaves no gaps in the positions, and cannot leave the shelf half-applied. The cost is a request that
carries the ids, which is why the ceiling is 20 and why the check runs shape-first (array, UUIDs, no
duplicates, at most 20) and then published-first (any unpublished id refuses the whole batch instead
of quietly dropping it).

Editors arrange it from `/admin/featured` in both web apps. The page asks `GET /api/authoring/session`
whether the account may curate and renders no controls at all when the answer is no, so an account
without the role never sees buttons that would only answer `403`.


## Cross-provider live-migration boundary

The product direction is SQLite-first while retaining PostgreSQL and adding MongoDB as an adapter. Online migration/cutover is a separate capability, not something that happens by changing `DATABASE_PROVIDER`: the source must remain the single write authority while a consistent snapshot and ordered change stream are applied idempotently to the target, validated to a watermark, then fenced and switched. Reverse replication/rollback, delete tombstones, schema versions, lag monitoring and split-brain prevention must be tested before advertising live switching. This change enables the SQLite runtime and provider-specific migrations; it does not yet implement cross-engine replication or the MongoDB adapter.

