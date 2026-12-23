# Round 3 Hardening & Stage 2 Production Integration Acceptance Record

Status: active

- **Branch**: `arena/round3-remaining-issues-hardening`
- **Pull Request**: `#486`
- **Target Issues**: `#418` (Writing Draft Recovery), `#331` (Durable Notion Import Queue), `#415` (Default-Off Moderation), `#361` / `#284` (Visual Consistency & Layout Invariants), `#374` (Documentation Hygiene)

## Stage 2 Architectural Audit & Pruning Summary

In Stage 2 rework, all unwired duplicate modules introduced in Stage 1 (48 files across parallel localStorage recovery helpers, parallel Notion PG store/reconciler/backoff wrappers, parallel moderation UI/policy helpers, and standalone ops scripts) were removed via `git rm` so every retained capability either wires directly into `main`'s real production call path or serves as an active repository verification tool.

## Production Wiring Map

1. **Writing Draft Recovery (`#418`)**
   - Production path: `/write` (`AuthoringWorkspace` → `ArticleEditor` → `WritingTools` → `WritingRecovery` → `WritingRecoveryController` → `IndexedWritingRecoveryStore` + `WritingRecoverySourceReader`).
   - Wired module: `packages/web-ui/src/lib/writing-recovery-telemetry.ts` (`WritingRecoveryTelemetryBuffer`) is integrated directly inside `WritingRecoveryController` (`packages/web-ui/src/lib/writing-recovery-controller.ts`) to record privacy-safe operational events (`recovery_enabled`, `snapshot_written`, `quota_pressure`, `snapshot_write_failed`, `restore_previewed`, `restore_applied`, `export_downloaded`, `recovery_disabled`, `clear_all_completed`) without capturing titles, prose, or user IDs.
   - Real E2E coverage: `e2e/writing-recovery-contract.spec.ts` rewritten to drive the real `/write` page, real Lexical `contenteditable` editor, real IndexedDB recovery store, and real authoring API across full-field reload recovery, server-save snapshot cleanup, permanent discard, and network-interruption duplicate-publish protection (complementing `e2e/writing-recovery.spec.ts`).

2. **Durable Notion Import Queue (`#331`)**
   - Production path: `POST/GET/DELETE /api/v1/imports/notion/jobs` → `notion-job-service.ts` → `postgres-notion-jobs-store.ts` / `sqlite-notion-jobs-store.ts` (backed by formal migration `0038_notion_import_jobs.sql`) → `notion-job-drain.ts` / `notion-job-command.ts`.
   - Wired module: `apps/api/src/application/notion-import-metrics.ts` refactored to consume production `NotionJobBacklog` from `store.notionImportJobBacklog()` and wired into `apps/api/src/persistence/notion-job-command.ts` (`inspect` and `sweep` subcommands).
   - Real SQLite + PostgreSQL 16 integration tests: `apps/api/src/persistence/notion-durable-jobs.integration.test.ts` extended with concurrent idempotent enqueue collapse, 3-worker concurrent `claimNotionImportJob` non-overlap verification, and live `notionImportJobBacklog()` + Prometheus exposition checks (executed against SQLite locally and real PostgreSQL 16 in CI `postgres-integration`).

3. **Moderation (`#415` — Strictly Default-Off)**
   - Production path: `apps/web-rr/app/routes/article.tsx` (`moderationEnabled = process.env.MODERATION_ENABLED === "true"`, strictly `false` by default) → `ArticlePageView` (`packages/web-ui/src/components/public/article-view.tsx`) → `ArticleReportAction` (`packages/web-ui/src/components/moderation/article-report-action.tsx`) → real `ReportDialog` (`endpoint="/api/authoring/moderation/reports"`) → `apps/api/src/application/moderation.ts`.
   - Default-off guarantee: When `MODERATION_ENABLED` is unset or `"false"`, `ArticleReportAction` renders `null` (zero DOM nodes), verified by both SSR unit tests (`apps/web-rr/test/moderation-routes.test.ts`) and browser E2E (`e2e/visual-consistency.spec.ts`).

4. **Visual Consistency & Design System (`#361`, `#284`)**
   - Production dev route: `/dev/components` (`component-gallery.tsx` → `component-state-preview.tsx` → `component-state-matrix.ts`).
   - Real browser E2E: `e2e/visual-consistency.spec.ts` + `e2e/support/layout-metrics.ts` verify real computed WCAG 2.1 contrast (`>= 4.5:1`) in both light and dark themes, real keyboard focus, above-the-fold layout, typography floor, touch-target floor, and zero horizontal overflow across public and `/write` routes.

5. **Documentation Hygiene (`#374`)**
   - Retained active repository auditors: `scripts/check-docs-health.ts` and `scripts/adr-index-auditor.ts`, plus slimmed `README.md`, `README.zh-CN.md`, and `docs/README.md`.
