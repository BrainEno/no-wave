# API observability

Status: active

## Structured request logs

The API writes one JSON object per completed HTTP request to stdout, or stderr for warning/error results. Each event includes a server-generated `requestId`, a validated W3C `traceparent` trace ID (or a generated fallback), a bounded route label, normalized method, HTTP status, elapsed milliseconds and a level. The response returns the generated ID in `X-Request-Id`.

The `route` label is the **matched route id** from the route table (`articles.item`, `me.notifications.read-all`, `imports.notion`, …) — never the URL, never a slug or an id from the path. A request that matched no route keeps the generic `/api/v1/*`, because there is nothing to name. This is what makes a terminal readable: "one endpoint is being hammered" and "the API is being hammered" are different facts, and the label is the only place the difference can appear. `405` also names the route it refused.

**Successful liveness and readiness probes are counted but not logged.** `/health`, `/ready` and `GET /api/v1/health` are timers, not readers: a host probing every second would otherwise be the loudest line in the output, and a client stuck in a loop would bury every line that matters. They stay in the metrics (count and latency are the point) and a **failing** probe is still logged, because that is the one an operator has to see.

**A client in a loop is reported once.** When one route completes 200 requests inside a second, the API writes a single `http_request_flood` warning (`level: warn`, `route`, `requestsPerSecond`) and then stays quiet about that route for 30 seconds. Nothing is refused — every one of those requests was answered correctly — but the line says plainly where the traffic is coming from, which is the question a scrolling terminal cannot answer.

The log schema is intentionally allowlisted. It does **not** include the raw request URL, query parameters, remote IP, cookies, authorization headers, request/response bodies or actor/user IDs. Unexpected handler failures return a sanitized 500 response and log `rest_unhandled_error` with the error class plus a message that has been through `redactDiagnostic` (`apps/api/src/infrastructure/log-redaction.ts`): DSN userinfo, `password=`/`token:`-style pairs and the values of the secrets this process reads from its environment are masked, the text is flattened to one line, and it is capped at 200 characters. The startup failure line (`api_startup_failed`) is redacted the same way, because a driver that was handed a malformed DSN can quote it back and the DSN contains its password.

Both lines exist on purpose: "the access log says 500 and nothing else" is not diagnosable, and a stale schema (`relation "featured_articles" does not exist`) is worth one line. Never log an arbitrary request object, a full stack, or an unredacted exception message.

## Liveness and readiness

`GET`/`HEAD /health` is liveness only. `/ready` additionally checks persistence
health (`true`), JWT configuration and notification backlog availability/age;
query strings do not change either route. It returns 200 only when all are ready,
otherwise 503 with `persistence`, `auth` and a `notifications` summary. Default
oldest-pending threshold is 120 seconds; dead letters are separate. Dependency
reads are coalesced (one in flight per dependency), waited at most 500 ms and
cached one second by default. A stuck read cannot launch a query storm or hide a
liveness response. Late results do not grant readiness or replace the last trusted
sample; a new timely attempt must recover it. The owned query stays single-flight
after timeout. Closing readiness releases pending probe responses and cancels
not-yet-entered driver reads. Responses are `no-store`, with no configuration values,
identities, payloads or database errors. Mail/media remain optional.

API request/header/keep-alive defaults are explicitly 60/15/5 seconds, with a
receive-timeout sweep no longer than one second. The three budgets are
configurable, and a value outside its range is refused at start-up rather than
clamped: `API_REQUEST_TIMEOUT_MS` (default 60000, 100–600000),
`API_HEADERS_TIMEOUT_MS` (default 15000, 100–120000, never above the request
timeout) and `API_KEEP_ALIVE_TIMEOUT_MS` (default 5000, 100–30000). Shutdown has
one absolute
8-second budget including a reserved 2-second resource close. Slow clients are
forcibly detached at the drain deadline and reported as `forced`, not silently
called graceful. Failed/timed-out resource cleanup exits nonzero. Signal
handling also covers provider acquisition before listen. Bootstrap has its own
`SERVICE_STARTUP_TIMEOUT_MS` (default 30000, range 100–120000); expiry requests the
same bounded stop and exits nonzero even if a pool arrives during cleanup.
The timer is cancelled after listen or before requested shutdown. See
[ADR 0040](../architecture/decisions/0040-notification-service-operations.md).

The standalone API also validates `AUTH_JWT_SECRET` (at least 32 UTF-8 bytes),
`AUTH_JWT_ISSUER`, `AUTH_JWT_AUDIENCE`, and optional
`AUTH_JWT_MAX_TTL_SECONDS` before opening the database or listening. Invalid
configuration exits nonzero with a redacted startup log naming the field. For an
embedded server, invalid configuration is reported by `/ready`; authenticated
requests that encounter it receive a sanitized `503`, not a `500`.

`api_readiness_inflight_reads` and
`api_readiness_oldest_inflight_read_seconds` distinguish a hung owned query from
an idle healthy dependency. Timeouts count as dependency failures once per read,
while `api_readiness_probe_timeouts_total` counts waiting HTTP probes. The two
readiness budgets are configurable: `API_READINESS_TIMEOUT_MS` (default 500, range
10–5000) bounds one dependency read, and `API_READINESS_CACHE_MS` (default 1000,
range 0–30000) bounds how long a sample is reused before a new one is taken.

## Prometheus metrics

Enable API metrics explicitly with `API_METRICS_ENABLED=true`, then scrape `GET /metrics` from a trusted monitoring network. The endpoint is disabled by default and returns 404 otherwise. When enabled, the response is plain-text Prometheus exposition format and marked `Cache-Control: no-store`.

Current in-process metrics:

- `api_process_instance_info{instance}`: opaque exporter lifetime UUID; a replacement starts a new counter baseline, not a host/user identity.
- `api_persistence_available`: independent timely persistence health, not inferred from combined readiness.
- `api_readiness_available`, `api_notification_backlog_available`: readiness and dependency availability (zero is not proof of an empty queue).
- `api_notification_pending_events`, `api_notification_dead_letter_events`, `api_notification_oldest_pending_age_seconds`, `api_notification_backlog_sample_timestamp_seconds`, `api_notification_backlog_max_age_seconds`: last-good backlog and configured threshold.
- `api_readiness_dependency_reads_total`, `api_readiness_dependency_failures_total`, `api_readiness_probe_timeouts_total`: bounded probe/coalescing outcomes.

- `api_http_requests_total{method,route,status}`: completed request counter.
- `api_http_request_duration_ms_{bucket,sum,count}`: HTTP duration histogram in milliseconds.
- `api_http_active_requests`: currently active requests.
- `api_http_auth_failures_total{method,status}`: API responses with status 401 or 403.
- `api_persistence_operations_total{operation,outcome}`: persistence-port operation count, separated into success/error.
- `api_persistence_operation_duration_ms_{bucket,sum,count}`: persistence-port operation wall-clock duration in milliseconds.
- `api_identity_mail_deliveries_total{purpose,outcome}` and `api_identity_mail_delivery_duration_ms_{bucket,sum,count}`: request-side identity-mail observations in the API (notably `skipped` when `MAIL_ENABLED` is off). **The API does not submit SMTP.** The notification worker exposes the same metric family for actual `sent` / `failed` / `skipped` delivery outcomes; scrape the worker exporter for mail delivery monitoring.
- `api_background_task_failures_total{task}`: cleanup and notice work that failed — `identity-prune`, `tombstone-purge`, `tombstone-notifications`, `moderation-purge`, `account-lifecycle-purge` (see [scheduled maintenance](scheduled-maintenance.md)). The label is a closed set; an unrecognised task collapses to `other`. The error class is in the accompanying log line, not in a label.

The notification worker is a separate process. Enable its dedicated Prometheus listener with `OUTBOX_METRICS_PORT=9100`; `OUTBOX_METRICS_HOST` defaults to `127.0.0.1` and should only be changed to a reachable interface when the scrape network is restricted. The optional endpoint exposes:

- `api_outbox_events_claimed_total`, `api_outbox_events_delivered_total`, `api_outbox_events_failed_total`: delivery results.
- `api_outbox_pending_events`, `api_outbox_oldest_pending_age_seconds`: nonterminal backlog depth and age (including delayed retries and live leases), sampled every `OUTBOX_METRICS_REFRESH_INTERVAL_MS` milliseconds (default 5000).
- `api_outbox_dead_letter_events`: durable quarantined rows excluded from pending depth and age. Alert when this is nonzero; inspect the cause before approving a replay. A successful sample replaces both gauges together; a failed read preserves both last-known values.
- `api_outbox_batch_duration_ms_{bucket,sum,count}`, `api_outbox_batch_failures_total`, `api_outbox_backlog_read_failures_total`: worker duration and observability/dispatch failures.
- `api_identity_mail_deliveries_total{purpose,outcome}` and `api_identity_mail_delivery_duration_ms_{bucket,sum,count}`: actual worker/drain delivery outcomes and duration. These in-memory series reset on worker restart; scrape each worker separately. The API's same-named family contains request-side observations only and must not be used as evidence of SMTP delivery.
- `api_account_lifecycle_receipts_total{outcome}` and `api_account_lifecycle_receipt_duration_ms_{bucket,sum,count}`: deactivation-receipt delivery outcomes and duration ([ADR 0071](../architecture/decisions/0071-account-lifecycle-receipt-and-audit.md)). A receipt that was already delivered is counted as `skipped`, never as a second `sent`: the outbox delivers at least once, and the letter in the inbox is the fact. The counter is not evidence that *this* account was told — the audit row is (`receipt.status`), and the counter only says how the worker's attempts ended.

The worker additionally reports `notification_worker_backlog_available`, sample age/timestamp, monotonic current pending age and a freshness budget. Sampling is nonblocking/single-flight with a default 500 ms reporting deadline; late or invalid results cannot replace the last trusted counts. Scrapes never start a database query.

The worker metrics listener is disabled unless a nonzero port is configured. For container or remote scraping, set `OUTBOX_METRICS_HOST` deliberately and enforce a private network policy; the listener has no authentication and must not be exposed to the public Internet.

Labels intentionally use a small fixed set (HTTP methods and route ids from the route table, plus `/health`, `/ready`, `/metrics` and `/not_found`). Resource IDs, query values, users, IP addresses and exception text never become metric labels; the transport assigns the route id once, validated against the id shape, so neither a handler nor a URL can invent a series. Persistence timing measures complete application persistence-port calls (including adapter logic), not individual SQL statements.

Metrics are in-memory, process-local counters; a restart resets them. Scrape and aggregate every API instance separately. Do not expose `/metrics` publicly: restrict it with the deployment network or trusted reverse-proxy/ingress policy. The endpoint does not reveal identities or payloads, but traffic and operation rates are operational information.

## Alerting on account mail

Recovery can fail while every HTTP metric looks healthy: `POST
/api/v1/auth/forgot-password` answers `202` for known and unknown addresses after
committing the token/outbox transaction, without waiting for SMTP. Monitor the
**notification worker's** `api_identity_mail_deliveries_total` counter and
`identity_mail_failed` log events, plus worker readiness, outbox backlog and dead
letters. The API exporter only observes request-side outcomes such as
`MAIL_DISABLED`; it is not the delivery source.

```promql
# No password-reset submissions over two hours; interpret only when requests are expected.
sum(increase(api_identity_mail_deliveries_total{purpose="password_reset",outcome="sent"}[2h])) == 0

# More than a fifth of the last hour's delivery attempts failed.
sum(rate(api_identity_mail_deliveries_total{outcome="failed"}[1h]))
  / clamp_min(sum(rate(api_identity_mail_deliveries_total[1h])), 1) > 0.2
```

The same family answers the deactivation receipt
([ADR 0071](../architecture/decisions/0071-account-lifecycle-receipt-and-audit.md)):
a `failed` outcome means an account was switched off and the person who owns
that mailbox was **not** told. It is not the identity-mail family — a receipt
carries no credential, so it has its own event type and its own counters.

Scrape each worker independently (the metric is process-local and resets on
restart); do not combine it with the API's same-named request-side family. Both
rules need traffic to mean anything. The repository's `mail_delivery_failures`
rule evaluates the worker's failure-counter increment over a full five-minute
window. Worker logs are emitted at `error` level with purpose, bounded error code
and error name, but never address, link, token or raw exception text.

HTTP is no longer involved in SMTP retry. The client may make one bounded retry
for a connection failure known to precede relay acceptance; durable outbox retry
then applies its exponential attempt budget and dead-letters exhausted events.
At-least-once delivery means an ambiguous relay acknowledgement followed by a
process crash can cause a duplicate mail. A `sent` outcome means the configured
mailer returned, not that the message reached an inbox. If SMTP is unconfigured,
the delivery fails with `MAIL_RELAY_NOT_CONFIGURED` and remains retryable; an
explicitly injected log-only sink is not selected by the production resolver.

## Alerting on background cleanup

The cleanup sweeps are the mirror image of account mail: no request is waiting
for them, so a purge that has been failing since Tuesday produces a perfectly
healthy-looking API and a recycle bin that keeps growing. The counter is the
signal an alert rules on, and it only exists in the API process while the sweeps
run there — a scheduled `pnpm --filter @no-wave/api maintenance` run reports its
failures in its own JSON log line instead (see
[scheduled maintenance](scheduled-maintenance.md)).

```
# A sweep has failed at least once in the last 24 hours.
sum(increase(api_background_task_failures_total{task=~".*-(prune|purge)"}[24h])) > 0
```

Each failure also writes one `background_task_failed` log record at `warn` with
`task`, `errorName` and, for the deletion notices, `failed` (how many readers
could not be told). The error **class** is all that travels: a driver message can
carry a connection string.

## 有限只读告警评估

仓库提供 `pnpm --silent --filter @no-wave/api ops:monitor`，明确配置 API / worker
目标后有限执行 `check`、离线 `inspect` / 带 freshness 的 `status`、显式 `ack` 和安全 `reconfigure`。
规则覆盖 HTTP 5xx、pending 数量/年龄、死信、独立数据库健康、邮件失败及源可用性；
缺失、过期、重启、低 HTTP 流量不能作为恢复证明。日志先持久化再输出，待交付
事件重复返回直至明确确认；不会访问业务 store、自动修复或重投。

命令不加载 `.env`，不改变 metrics 默认关闭或私网限制，也不配置外部账号。
完整阈值、退出码、文件权限、交付/恢复语义和实际演练边界见
[有限监测规程](operational-monitor.md)。这不是实际主机/生产告警资格验证。
[离线签名交接规程](alert-handoff.md)补充持久收件箱、双向签名回执、显式前缀结算和
消费；不自动发送外部 webhook/邮件，也不把接收/签名验证结果当作服务健康。

## Known boundaries

The API and worker metrics are process-local and reset when their process restarts. The API trace ID is correlation metadata only; it does not create distributed spans and there is no OpenTelemetry exporter in this change. Optional OTLP tracing can be evaluated separately once an endpoint, sampling policy, and sensitive-attribute allowlist are specified.

For a production release, configure a metrics scraper, retention, dashboards, alert thresholds, log collection, and restricted network access in the actual deployment environment. The repository does not configure external alerting services or production infrastructure automatically.

## Social and Messaging Metrics

When `API_METRICS_ENABLED=true`, `/metrics` also exports low-cardinality, PII-free counters for direct messaging, mutual-follow social graph operations, and article comments:

| Metric | Labels | Description |
| --- | --- | --- |
| `no_wave_messaging_conversations_created_total` | none | Direct-message conversations created |
| `no_wave_messaging_messages_sent_total` | `kind="standard"\|"reply"` | Messages accepted by the API |
| `no_wave_messaging_messages_revoked_total` | none | Messages withdrawn by their sender |
| `no_wave_messaging_read_marks_total` | none | Conversation read-cursor updates |
| `no_wave_messaging_errors_total` | none | Failed messaging API operations |
| `no_wave_social_follows_total` | `action="follow"\|"unfollow"` | Completed follow/unfollow mutations |
| `no_wave_social_graph_queries_total` | none | Completed follower/following graph reads |
| `no_wave_social_graph_errors_total` | none | Failed social graph operations |
| `no_wave_comments_mutations_total` | `action="create"\|"reply"\|"edit"\|"delete"` | Completed article comment mutations |
| `no_wave_comments_errors_total` | none | Failed article comment mutations |

Executable alert rules (`social_messaging_error_rate`, `social_graph_error_spike`, `social_comment_error_rate`) and deterministic drill scenario `social-messaging-and-comment-degradation` are enforced in `scripts/ops/alert-rules.ts` and `scripts/ops/alert-drill-runner.ts`.
