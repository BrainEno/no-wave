# Publishing, Editorial, Discovery & Newsletter Operations Runbook

Status: active

This runbook documents production observability, alert thresholds, and incident
response procedures for the No Wave publishing, editorial workflow, full-text
discovery, newsletter dispatch, and blind-review subsystems.

## 1. Key Prometheus Metrics

### Publishing & Archival (`apps/api/src/infrastructure/publishing-observability.ts`)
- `nowave_publishing_issue_builds_total{format,outcome}`: Tracks EPUB 3.3, Print Monograph, BibTeX, and Colophon generation outcomes.
- `nowave_publishing_epub_validation_failures_total{code}`: Non-zero values indicate OCF/OPF/XHTML conformance regressions.

### Discovery & Search (`apps/api/src/infrastructure/discovery-observability.ts`)
- `nowave_discovery_queries_total{outcome,locale}`: Bounded-cardinality counter for `ok`, `zero_results`, and `rejected` queries.
- `nowave_discovery_search_duration_ms_bucket`: Latency histogram (`10ms` to `1000ms` buckets).
- `nowave_discovery_zero_result_rate`: Ratio of zero-result searches over total searches.
- `nowave_discovery_trail_exports_total{format}`: Tracks Markdown, OPML 2.0, and JSON-LD syllabus exports.

### Newsletter & Editorial Calendar (`apps/api/src/infrastructure/newsletter-observability.ts`)
- `nowave_newsletter_delivery_events_total{kind}`: Tracks `sent`, `delivered`, `hard_bounce`, `soft_bounce`, `complaint`, `unsubscribe`.
- `nowave_newsletter_hard_bounce_rate`: Gauge; warning >= `0.02` (2%), circuit-breaker critical >= `0.05` (5%).
- `nowave_newsletter_complaint_rate`: Gauge; warning >= `0.001` (0.1%), circuit-breaker critical >= `0.003` (0.3%).
- `nowave_newsletter_circuit_breaker_trips_total`: Counter incremented whenever dispatch is halted by safety guardrails.

## 2. Incident Response Procedures

### A. Newsletter Circuit Breaker Tripped (`COMPLAINT_CIRCUIT_OPEN` or `HARD_BOUNCE_CIRCUIT_OPEN`)
1. Confirm dispatch is paused (`evaluateNewsletterDispatchGate` returns `allowed: false`).
2. Inspect recent bounces/complaints by subscriber cohort and domain.
3. Suppress all `bounced_hard` and `complained` recipients before re-enabling.
4. Verify RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post` headers are intact and SPF/DKIM/DMARC alignment passes.
5. Resume in staged batches (`maxBatchSize: 100`, `maxRecipientsPerMinute: 250`) targeting `active_core` first.

### B. High Search Zero-Result Rate (`nowave_discovery_zero_result_rate > 0.35`)
1. Check whether `rejected` queries spiked (possible abusive client or malformed facet syntax).
2. Verify CJK bigram tokenization and Latin diacritic folding are enabled on the active index.
3. Review top unindexed tags/aliases and update curated Reading Trails if a new theme emerged.

### C. EPUB 3.3 Validation Failure
1. Run `validateEpubArchive(built.archiveBytes)` on the failing issue draft.
2. Confirm `mimetype` is entry 0 with `compressionMethod === 0` and exact `application/epub+zip`.
3. Inspect any `XHTML_DISALLOWED_SCRIPT` or `MANIFEST_FILE_MISSING` findings and fix source sanitization before re-publishing.
