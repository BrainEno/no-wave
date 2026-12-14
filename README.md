# no-wave — New Product Implementation

> **Language / 语言:** **English** · [简体中文](./README.zh-CN.md)
>
> New here? Jump to [Quick start](#quick-start) or the full [Local development](#local-development) guide.

This repository is the independent implementation of no-wave's Web and API product. The old project is a functional and behavioral reference, not code that has to be preserved or copied.

**Names.** `no-wave` is the project, repository, and package-scope name, and the prefix for local resources. 无浪潮 / No Wave is the public brand. See [names and their relationships](docs/development/names.md).

## Contents

- [Quick start](#quick-start)
- [Product and engineering direction](#product-and-engineering-direction)
- [Current implementation status](#current-implementation-status)
- [Prerequisites](#prerequisites)
- [Node.js or Bun: choosing the runtime](#nodejs-or-bun-choosing-the-runtime)
- [Persistence runtime and deployment guidance](#persistence-runtime-and-deployment-guidance)
- [Observability](#observability)
- [Local development](#local-development)
- [Other checks and commands](#other-checks-and-commands)
- [PostgreSQL integration tests](#postgresql-integration-tests)
- [Database and URL configuration reference](#database-and-url-configuration-reference)
- [CI](#ci)
- [Lexical note](#lexical-note)

## Quick start

For everyday development, use a **local database**. This path needs no Docker and does **not** consume Neon quota.

```sh
node scripts/preflight.cjs         # before installation; requires Node 24
corepack enable                    # once, if pnpm is not on your PATH
pnpm install --frozen-lockfile
pnpm setup:local                   # writes .env.local: SQLite + a generated JWT secret
pnpm db:migrate                    # creates apps/api/data/no-wave.sqlite
pnpm dev                           # API :4000 + worker health :4001 + Web :3000
```

The API publishes its own contract at <http://localhost:4000/api/v1/openapi.json>; [docs/api/openapi.md](docs/api/openapi.md) explains the document and walks through register → publish → read with `curl`.

In a second terminal, verify the whole chain:

```sh
pnpm check:local
```

To verify that a work published from the writing desk is actually visible — with
no SMTP service and no `.env.local` — run:

```sh
pnpm verify:publish
```

It starts a disposable stack, creates the author profile that public pages
require, publishes through the Web writing-desk proxy, reads the article
anonymously, and prints the article and archive links. Use
`pnpm verify:publish --keep` to leave the stack running, or `--api-url` /
`--web-url` to check an existing chain. See
[Publishing visibility without mail](docs/development/local-development.md#41-publishing-visibility-without-mail).

`pnpm dev` prints a safe database summary, for example:

```text
persistence  SQLite (apps/api/data/no-wave.sqlite)
```

See [Local development](#local-development) for the exact reset, troubleshooting, and optional Docker PostgreSQL steps.

## Product and engineering direction

The product is a reading and publishing space for Chinese-language literature and digital art. The new product must preserve the old product's human rhythm, reading gravity, and Chinese-first presentation while making the experience lighter across devices and easier to perceive as a coherent product.

Design is a first-class workstream, not decoration added after engineering. The design language must be documented before large-scale implementation, and the shipped single Web implementation is the React Router app in `apps/web-rr`. The current visual design system is still at a concept stage; see the [UI design system (concept)](packages/web-ui/docs/UI_DESIGN_SYSTEM.md), which separates finished technical decisions from visual proposals.

The implementation is intentionally a **full-stack pnpm monorepo**: one Web application, one API service, and shared contracts and UI primitives. This keeps the architecture reviewable before any multi-service split. Since the API is a modular monolith with explicit application boundaries, a future service split does not require rewriting HTTP contracts or the Web application first.

The brand and first-article copy is already Chinese-first. The public reading surface (nav, home, archive, reader) keeps its UI copy in `packages/web-ui/src/lib/ui-copy.ts`, so extending those pages to another locale is a data problem rather than a rewrite; the authoring desk, account, media and moderation surfaces still carry inline Chinese copy, and their localization is a pending, per-module migration rather than a data-only change. `scripts/check-inline-copy.ts` caps the number of inline-Chinese lines under `packages/web-ui/src/components` and runs in `pnpm test`, so the count can only go down as each module's copy is moved into `ui-copy.ts`. The editor route is now practical: Lexical provides established editor behavior, while the project focuses its custom work on publishing workflow, Chinese typography, and presentation. Old behavior embedded in Next.js pages is being mapped into framework-neutral shared packages, which is why the portability work ended with one framework instead of two.

Moderation, analytics and real-time clients remain incomplete. Mail-dependent email verification and password recovery are implemented but switched off until an operator enables `MAIL_ENABLED`; they are not pending implementation. See [Account mail: off until you switch it on](docs/operations/mail-setup.md). Image upload requires `MEDIA_S3_*` object storage configuration, so media writes return `503` until those variables are set.

## Current implementation status

- The local Web/API chain, the REST API contract tests, and the design-language documents are in place.
- Identity lifecycle, profile editing, article/comment publishing, notification inbox, moderation role checks, and the Web auth cookie boundary are implemented.
- Registration creates a default author profile in the same transaction, so a newly published work has a public byline; the writing desk can view and edit the pen name.
- 标签目录、搜索、详情分页与作品回链已接入真实公开 API；标签页还提供只读 Atom／RSS 订阅。订阅仅包含对应语言最近 20 篇已发表作品，不包含草稿；另有全站订阅 `/articles/feed.atom`、`/articles/feed.xml`，内容是最新 20 篇作品；见 [公开标签方案](docs/architecture/public-tags.md)。
- The four public directory reads (`GET /users`, `/authors`, `/tags`, `/categories`) are governed: they share the collection admission pool, they carry a per-address budget (120 reads a minute, answered `429` with `Retry-After`), their names are searched through a trigram index rather than a full scan, and both providers fold and sort case the same way. See [ADR 0068](docs/architecture/decisions/0068-public-directory-read-governance.md).
- The backend identity lifecycle is still an initial one. Mail-dependent verification/recovery are **off by default**, and moderation tools, real-time clients, and external push providers remain incomplete. A hardening pass is still required before a production launch.
- The current Web UI is the single React Router implementation and is functional; its visual design is still a concept-stage workstream rather than a finished design system.
- API authentication is Bearer-token based. Web clients authenticate through same-origin Web routes and receive an HttpOnly cookie; browser code does not hold a long-lived token in local storage.
- The retired `API_GRAPHQL_URL` and `NEXT_PUBLIC_SITE_URL` names are no longer read (removed in #350). Use `API_BASE_URL` for the REST API origin and `SITE_URL` for the public site origin. New code must use `/api/v1` REST paths; see [REST idempotency](docs/architecture/rest-idempotency.md).

The structured engineering review, architectural decisions, and roadmap live in [docs/audit](docs/audit), [the decision index](docs/architecture/decisions/README.md), and [docs/roadmap](docs/roadmap). Decisions are numbered permanently; `pnpm test` fails if two share a number, so a citation of "ADR 0011" means one thing.

## Prerequisites

- **Node.js 24.x**, pinned by `package.json#engines` and CI. Node.js **24.15.0 or newer is recommended** for the SQLite provider because `node:sqlite` is a release-candidate API before that minor.
- **pnpm 10**, pinned by `packageManager`. Run `corepack enable` once if `pnpm` is not on your `PATH`.
- **Docker Desktop / Docker Engine**, only for the optional local PostgreSQL profile and container-image checks. The default SQLite path does not need Docker.
- **Bun 1.4.x**, **only** if you intend to run a role under Bun. Every role runs under Node.js 24.x by default, so Bun is an alternative, not a requirement. Install it with `npm install --global bun@1.4.5` or `curl -fsSL https://bun.sh/install | bash`, then confirm it with `bun --version`.

## Node.js or Bun: choosing the runtime

Every service in this repository runs under **Node.js** by default and under **Bun** when you ask for it. The runtime is a **choice**, not a fork of the code: the same entry points, the same configuration, and — the point of the exercise — the same answers on the wire. See [ADR 0060](docs/architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md) for the migration itself, [ADR 0063](docs/architecture/decisions/0063-runtime-migration-phase-8-api-transport-contract.md) for the API's transport contract, and [ADR 0064](docs/architecture/decisions/0064-runtime-migration-phase-9-web-transport-contract.md) for the Web tier's.

### Switch the whole local chain

```sh
pnpm dev                    # Node.js — the default
pnpm dev --runtime bun      # Bun
NW_RUNTIME=bun pnpm dev     # the same choice, stated in the environment
```

`--runtime` names the runtime on the command line and `NW_RUNTIME` names it in the environment; the command line wins. `pnpm dev --runtime bun` moves the **API** and the **notification worker** onto Bun. The Web tier's *development* server stays on Node.js on purpose: it is a Vite process, and Vite's plugin host is a Node.js API. `pnpm runtime:inventory` prints which roles are switchable and which are fixed.

The two runtimes' **watchers** differ in a way that reaches the roles' shutdown, so the roles answer it the same way under both: a role that has released everything it held ends its own process. Node's watcher runs the program in a process of its own, so a finished program ends there; Bun's watcher runs the program **in the watcher's own process** on POSIX, so the watcher's file handle would otherwise keep it alive — and it keeps it alive on Windows too. Bun also replaces that process as soon as a reload's signal arrives, so a reload cuts an asynchronous shutdown short — the report of a *supervisor's* shutdown is complete under both runtimes, and the report of a *reload* is not. On Windows **neither** runtime waits for a shutdown: a signal cannot be delivered to another process there, so `SIGTERM` terminates the program outright. `pnpm runtime:doctor` prints the differences as they are measured on your machine; [ADR 0060](docs/architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md) records them.

### Start the Web server under Bun

The **Web server** (`apps/web-rr/server.ts`) is the entry point a deployment runs. Build the client first — the server serves the built assets, not the sources:

```sh
pnpm build                                  # from the repository root
cd apps/web-rr
bun server.ts                               # Bun
node server.ts                              # Node.js
```

The same thing through the launcher, which resolves the runtime and loads the environment files identically for both:

```sh
cd apps/web-rr
node ../../scripts/run.ts --nw-runtime bun server.ts
NW_RUNTIME=bun node ../../scripts/run.ts server.ts
```

The launcher is the spelling to prefer in a deployment: it loads `.env` and `.env.local` the same way under both runtimes, and it fails with a sentence rather than a spawn error when the requested runtime is not installed. The server announces which runtime it is on its `server_listening` line — `runtime`, `runtimeVersion`, `runtimePath` and `nodeCompatVersion` — so a log reader never has to guess.

To run the API and the worker under Bun the same way, from the repository root:

```sh
NW_RUNTIME=bun pnpm --filter @no-wave/api start
NW_RUNTIME=bun pnpm --filter @no-wave/api worker:notifications
```

The API's own package scripts already go through the launcher, so `NW_RUNTIME` reaches them without any change to the command.

### Check what the two runtimes do differently

```sh
pnpm runtime:doctor       # the differences, measured on this machine
pnpm runtime:inventory    # which roles are switchable, and which are not
pnpm runtime:capabilities # prove the capability table is still true
```

`pnpm runtime:doctor` lists each difference and the repository's answer to it — the environment-file semantics, the watch flags, the SQLite driver's surface, the certificate store — and says whether each one is **measured** by a probe or only written down. `pnpm runtime:capabilities` is that probe: it runs each capability under both runtimes, compares what it measured against what the table claims, and **exits non-zero** when the two disagree. Use it after a runtime upgrade. `pnpm runtime:capabilities --only watch` measures a single capability.

The gate reports **four** states, and the distinction between them is the point:

| State | What it means |
| --- | --- |
| **PASS** | Measured under both runtimes; everything matched. |
| **FAIL** | Measured; something did not match. The report names the value, the expectation and the difference. |
| **SKIP** | **This platform cannot measure it**, so the question was never asked. The report lists every skipped capability by name and says so at the end — a skipped check never reads like a passed one. |
| **ERROR** | The measurement could **not** be made: the probe threw, the runtime hung, or the runtime never started. |

A value that was **never measured**, a value measured with the **wrong type**, a probe that produced **no result** and a probe that **failed to run** are four different things, and none of them is allowed to pass. The SQLite release probe reports what happened to the database's **file** — `released`, `busy` (the reported Bun-on-Windows defect: the file stays locked), `failed` or `unknown` — because the exit code is 0 whether the file was released or not. It is measured on Windows only: on POSIX an open file can still be removed, so the question has no answer there. The gate also compares the two runtimes **against each other**, so a difference nobody wrote down is reported even where the table already describes a known difference.

Two probes have been corrected by what the Windows job **measured**, and the corrections are in the expectations rather than hidden in the code. The SQLite close probe used to ask whether `close()` threw; the defect is about the **file** staying locked, so the probe now asks whether the file can be deleted afterwards — and the answer turned out to be that the defect **no longer reproduces** on Bun 1.4.5, so both runtimes are now required to report `released` and the gate fails if the file ever stays locked again. The watch probe used to put its files in the short spelling of the temporary directory while the runtime resolved them to the long one, so Bun's watcher (which compares paths as strings) concluded that files inside its own working directory were outside it; the probe now uses one canonical spelling for the files, the working directory and the resolved paths.

The measurement also showed that **the platform is part of the answer**: Bun's `--watch` restart replaces the running process on POSIX (there is an `execve` there, so the process id stays the same) and starts a new one on Windows (there is not). The expectations therefore carry a `windows:` block that replaces the general expectation on that platform, and the capability table decides "do the two runtimes differ?" by **behaviour** rather than by wording — so the doctor no longer reports a difference on Windows that is not there.

The platform also **changes the shape of a difference**: the `watch-exit` capability exists on POSIX and on Windows alike — Bun's watcher keeps the program alive on both — and Windows **adds** one of its own: a signal cannot be delivered to another process there, so neither runtime waits for a finished shutdown.

`pnpm runtime:parity` compares what the two runtimes *answer*; `pnpm runtime:api-wire-parity` and `pnpm runtime:web-wire-parity` compare the bytes on the wire for the requests that never reach the application.

## Persistence runtime and deployment guidance

`DATABASE_PROVIDER` selects the runtime adapter:

- `sqlite` (default) uses Node's built-in SQLite driver, a local file, and migrations under `apps/api/src/persistence/migrations/sqlite`.
- `postgres` uses the `postgres` (postgres.js) package, `DATABASE_URL`, and the versioned SQL migrations under `apps/api/src/persistence/migrations`.

SQLite remains the default for **local development** and single-host installs. **For production/server deployments, PostgreSQL is the recommended provider** while `node:sqlite` remains a release-candidate API. SQLite WAL is not cross-host replication or high availability. See [Persistence provider deployment guidance](docs/deployment/persistence-provider-guidance.md) and [ADR 0010](docs/architecture/decisions/0010-sqlite-first-and-online-provider-cutover.md) for operating boundaries, runtime-upgrade regression requirements, and conditions for revisiting the driver choice.

For the Neon production branch, PostgreSQL URLs, private media storage, and service provisioning, see [Neon deployment and operations](docs/operations/neon-deployment.md). **Do not use that page for routine local development**: it pulls production URLs into `.env.local`, and local probes write data. Account mail (password recovery, email verification) is built and **switched off**; nothing is sent until an operator sets `MAIL_ENABLED` in `.env.local`. See [Account mail: off until you switch it on](docs/operations/mail-setup.md).

## Scheduled maintenance

Expired sessions, closed rate-limit windows and deleted works past their
retention window are cleaned up by a one-shot process,
`pnpm --filter @no-wave/api maintenance`, that a scheduler is expected to run
hourly. Without it a quiet instance never prunes anything: the sweeps it also
performs opportunistically only happen on writes. See
[Scheduled maintenance](docs/operations/scheduled-maintenance.md) for the cron
line, the bounds and the exit codes.

## Observability

The API writes structured request logs to stdout/stderr and offers process-local Prometheus metrics at `/metrics` when `API_METRICS_ENABLED=true`; the endpoint returns 404 by default and must be restricted to a trusted monitoring network when enabled. API, independent worker and Web expose separate operational probes. Internal service configuration is never returned by `/metrics`; see [API observability](docs/operations/api-observability.md). Health and readiness are exercised by the local chain and CI.

## Local development

### Recommended: local SQLite (no Neon, no Docker)

Use this path unless you specifically need PostgreSQL provider parity.

1. Install dependencies:

   ```sh
   corepack enable
   pnpm install --frozen-lockfile
   ```

2. Generate the local environment file:

   ```sh
   pnpm setup:local
   ```

   This writes the git-ignored repository-root `.env.local` with `DATABASE_PROVIDER=sqlite`, `DATABASE_PATH=data/no-wave.sqlite`, and a randomly generated 48-byte `AUTH_JWT_SECRET`. It refuses to overwrite an existing file. Use `pnpm setup:local --force` to regenerate it.

3. Apply the schema. Migrations are an explicit step; `pnpm dev` does not mutate the schema automatically:

   ```sh
   pnpm db:migrate
   ```

4. Start the three supervised processes:

   ```sh
   pnpm dev
   ```

   `pnpm dev` starts API (`:4000`), an independent notification worker (`:4001/ready`) and Web (`:3000`) on one persistence configuration. It gates and monitors readiness, preserves hot reload and stops every role with one `Ctrl+C`. Unexpected exit or a sustained readiness outage stops the whole chain rather than leaving a half-stack. `pnpm dev --check` adds the connectivity probe; `pnpm check:local` runs it in a second terminal. See the [notification worker contract](docs/operations/notification-worker.md).

5. Verify the chain:

   ```sh
   pnpm check:local
   ```

   The probe walks database → API → Web in dependency order. Use `pnpm check:local --read-only` to skip its write probes.

> **Why local first?** `pnpm check:local` deliberately creates a disposable account, profile and published article. Repeating that loop against a Neon/shared branch wastes quota and writes development rows into a shared database. Local SQLite is disposable, fast, and needs no credentials.

### Where is my data?

The default SQLite file is `apps/api/data/no-wave.sqlite`; WAL/SHM files sit beside it. `DATABASE_PATH` is resolved relative to `apps/api`, not the repository root. `pnpm dev` prints a **repository-relative** path so you can find the file without exposing your home directory in copied terminal output:

```text
persistence  SQLite (apps/api/data/no-wave.sqlite)
```

For a local PostgreSQL URL it prints a password-redacted URL. For an **external** URL it prints `PostgreSQL (external DATABASE_URL; host withheld)` and warns you to switch back to a local database. It never prints credentials, a full `DATABASE_URL`, a Neon hostname, a token, or a production path.

Shell exports take precedence over `.env.local`, and `.env.local` is ignored by Git. To reset a local SQLite database, stop `pnpm dev`, delete `apps/api/data/no-wave.sqlite*`, then run `pnpm db:migrate` again. Full option reference: `.env.example` and [Local development and local verification](docs/development/local-development.md).

### Avoid Neon during local development

- Do not paste pooled or unpooled Neon `DATABASE_URL` / `DATABASE_URL_UNPOOLED` values into `.env.local`.
- Do not run `neon env pull` before `pnpm dev`; it can overwrite `.env.local` with production URLs. If it already did, run `pnpm setup:local --force`.
- `pnpm setup:local --postgres` ignores an external `DATABASE_URL` inherited from the shell and writes the throwaway local compose URL instead.
- `pnpm dev` warns when `DATABASE_URL` or `DATABASE_URL_UNPOOLED` points to an external host. If you see that warning, unset both variables and regenerate `.env.local`:

  ```sh
  # macOS / Linux
  unset DATABASE_URL DATABASE_URL_UNPOOLED
  pnpm setup:local --force

  # PowerShell
  Remove-Item Env:DATABASE_URL, Env:DATABASE_URL_UNPOOLED
  pnpm setup:local --force
  ```

  Opening a new terminal also clears shell-only exports.

For deployment-only Neon steps, use [Neon deployment and operations](docs/operations/neon-deployment.md) in a separate environment, not the local development loop.

### Optional: local PostgreSQL in Docker

Use this only when you need PostgreSQL behavior (connection settings, the durable outbox, or the integration-test database). It is still local and still uses throwaway credentials.

```sh
pnpm db:up                         # postgres:17-alpine + no_wave_dev + no_wave_test
pnpm setup:local --force --postgres
pnpm db:migrate
pnpm dev
```

`pnpm db:down` stops the container but keeps the volume; `pnpm db:reset` stops it and deletes the volume. Uncomment `TEST_DATABASE_URL` in `.env.local` only if you want `pnpm test` to run the PostgreSQL integration suites. Never point `.env.local` at a shared, staging, or production database: the probe writes data.

### Verify and troubleshoot

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `SQLite schema is not current` | Migrations were never applied. | `pnpm db:migrate`. |
| `AUTH_JWT_SECRET is N bytes` | Empty or short secret. | `pnpm setup:local --force`. |
| API startup reports `AUTH_JWT_*` or `/ready` reports auth unavailable | Missing or invalid authentication configuration. | Set a secret of at least 32 bytes, issuer and audience (and a valid TTL if configured), then restart. |
| Port `4000` or `3000` is in use | Another dev process is running. | Stop it, or set `PORT` / `WEB_PORT`. |
| Web page is empty while API steps pass | Web app is serving fixtures or cannot reach the API. | Check `API_BASE_URL=http://127.0.0.1:4000`, then run `pnpm check:local`. |
| `pnpm dev` warns about an external database | A Neon/shared URL is exported or stored in `.env.local`. | Unset `DATABASE_URL` / `DATABASE_URL_UNPOOLED` and run `pnpm setup:local --force`. |
| `fetch failed` against `localhost` | `localhost` resolved to `::1` while the API listens on IPv4. | Use `127.0.0.1` in `API_BASE_URL`. |

### One portable command

`pnpm stack:start` starts API, Web, migration and outbox-drain processes as plain `node` children with no Vercel binding. `pnpm stack:check` does the same and verifies the stack with one command. Both assemble the environment from documented variables rather than inheriting the whole shell. The default profile uses a throwaway local SQLite file; do not export a Neon `DATABASE_URL` before running them, because `stack:check` will honour it. See `scripts/portable-stack.ts`.

### Deployment

This repository ships one deployment path, not a platform manifest: the two container images (`apps/api/Dockerfile`, `apps/web-rr/Dockerfile`) and the three processes above. The `container-image` CI job builds both images, starts them on one network with only `API_BASE_URL` connecting the tiers, and probes them over HTTP; the `portable-stack` jobs run the same processes without Docker. What deploys is therefore what is tested — see [the portable stack](docs/operations/portable-stack.md) for the contract and [container images](docs/operations/portable-stack.md#container-images) for the build details.

`vercel.json` was deleted on 2026-11-07 ([ADR 0029](docs/architecture/decisions/0029-one-deployment-path.md)): it declared the same three workloads as Vercel Services, no deployment had ever been run from this repository, and a manifest nothing runs is a claim rather than a configuration. Hosting a container on any platform is still possible; reintroducing a platform manifest is a decision that needs a deployment to verify it.

## Other checks and commands

| Command | Effect |
| --- | --- |
| `pnpm typecheck` | Typecheck every workspace. |
| `pnpm test` | Run the root unit and API contract test list. |
| `pnpm test:routes` | Route-level Web smoke checks. |
| `pnpm build` | Build the React Router Web app. |
| `pnpm dev --api-only` / `--web-only` | `--api-only` starts API + worker; `--web-only` starts Web against an externally managed API/worker. |
| `pnpm dev --runtime node\|bun` | Choose the runtime the API and the worker run under; `NW_RUNTIME` does the same from the environment. |
| `pnpm dev --check --exit` | Probe, then stop every supervised process; used by CI. |
| `pnpm runtime:doctor` | List the differences between Node.js and Bun, measured on this machine. |
| `pnpm runtime:capabilities` | Measure every runtime capability under both runtimes and fail if the table is out of date. Reports PASS / FAIL / SKIP / ERROR; a skipped capability is never reported as a pass. `--json` for the machine-readable form, `--only <capability>` for one. |
| `pnpm runtime:inventory` | List the runtime-bearing roles and say which ones are switchable. |
| `pnpm runtime:parity` | Compare what the two runtimes answer, request by request. |
| `pnpm runtime:api-wire-parity` | Compare the API's bytes on the wire under the two runtimes. |
| `pnpm runtime:web-wire-parity` | Compare the Web tier's bytes on the wire under the two runtimes. |
| `pnpm check:local --read-only` | Verify the chain without write probes. |
| `pnpm verify:publish` | Verify writing-desk publish visibility without mail; prints article links. |
| `pnpm openapi:check` | Prove the checked-in OpenAPI contract (`docs/api/openapi.json`) matches the API's route table. |
| `pnpm openapi:write` | Regenerate that file after an intentional contract change. |
| `pnpm contract:check` | Prove every path and method the Web builds is a route the API serves. |

## Full local test suite

For all local layers in one command, install dependencies and Playwright's Chromium
once, start Docker Desktop/Engine, then run:

```sh
node scripts/preflight.cjs
corepack enable
pnpm install --frozen-lockfile
pnpm test:e2e:install
pnpm test:all
```

The runner checks dependencies and Docker before starting, then runs the root
unit suite, builds and tests the production Web server, runs PostgreSQL integration
against a new disposable `postgres:17-alpine` container, and runs four isolated
SQLite browser shards. It binds PostgreSQL only to a random loopback port and
removes its own container even on test failure or interruption; it never resets
`compose.yaml` volumes. It ignores external database and E2E URLs, and executes
the root/API test inventories without their `.env` file flags, so it will not
intentionally run destructive integration tests against your configured database.
A Docker daemon and permission to pull the image are required; remote Docker
hosts must make the loopback-published port reachable locally. If cleanup reports
an error, remove the printed container with `docker rm -f <name>`.

The ordinary `pnpm test` is faster, but PostgreSQL integration tests are skipped
unless `TEST_DATABASE_URL` is set; it does not run the Web behavior or browser
suites. A green `pnpm test` alone is not equivalent to `pnpm test:all`.

## PostgreSQL integration tests

The root `pnpm test` list can run without a database: `apps/api/src/persistence/sqlite.test.ts` runs locally, and PostgreSQL suites skip themselves when `TEST_DATABASE_URL` is absent. Set `TEST_DATABASE_URL` to a **disposable** database to opt in:

```sh
pnpm db:up
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/no_wave_test \
  pnpm --filter @no-wave/api test:integration
```

On Windows PowerShell, set `$env:TEST_DATABASE_URL` before running the same command. `DATABASE_URL` and `DATABASE_URL_UNPOOLED` must not point at production when running migrations or integration tests.

## Database and URL configuration reference

- `DATABASE_PROVIDER` selects `sqlite` or `postgres`. Both providers use the same REST contract.
- `DATABASE_PATH` is resolved against `apps/api`; the default is `data/no-wave.sqlite`. Set it to `:memory:` only for ephemeral tests.
- `DATABASE_URL` is the PostgreSQL query URL. For local PostgreSQL, use the compose value in `.env.example`. `DATABASE_URL_UNPOOLED` is a deployment-only migration override.
- `DATABASE_AUTO_MIGRATE=true` is an opt-in convenience for throwaway local setups; the documented flow keeps `pnpm db:migrate` explicit.
- `API_BASE_URL` tells the Web server where the API is. `pnpm dev` wires this automatically; do not set it to a remote API for the local chain.
- `POSTGRES_PORT` changes the host port published by `compose.yaml`.
- Shell exports win over `.env.local`; `.env.local` wins over code defaults. Never put shared, staging, or production credentials in `.env.local`.

## Static checks

`pnpm lint` runs the CSS custom-property check, the inline-style policy check
(`packages/web-ui`内 `style={{…}}` ≤ 15 处且每处有注释，见 ADR 0057), Stylelint
on workspace CSS, and ESLint with type information on TypeScript/TSX in apps,
packages, scripts and e2e. The rules enforce Hooks ordering/dependencies, accessible alternatives
for images, and settled promises: a promise must be awaited, returned, caught
or explicitly `void`ed (`no-floating-promises`), and must not be passed where a
boolean or a void callback is expected (`no-misused-promises`). Inline ESLint
disable directives cannot suppress these checks. They are not a comprehensive
accessibility audit; keep the browser and axe tests as well.

`pnpm lint:typescript` runs ESLint once per TypeScript project
(`scripts/lint-projects.ts`), because a typed program per project does not fit
in one process, and first fails if any tracked TypeScript file belongs to no
project or to two. ESLint reads types through TypeScript 6.0 from the lint-only
`packages/eslint-typescript`; builds and `pnpm typecheck` use TypeScript 7. See
[ADR 0056](docs/architecture/decisions/0056-staged-prettier-and-typed-lint.md).

`pnpm format:check` checks the directories adopted so far: `scripts/` and
`e2e/`, plus `eslint.config.ts` and `.stylelintrc.json`. Run `pnpm format` to
format them. The rest of the repository is being adopted one directory at a
time, each as a formatting-only commit listed in `.git-blame-ignore-revs`; ADR
0056 has the order. Generated files stay as their generator writes them.

## CSS token check

Run `pnpm lint:css-vars` to find custom-property references with no declaration
in the source CSS. It checks nested fallbacks and at-rule conditions as well as
declaration values. This is a name-level check across the stylesheets, not a
proof that a declaration applies to a particular element: browser tests still
need to verify the cascade, computed styles and contrast.

## Security

See [SECURITY.md](SECURITY.md) for private reporting and dependency checks. Do not publish vulnerability details in an issue.

## CI

CI runs dependency installation, typecheck, Web/API tests, route smoke, container-image smoke, Playwright e2e, PostgreSQL integration, and the local-chain job (`pnpm dev --check --exit`) in separate stages. Required checks include deterministic SQLite SQL execution budgets for public list, detail and comments, which catch N+1 regressions independently of runner speed. The latency-based performance baseline remains advisory and is not part of the required gate because shared runners are noisy.

The Bun gates are required too: `bun-pilot` runs the test suite under Bun's runner with the same file list as Node's, and `bun-dev-chain` runs the development chain itself under Bun's watcher (`pnpm dev --runtime bun --check --exit`, and the `--api-only` leg on PostgreSQL). The chain is a gate of its own because the two runtimes' **watchers** differ in which process the program runs in, and the tests start a role directly rather than through a watcher — so the difference was invisible to the suite and reached a developer's terminal instead. The **Windows capability gate** is required as well: it measures the two runtimes on Windows, where the platform's own limits change the answer, and its failures are written as annotations so a red job can still be read. GitHub Actions is the only supported CI pipeline; the incomplete GitLab pipeline was removed rather than presenting a weaker gate as equivalent. See `.github/workflows/ci.yml`. Pushes to `main` and PRs targeting `main` are checked; a new commit cancels an older run of the same PR, but never a main-branch run. Branches without a PR do not run this workflow.

## Lexical note

Some documents still use the phrase "portability/content spike" for the historical Web UI. That spike is retired: `apps/web-rr` is the single Web implementation. The design system documents are concept proposals, not a second framework or a deployed second UI.

## License

This project is licensed under the [Apache License, Version 2.0](LICENSE).
