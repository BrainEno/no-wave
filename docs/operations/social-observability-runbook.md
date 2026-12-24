# Social, Messaging & Comments Observability Runbook

Status: active

This runbook covers the Prometheus metrics, executable alert rules, and triage procedures for No Wave's direct messaging, mutual-follow social graph, and article comment subsystems.

## 1. Metrics Exported on `/metrics`

Requires `API_METRICS_ENABLED=true`. All metrics are strictly low-cardinality and PII-free (no `actor_id`, `user_id`, `conversation_id`, `message_id`, or `slug` labels):

- **Direct Messaging**
  - `no_wave_messaging_conversations_created_total`
  - `no_wave_messaging_messages_sent_total{kind="standard"|"reply"}`
  - `no_wave_messaging_messages_revoked_total`
  - `no_wave_messaging_read_marks_total`
  - `no_wave_messaging_errors_total`
- **Social Follow Graph**
  - `no_wave_social_follows_total{action="follow"|"unfollow"}`
  - `no_wave_social_graph_queries_total`
  - `no_wave_social_graph_errors_total`
- **Article Comments**
  - `no_wave_comments_mutations_total{action="create"|"reply"|"edit"|"delete"}`
  - `no_wave_comments_errors_total`

## 2. Executable Alert Rules & Thresholds

Defined in `scripts/ops/alert-rules.ts` and verified continuously by `scripts/ops/alert-drill-runner.ts` (scenario `social-messaging-and-comment-degradation`):

| Rule ID | Severity | Trigger Condition | Hysteresis |
| --- | --- | --- | --- |
| `social_messaging_error_rate` | `ticket` | Messaging error rate >= 5% (min 10 ops) | 2 samples fire / 2 samples resolve |
| `social_graph_error_spike` | `ticket` | Social graph errors >= 5 in window | 2 samples fire / 2 samples resolve |
| `social_comment_error_rate` | `ticket` | Comment mutation error rate >= 5% (min 10 ops) | 2 samples fire / 2 samples resolve |

## 3. Triage & Verification Steps

1. Run the deterministic alert drill suite:
   ```bash
   node --test scripts/ops/alert-drill-runner.test.ts scripts/ops/social-alert-rules.test.ts
   ```
2. Verify live `/metrics` cardinality and counter increments:
   ```bash
   node --test apps/api/src/server-social-observability.test.ts
   ```
3. Inspect structured API logs filtered by `route` (`conversations`, `conversations.messages`, `users.follow`, `me.following`, `me.followers`, `articles.comments`, `comments.item`) to isolate storage latency, rate-limit bursts, or write-actor rejections without exposing user payloads.
