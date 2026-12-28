# Round 17 — Product Integration, Five-Journey Verification & Release-Candidate Hardening

Status: active
Baseline: `origin/main` @ `19ed6c52` (2026-12-28)

## 1. Architecture & Module Boundary Audit

- **Runtime vs. Test-Only Services**:
  - `apps/api/src/application/submissions-desk-service.ts` (in-memory prototype) and `apps/api/src/application/publishing-pipeline-service.ts` are referenced only by their unit tests (`submissions-desk-service.test.ts`, `publishing-pipeline-service.test.ts`) and are **not** wired into HTTP runtime. Live HTTP runtime uses durable SQLite/PostgreSQL-backed `SubmissionsRuntimeService` (`apps/api/src/application/submissions-runtime-service.ts`) and `NewsletterStudioService` (`apps/api/src/application/newsletter-studio-service.ts`). Kept intact in Round 17 to avoid unnecessary churn; marked as candidates for future cleanup once confirmed unused by external tooling.
- **API / BFF Contract Integrity**:
  - `pnpm contract:check` verified 138 Web upstream operations and 74 named API paths match `apps/api/src/transport/rest/routes.ts` with 0 drift.
  - `pnpm openapi:check` verified `docs/api/openapi.json` matches the REST route table.
  - `pnpm slices:check` verified persistence slice manifest and ownership invariants.
  - All API JSON responses enforce `Cache-Control: no-store` via `JSON_HEADERS` in `apps/api/src/transport/rest/http.ts`.
  - All private Web BFF mutations enforce exact `isSameOriginRequest(request)` CSRF checks and forward `Idempotency-Key` headers unchanged.

## 2. Configuration Classification

All 118+ environment variables remain inventoried and gate-checked by `scripts/config-inventory.test.ts` against `docs/operations/configuration-inventory.md`:

- **Production Required**: `DATABASE_URL` / `SQLITE_PATH`, `AUTH_JWT_SECRET`, `AUTH_JWT_ISSUER`, `AUTH_JWT_AUDIENCE`, `API_BASE_URL` / `PUBLIC_SITE_URL`, `BFF_CLIENT_ADDRESS_SECRET` (when behind proxy), `MEDIA_STORAGE_DIR` / object storage settings.
- **Optional Capability (Default-Off Preserved)**:
  - `MODERATION_ENABLED` (default `false`, fail-closed `503`; blocked on ADR 0026 §9 gates P1, P5–P10).
  - `NOTION_IMPORT_JOBS_ENABLED` / `NOTION_IMPORT_WORKER_ENABLED` (default `false`; requires `NOTION_IMPORT_JOB_KEY` when enabled).
  - Transactional mail provider settings (default disabled; recovery/verification routes render explicit unavailable notice when off).
  - `ADMIN_USER_IDS` / `EDITOR_USER_IDS` allowlists (evaluated per request).
- **Development & Test**: `TEST_DATABASE_URL`, `E2E_*`, local fixture fallback toggles.
- **Legacy Compatibility**: Preserved `/api/inbox/*`, `/api/articles/*`, `/api/users/*`, and `/api/feed` aliases alongside `/api/authoring/*` cookie-scoped routes in `apps/web-rr/app/routes.ts`.

## 3. Defects Found & Fixed in Round 17

| ID | Severity | Area | Finding | Fix & Regression Test |
| --- | --- | --- | --- | --- |
| R17-1 | **P1 (Security / COI)** | `apps/api/src/application/submissions-runtime-service.ts` | `recordBallot` allowed a publication editor/owner who submitted their own manuscript to cast a review ballot on it (`record.authorUserId === actor.userId && !isEditor`), bypassing the self-review COI block enforced by `assignReaders`. | Removed `&& !isEditor` so authors can never vote on their own manuscripts (`409 COI_SELF_REVIEW`). Added HTTP + SQLite regression test in `apps/api/src/server-submissions.test.ts`. |
| R17-2 | **P1 (Workflow Integrity)** | `apps/api/src/application/submissions-runtime-service.ts` | `recordDecision` only blocked `withdrawn` submissions, allowing finalized `accepted` or `declined` decisions to be silently overwritten. | Enforced `TERMINAL_STATUSES.has(record.status)` returning `409 SUBMISSION_TERMINAL`, matching `assignReaders`, `recordBallot`, and `withdrawSubmission`. Added regression test in `apps/api/src/server-submissions.test.ts`. |
| R17-3 | **P2 (Bilingual SEO & Routing)** | `apps/web-rr/app/routes/discover.tsx` | Public `/discover` and `/en/discover` used `new URL(request.url)` instead of `localeFor(url)` and omitted `canonical`, bilingual `hreflang`, and Open Graph metadata. | Preserved `PRIVATE_PAGE_HEADERS` per `http-policy.ts` (renders per-query `?q=`), switched to `localeFor(url)`, and upgraded `meta` to `metaDescriptors` with `zh-CN`/`en` alternates and Open Graph tags. Added route contract test in `apps/web-rr/test/round10-routes.test.ts`. |
| R17-4 | **P2 (Bilingual SEO & Routing)** | `apps/web-rr/app/routes/transparency.tsx` | Public `/transparency` and `/en/transparency` used `new URL(request.url)` instead of `localeFor(url)` and omitted `canonical`, `hreflang`, and Open Graph metadata. | Switched to `localeFor(url)` and upgraded `meta` to `metaDescriptors` with `zh-CN`/`en` alternates and Open Graph tags. Added test in `apps/web-rr/test/round10-routes.test.ts`. |
| R17-5 | **P2 (Locale Parity)** | `apps/web-rr/app/routes/write.submissions.tsx`, `write.newsletter.tsx` | Hardcoded `locale="zh"` instead of deriving locale from request URL via `localeFor(url)`. | Derived `locale` via `localeFor(url)` in both loaders and propagated to `meta` and workbench components. |

## 4. Five-Journey Verification Matrix

- **Journey A (Reader)**: Implemented & locally/CI verified across `e2e/engagement.spec.ts`, `e2e/reading-list.spec.ts`, `e2e/tags.spec.ts`, `e2e/authors.spec.ts`, `e2e/comment-hydration.spec.ts`, `e2e/chrome-bell.spec.ts`, `e2e/round10-publishing-and-discovery.spec.ts`, and `packages/web-http` (752/752 pass).
- **Journey B (Author)**: Implemented & locally/CI verified across `e2e/authoring.spec.ts`, `e2e/authoring-saving.spec.ts`, `e2e/editor-contract.spec.ts`, `e2e/writing-recovery.spec.ts`, `e2e/writing-editor-resilience.spec.ts`, `e2e/media-library.spec.ts`, `e2e/media-security.spec.ts`, and `apps/api` Lexical ingress/Content Contract v1 tests.
- **Journey C (Social & Messaging)**: Implemented & locally/CI verified across `e2e/messages.spec.ts`, `e2e/message-read.spec.ts`, `e2e/messaging-privacy*.spec.ts`, `e2e/messaging-safety.spec.ts`, `e2e/notification-offline-recovery.spec.ts`, and `e2e/notification-sync.spec.ts`.
- **Journey D (Submissions & Editorial Desk)**: Implemented & locally verified with real SQLite HTTP server tests (`apps/api/src/server-submissions.test.ts`, `submissions-store.integration.test.ts`), now hardened against editor self-ballot COI bypass and terminal decision overwrite, plus revision round-trip verification.
- **Journey E (Publishing & Syndication)**: Implemented & locally/CI verified across `e2e/syndication-and-creator-studio.spec.ts`, `e2e/newsletter-confirm.spec.ts`, `e2e/tag-feeds.spec.ts`, `apps/api/src/persistence/newsletter-orchestrator.integration.test.ts`, and `newsletter-multi-publication.integration.test.ts`; `/discover` and `/transparency` now emit full bilingual `canonical` + `hreflang` + Open Graph metadata.

## 5. Legacy Issue Reconciliation (#331 & #415)

- **Issue #331 (OPEN)**: Local operational probes verified live (`scripts/ops/host-qualification-check.ts`: 5/5 PASS; `scripts/ops/alert-drill-runner.ts`: 8/8 PASS). Remains **OPEN** because real production host qualification, external alerting sink delivery (PagerDuty/Slack/Email), and real-environment cutover/rollback require external infrastructure and owner sign-off.
- **Issue #415 (OPEN)**: `MODERATION_ENABLED` remains strictly `false` by default; `moderation-lifecycle.integration.test.ts` (3/3 PASS) verifies both default-off `503` and enabled lifecycle. Remains **OPEN** pending owner/legal/ops sign-off on ADR 0026 §9 gates (P1, P5–P10).
