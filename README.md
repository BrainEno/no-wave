# no-wave — New Product Implementation

> **Language / 语言:** **English** · [简体中文](./README.zh-CN.md)
>
> Looking for detailed guides, runbooks, or ADRs? Start from the [Documentation Index](docs/README.md).

This repository is the independent full-stack implementation of **no-wave** (public brand: **无浪潮 / No Wave**), a Chinese-first reading and publishing space for literature and digital art. See [names and their relationships](docs/development/names.md).

## Architecture at a Glance

- **Monorepo**: pnpm 10 workspace (also installable with Bun 1.4.5+ via `bun.lock`).
- **Web (`apps/web-rr`)**: React Router 7 Framework Mode SSR + client-interactive Lexical writing desk, sharing framework-neutral UI primitives in `packages/web-ui` and HTTP contracts in `packages/web-http`.
- **API (`apps/api`)**: Modular REST monolith (`/api/v1`, [OpenAPI contract](docs/api/openapi.md)) with SQLite as the default local provider and PostgreSQL as the supported production adapter.
- **Worker (`apps/api/src/persistence/notification-drain.ts`)**: Standalone durable outbox and notification processor ([worker contract](docs/operations/notification-worker.md)).

## Quick Start (Local SQLite)

Daily development requires **no Docker** and does **not** consume Neon quota. Requires **Node.js 24.x–25.x** (24.15.0+ or 25.x) and **pnpm 10** (or **Bun 1.4.5+**; see [Running with Bun.js](#quick-start-with-bunjs) below).

```sh
node scripts/preflight.cjs         # verify Node 24.x–25.x before install
corepack enable                    # once, if pnpm is not on PATH
pnpm install --frozen-lockfile
pnpm setup:local                   # writes .env.local (SQLite + generated JWT secret)
pnpm db:migrate                    # initializes apps/api/data/no-wave.sqlite
pnpm dev                           # API :4000 + worker health :4001 + Web :3000
```

Verify the full local chain or publish visibility in a second terminal:

```sh
pnpm check:local
pnpm verify:publish
```

## Quick Start with Bun.js

This repository supports **Bun 1.4.5+** as a first-class dual-track runtime and package manager alongside Node.js + pnpm (`bun.lock` is committed and verified in CI).

```sh
pnpm install:bun                   # install dependencies via bun.lock (--frozen-lockfile)
pnpm setup:local                   # writes .env.local (SQLite + generated JWT secret)
pnpm db:migrate                    # initializes apps/api/data/no-wave.sqlite
pnpm dev --runtime bun             # run API + notification worker under Bun alongside Web
```

Run the entire portable stack (Web build, migration, API, Web, worker, outbox drain) under Bun:

```sh
pnpm stack:start:bun               # start and keep the full Bun stack running
pnpm stack:check:bun               # start, smoke-check, and cleanly tear down
```

Bun test & lockfile verification commands:

```sh
pnpm test:bun                      # fast Bun test suite (web-http)
pnpm test:bun:full                 # full root test suite under Bun
pnpm bun:check                     # verify bun.lock stays in sync without modifying files
pnpm bun:lock                      # regenerate bun.lock after dependency changes
```

For full troubleshooting, Docker PostgreSQL setup, Docker PostgreSQL setup, environment variables, and reset procedures, see:

- [Local Development & Verification Guide](docs/development/local-development.md) (including [Publishing visibility without mail](docs/development/local-development.md#41-publishing-visibility-without-mail))
- [Configuration Inventory](docs/operations/configuration-inventory.md)
- [One Portable Command (Plain Node.js Stack)](docs/operations/portable-stack.md)

## Current Status & Guardrails

- **Public reading & discovery**: API-backed localized home, archive, reader, search, author profiles, categories, hashtags, and Atom/RSS feeds (`/articles/feed.atom`, `/articles/feed.xml`).
- **Authoring & recovery**: Lexical article and comment editors with default-off local browser recovery ([writing recovery guide](docs/operations/writing-recovery.md)).
- **Identity & auth**: Self-hosted Bearer JWT + HttpOnly Web BFF cookie boundary. Mail-based verification/recovery is implemented and **off by default** until `MAIL_ENABLED` is configured ([mail setup](docs/operations/mail-setup.md)).
- **Moderation**: Server routes, stores, threat model, and operational drills exist and remain **off by default** (`MODERATION_ENABLED=false`) until release gates close ([moderation runbook](docs/operations/moderation-review.md)).
- **Observability**: Structured logs and health probes are always on; the Prometheus metrics endpoint returns 404 by default and is opt-in via `API_METRICS_ENABLED=true` ([API observability](docs/operations/api-observability.md)).
- **Design system**: v3 "铅字与朱印" token system in `packages/web-ui/src/styles/globals.css` ([UI Design System](packages/web-ui/docs/UI_DESIGN_SYSTEM.md)) with a dev-only `/dev/components` gallery.

## CI & Quality Gates

GitHub Actions (`.github/workflows/ci.yml`) is the **only supported CI pipeline** for this repository. Every pull request runs `verify`, `postgres-integration`, `local-dev-chain`, `bun-dev-chain`, `bun-pilot`, `react-router-prototype`, `portable-stack`, `container-image`, `e2e`, `full-local-suite`, and `windows-capabilities` behind the single `required-checks` gate.

Key local verification commands:

```sh
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test
pnpm build
```

See [Testing Strategy](docs/testing/strategy.md) and [End-to-End Tests](docs/testing/end-to-end.md) for the complete command reference.

## Documentation Map

- **Start here**: [docs/README.md](docs/README.md) (role-based paths for Owner, New Agent, and Operations)
- **Roadmap & Phase Gates**: [docs/roadmap/phase-gates.md](docs/roadmap/phase-gates.md)
- **Architecture Decisions (ADRs)**: [docs/architecture/decisions/README.md](docs/architecture/decisions/README.md)
- **Operations & Observability**: [docs/operations/api-observability.md](docs/operations/api-observability.md) · [docs/operations/operational-monitor.md](docs/operations/operational-monitor.md)
- **Audit & Acceptance Records**: [docs/audit/2026-12-round3-hardening-acceptance.md](docs/audit/2026-12-round3-hardening-acceptance.md)

## Security & License

- **Security**: Please follow [SECURITY.md](SECURITY.md) to report vulnerabilities privately.
- **License**: Licensed under the [Apache License, Version 2.0](LICENSE).
