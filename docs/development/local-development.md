# Local development and local verification

Status: active

This document is the contract for running the whole product on one machine: a
database, the REST API, a notification worker, the Web app, and scripts that prove they are
actually connected. For previous gaps and their original reproduction, see
[the archived development-chain history](../audit/local-development-history.md).

Scope: developer machines only. Nothing here is a deployment procedure. See
[the portable stack](../operations/portable-stack.md) — the same processes, built
into the container images CI runs — and
[persistence-provider deployment guidance](../deployment/persistence-provider-guidance.md)
for that.

> **Local database first.** Use SQLite by default, or the Docker PostgreSQL in
> `compose.yaml`. Do not point `.env.local` at Neon: `pnpm check:local` writes
> probe rows, and repeating a local loop against a managed branch wastes quota.
> `neon env pull` is a deployment operation; if it overwrote `.env.local`,
> regenerate the local file with `pnpm setup:local --force`.

## 1. The chain, in one screen

```sh
# once, after `pnpm install`
pnpm setup:local          # writes .env.local with a generated 48-byte JWT secret
                          # and a generated client-address bridge key
                          # and the local SQLite provider (no Neon)

# SQLite (default)
pnpm db:migrate           # create apps/api/data/no-wave.sqlite
pnpm dev                  # API :4000 + worker health :4001 + Web :3000, readiness-gated
                          # (why 3000 and not the package's 3100: see Ports below)

# or PostgreSQL in Docker
pnpm setup:local --force --postgres
pnpm db:up                # postgres:17 + no_wave_dev + no_wave_test
pnpm db:migrate
pnpm dev

# prove it end to end, in a second terminal
pnpm check:local
```

`pnpm check:local` is the answer to "is my local API actually reachable from my
local Web app?" It walks the layers in dependency order and prints one line per
layer, so the first `[FAIL]` identifies the broken layer.

### Ports

| Process | Port | Where it comes from |
| --- | --- | --- |
| API | **4000** | `PORT`. The API's own default is 4000 too, so a bare `node apps/api/src/server.ts` lands in the same place. |
| Worker health | **4001** | `OUTBOX_HEALTH_PORT`; loopback by default, `/health` and `/ready` only. |
| Web, through the chain | **3000** | `WEB_PORT`, set explicitly for the child process by `pnpm dev` / `dev:web` / `stack:start`. `check:local` probes `:3000`. |
| Web, run inside the package | **3100** | `apps/web-rr/vite.config.ts` and `apps/web-rr/server.ts` default to 3100 when `PORT` is unset — `pnpm --filter @no-wave/web-rr dev`, and the same default as the container image. |

The split is deliberate (ADR 0017): the orchestrated chain kept the 3000 every
document, probe and `WEB_DEV_ALLOWED_ORIGINS` value already used, while the
package default stayed at 3100 so that a bare `react-router dev` started beside a
running chain does not collide with it. Every orchestrated path passes `PORT`
explicitly, so which port you get depends on how you started the server, not on
what is in `.env.local` — `WEB_PORT=3000` in the chain does not change the
package default.

## 2. How the pieces are organised, and why

```
package.json                 pnpm entry points; no shell-specific syntax, so they work in PowerShell
compose.yaml                 the only containerised piece: PostgreSQL 17
scripts/docker/postgres-init/one-shot SQL that creates no_wave_test
scripts/lib/local-dev-config.ts   pure config/argument/secret logic (unit tested)
scripts/setup-local.ts       generate .env.local (idempotent, mode 0600)
scripts/dev.ts               start API + worker + Web on one persistence config
scripts/lib/dev-supervisor.ts process-tree cleanup, watch failure and recovery supervision
scripts/lib/dev-service-probe.ts bounded role-aware readiness checks
scripts/local-dev-check.ts   layered HTTP probe, PASS/FAIL/SKIP report
tsconfig.scripts.json        typechecks scripts/
```

### 2.1 One environment file, one source of truth

A developer should not have to know that the API and the Web app load
configuration differently. The contract is:

1. A variable exported in the shell always wins.
2. `<repo>/.env.local` is the local file inherited by all three dev roles. Standalone API/worker/drain package commands additionally read `.env` first as a lower-priority fallback.
3. The root file is what the docs and scripts use; the Web app reads it once, at
   dev-server start, through `apps/web-rr/vite.config.ts`.
4. Defaults live in code (`apps/api` and `scripts/lib/local-dev-config.ts`).

Shell exports win over env files. Standalone API/worker/drain package commands read their env files through the workspace launcher (`scripts/run.ts`), which loads only the files that exist and hands them to the runtime in order, so the later file wins; package commands therefore list `.env` before `.env.local`. `process.loadEnvFile` preserves existing environment values. The orchestrator loads `.env.local` once before spawning every dev role.

The launcher exists because the two runtimes disagree about env files: Bun accepts `--env-file-if-exists` and ignores it silently, while Node's plain `--env-file` refuses a file that is not there. The launcher's own option is `--nw-env-file`, a name no runtime claims, so the launcher decides which files exist before the runtime sees them (ADR 0060).

### 2.2 Only the database runs in a container

The API, notification worker and Web app run as native Node processes:

- hot reload, real file paths in stack traces, normal debugger attachment;
- no image rebuild per edit, so the inner loop stays in seconds;
- `pnpm check:local` probes exactly what a developer runs, including the
  dev-server specifics that a container would hide (route compilation, dev
  assets, hostname handling).

The dependency that is genuinely easier to run in a container — a PostgreSQL
version with the right init scripts and a health check — is the one that is
containerised. This keeps one `compose.yaml` instead of an API image, a Web
image, a shared network and a separate build pipeline to maintain.

PostgreSQL is available but not the default. SQLite is the fresh-install default
per ADR 0010, and it is the fastest way to get a working API; PostgreSQL is a
one-flag switch for developers who need provider parity, connection settings or
the integration-test database.

### 2.3 The tooling talks over HTTP, never by importing app code

Runtime dev tooling and HTTP probes do not import application modules; integration test fixtures may import migration helpers for disposable databases. Consequences:

- the same probe verifies a SQLite file, a Docker PostgreSQL, a containerised API
  on another port, or staging (`--api-url`, `--web-url`);
- the probe cannot drift from a private implementation detail it does not own;
- the scripts stay typecheckable without the app build graph, and CI can run them
  against any deployment shape.

The cost is that `/ready` carries the "can the API query the database?" signal
rather than a direct SQL check in the script. That is the better boundary: the
API's own readiness endpoint is the contract the platform relies on, so testing
it also tests the production path.

### 2.4 Failure messages come before failures

`pnpm dev` refuses to start when it can predict a broken run:

- `AUTH_JWT_SECRET` missing or shorter than 32 bytes;
- occupied or colliding service ports (`PORT`, `OUTBOX_HEALTH_PORT`, `WEB_PORT`);
- process-private SQLite (`:memory:`), which cannot be shared with the worker;
- invalid `DEV_RECOVERY_TIMEOUT_MS` (1000–120000 ms, default 15000);
- `API_BASE_URL` pointing somewhere other than the API it is about to start.

The chain also refuses the one runtime/platform combination this repository does
not run — Bun on Windows — **in the API's own scope**. The API's gate lives
inside the SQLite provider, so the chain refuses that combination only when it
is about to start the API or the worker *and* the provider is SQLite. A
PostgreSQL run and a `--web-only` run are allowed: neither opens a SQLite
file, so neither is the combination the API refuses (see
[ADR 0061](../architecture/decisions/0061-runtime-migration-phase-6-data-layer-web-tier-and-install-integrity.md)
and [§3.2](#32-choosing-the-runtime)).

Startup failures, unexpected child exit (even exit 0) and crashed applications behind Node watch mode stop all peers with a nonzero command status. Startup HTTP gates verify API/worker role identity, cap JSON at 8 KiB and bound both headers and body reads. After readiness, an observed gap is reported immediately; hot reload or transient failures have `DEV_RECOVERY_TIMEOUT_MS` to recover, otherwise the whole chain stops. A requested stop waits for durable cleanup, then force-terminates any remaining process tree within its bounded budget. Vite's observed CLI shutdown exit 143 is accepted only for that child, not for unsuccessful API/worker cleanup. Each API/worker also has `SERVICE_STARTUP_TIMEOUT_MS` (30000 by default), so a wedged initial database acquisition fails and tears down the chain instead of waiting forever.

### 2.5 Writes are explicit

`pnpm check:local` creates a disposable account and a published article, then
reads them back anonymously and through the Web app. Registration itself now
creates a default author profile in the same transaction; the probe still
updates that profile to prove the authenticated write path. This is the only way
to prove the identity, authorisation and publish paths of a fresh database, and
it is what makes "the Web page shows API data" a real assertion rather than a
screenshot.

Use `--read-only` to skip those steps. The probe never deletes anything, so
probe rows accumulate in a development database; `pnpm db:reset` (PostgreSQL)
or deleting `apps/api/data/` (SQLite) is the documented reset.

### 2.6 What was deliberately not added

- **CORS on the API.** Browsers never call the API origin directly: public pages
  are server-rendered, and every browser mutation goes to a same-origin Web route
  (`/api/auth/*`, `/api/authoring/*`, `/api/articles/*/comments`, `/api/media/*`)
  that attaches the token server-side. Adding CORS would widen the origin surface
  without enabling any supported flow.
- **Automatic migrations in `pnpm dev`.** Migrations stay an explicit step
  (`pnpm db:migrate`), matching the release process and ADR 0010. `pnpm dev` fails
  fast with the command to run instead of mutating a schema on startup.
  `DATABASE_AUTO_MIGRATE=true` remains an opt-in for throwaway setups.
- **A shared "run both containers" compose profile.** It would duplicate the
  native workflow with a slower loop and would not be what the probe tests.
- **Seeded demo content.** The probe's own write path covers the read-back
  assertion, and a fixture set would need its own maintenance contract.

### 2.7 The local stack knows one visitor from another

The Web server is the only thing that talks to the API in the local chain, so
without help the API cannot tell one visitor from another: every request
arrives from the Web's own socket address, and the whole machine shares one
login bucket, one write quota and one anonymous-view count.

`pnpm setup:local` therefore writes a second generated secret into
`.env.local`, `BFF_CLIENT_ADDRESS_SECRET`, next to the JWT secret. The Web
signs the visitor address it observed with that key, and the API verifies the
signature before it uses the address for anything. The two processes read the
same key from the same file, and the key is never the JWT secret.

Two consequences are worth knowing:

- The API refuses to start with a non-zero `TRUSTED_PROXY_HOPS` while the
  bridge is on, so the generated file also pins `TRUSTED_PROXY_HOPS=0` and
  `WEB_TRUSTED_PROXY_HOPS=0`. There is no proxy in front of the browser in
  local development.
- A `.env.local` written before this key existed keeps the old behaviour until
  it is regenerated: `pnpm setup:local --force`.

The container path was never affected — `pnpm stack:run` generates its own key
per run and hands it to the Web and the API. See
[ADR 0027](../architecture/decisions/0027-client-address-behind-a-proxy.md) and
[the visitor address runbook](../operations/portable-stack.md#visitor-address-provenance).

## 3. Command reference

| Command | Effect |
| --- | --- |
| `pnpm setup:local` | Create `.env.local` with SQLite and two generated secrets (JWT, client-address bridge); refuses to overwrite. |
| `pnpm setup:local --postgres` | Same, selecting PostgreSQL and the compose connection URL. |
| `pnpm setup:local --print` | Print the file to stdout without writing. |
| `pnpm db:up` / `db:down` / `db:reset` | Postgres 17 up (waiting for healthy), stop keeping data, stop and delete the volume. |
| `pnpm db:migrate` | Apply migrations for `DATABASE_PROVIDER` (explicit step, no auto-migrate). |
| `pnpm dev` | API + independent worker (`node --watch`) + Web dev server, readiness-gated and supervised. |
| `pnpm dev --api-only` / `--web-only` | API + worker only / Web only (external API/worker). |
| `pnpm dev --runtime node` / `--runtime bun` | Run the API and the worker under that runtime (see §3.2). |
| `pnpm runtime:doctor` | Report the installed runtimes, their differences and how to switch. |
| `pnpm dev --check` | Run the connectivity probe once all selected roles are ready. |
| `pnpm dev --check --exit` | Probe, then stop all supervised processes and exit with the probe result (CI, scripts). |
| `pnpm check:local` | Probe an already running chain. |
| `pnpm verify:publish` | One-shot publishing-visibility check on a disposable stack; no mail service. |
| `pnpm verify:publish --keep` | Keep the stack and article links open until Ctrl+C. |
| `pnpm verify:publish --api-url <url> --web-url <url>` | Verify an already running chain. |
| `pnpm check:local --api-only` | Skip every Web layer, including the Web auth proxy (useful in CI or against a container). |
| `pnpm check:local --read-only` | Skip the write probes. |
| `pnpm check:local --api-url <url> --web-url <url>` | Probe another origin. |

### 3.1 The Bun pilot

The repository is migrating to Bun in stages ([ADR 0060](../architecture/decisions/0060-runtime-neutral-launcher-and-staged-bun-migration.md)). Node stays the gate: `pnpm test` is unchanged.

The Bun pilot covers two things, and both are gates since 2026-12-04: the **tests** under Bun's runner, and the **development chain** under Bun's watcher. The chain became a gate for a concrete reason, given in §3.4.

| Command | Effect |
| --- | --- |
| `pnpm test:bun` | Run the `packages/web-http` suite with Bun's test runner (54 files, 564 cases). |
| `pnpm test:bun:full` | Run the whole root group with Bun's test runner (424 files, 3780 cases). |
| `bun scripts/test-bun.ts web-http` | The same run, started by Bun directly. |
| `bun scripts/test-bun.ts api-unit` | The API unit group under Bun (121 files, 899 cases). |
| `pnpm runtime:parity` | Start the API under Node and Bun side by side, send the same 12 requests to both, and compare the answers. |
| `pnpm runtime:parity --provider=postgres` | The same comparison on the PostgreSQL path. Each runtime gets its own schema. |
| `pnpm runtime:business-parity` | Run the same **business journey** (follow, comment, private message, read back, withdraw, unfollow) against both runtimes and compare the state each one leaves behind. |
| `pnpm runtime:business-parity --provider=postgres` | The same journey on the PostgreSQL path. Each runtime gets its own schema. |

Three rules govern the pilot:

1. **The assertions are not touched.** Bun's runner runs every file in one process, while Node's `--test` gives each file its own process; the pilot uses `--isolate` to restore Node's isolation. Bun also times a test out after 5 seconds where Node has no default timeout, so the pilot raises it to 120 seconds. Both are runner settings in `scripts/lib/bun-test.ts`, not changes to a test.
2. **The file list is the Node file list.** The pilot uses the same discovery, so Bun cannot widen or narrow what runs.
3. **Tests that assert Node's own behaviour ask for Node.** A handful of tests check `node --test`'s discovery rules, `node --watch`'s crash handling, or the Node version requirement in `preflight`. Those spawn a child with `process.execPath` — which is *Bun* under Bun — so they would be asserting Bun's behaviour against Node's contract. They now ask for Node explicitly (`scripts/lib/node-binary.ts`), and fail loudly when no Node is available rather than skipping.

`pnpm runtime:parity` is the other half: it starts the API twice — once under Node, once under Bun — and sends the same twelve requests (the successful paths plus 401, 404, 405 and a rejected body) to both. It compares status codes, response bodies, the headers that matter and the structured log events. Generated ids, timestamps and durations are normalised away first, because those differ in any two processes and are not behaviour. Latency is printed but never used as a verdict: two runs on two machines have different clocks and different loads, and a threshold there would be a red light that means nothing. Use `pnpm perf:baseline` for performance.

`pnpm runtime:business-parity` asks the other half of the question. `runtime:parity` sends a string of **independent** requests, so it cannot see anything that only exists because of **order**: that following somebody puts them in "accounts you follow", that unfollowing empties that list again, that a withdrawn work keeps the comment, that reading a message drops the unread count. Those are the product's actual promises, and they hold only inside one process, one database and one sequence of requests. So this command starts the API twice — once under Node, once under Bun — gives each its own SQLite file, and walks both through the **same plan**: follow, comment, send a private message, read back, mark read, withdraw the comment, unfollow, and finish with an anonymous reader being refused. It compares the **state each run leaves behind** — the shape of every answer (status, list lengths, key sets, booleans and counts) and the plan's own assertions — rather than the bytes, because tokens, timestamps and ids differ in any two processes. Counts keep their values on purpose: an unread count of 1 on one side and 0 on the other is exactly the difference this command exists to catch.

Bun is not yet the package manager: `bun install` can consume the pnpm lockfile (and applies the three repository patches), but it cannot resolve this repository's dependencies on its own, so pnpm keeps publishing the lockfile and CI still installs with pnpm.

### 3.2 Choosing the runtime

The runtime is **configuration**, not a property of the command line that
happens to start a service. The launcher (`scripts/run.ts`) accepts
`--nw-runtime node|bun`, the environment variable `NW_RUNTIME` names the
same choice for a whole process tree, and `NW_NODE_BINARY` / `NW_BUN_BINARY`
point at a specific binary when the runtimes are not on `PATH`.

| Command | Effect |
| --- | --- |
| `pnpm dev --runtime bun` | The API and the notification worker run under Bun. |
| `NW_RUNTIME=bun pnpm dev` | The same, for the whole process tree. |
| `node scripts/run.ts --nw-runtime bun apps/api/src/server.ts` | Start one script under the other runtime. |
| `bun scripts/run.ts --nw-runtime node apps/api/src/server.ts` | The other direction. |
| `pnpm runtime:doctor` | What is installed, where it came from, and what differs. |
| `pnpm runtime:doctor --runtime bun` | The same, with the requested runtime checked (exit code 1 when it is missing). |

Resolution order for an explicit request: the explicit binary path, then the
current process when it already *is* that runtime, then `PATH`. A runtime
that cannot be found is an **error**, never a silent fallback to the other
one — a deployment that asked for Bun and quietly got Node would be lying
about what it runs.

The switch does **not** claim that the two runtimes are identical. They are
not, and the differences are listed in `scripts/lib/runtime-capabilities.ts`
with the remedy for each:

| Capability | Node.js | Bun | What this repository does |
| --- | --- | --- | --- |
| `--env-file` | refuses a missing file | tolerates it | The launcher decides which files exist and hands only those to the runtime. |
| `--env-file-if-exists` | honoured | **silently ignored** | No script uses that spelling; the launcher's own option is `--nw-env-file`. |
| `--watch-preserve-output` | supported | does not exist | The watch flags are chosen per runtime. |
| `--use-system-ca` | supported | **silently ignored** | Font preparation always runs under Node. |
| `node:sqlite` | available | available | The adapter never calls `statement.close()`: statements are released by closing the database. Both runtimes now agree that the method is **absent** — Bun never had it, and Node.js removed it in 24.19. |
| `--watch` restart | a **new** process | a **new** process on Windows; the **same** process on POSIX | On POSIX Bun replaces the running process with a new image of the same program, so everything that process holds survives the restart. Windows has no `execve`, so Bun starts a new one there — and the two runtimes agree. |
| `--watch` and a role that ends its own work | the program **ends** when its event loop drains | the program **stays alive** on POSIX and on Windows | A role that has released everything it held ends its own process (`apps/api/src/server.ts`, `apps/api/src/persistence/notification-worker.ts`). Under Bun the watcher's file handle would otherwise keep it alive, and the chain would have to kill it. |
| `--watch` and an asynchronous shutdown | the watcher **waits** for it on POSIX | the watcher **does not wait** | Under Bun a reload replaces the process as soon as the signal arrives, so a shutdown that needs more than one turn is cut short and its report is lost. The report of a *real* shutdown — the one a supervisor asked for — is complete under both runtimes. On Windows neither runtime waits: a signal cannot be delivered to another process there. |
| `node:sqlite` on Windows | closes, and releases the file | closes, and releases the file | The defect that used to make this a difference (Bun left the file locked, `EBUSY`) is **fixed in Bun 1.4.5** and measured on the Windows runner. The API still **refuses to start** under Bun on Windows — as a policy, not a workaround: this repository's data layer has never been run under that combination. |
| `String.raw` with non-ASCII | correct | escapes to `\uXXXX` | No production code puts non-ASCII text inside `String.raw`. |
| Test runner | one process per file | one process, 5s timeout | The Bun runner restores Node's isolation and timeout. |

Two roles are **not** switched, and say so:

- the **Web development server** is a Vite process and stays on Node.js;
- **font preparation** runs under Node.js, because Bun ignores
  `--use-system-ca` and a cold font cache would not trust its upstream hosts.

The Web **production** server is switched like every other service: the image
carries both runtimes and `RUNTIME` chooses one (see
[portable stack](../operations/portable-stack.md)).

### 3.3 What the watcher's process model means for a role

The two runtimes' watchers do not merely differ in *how* they restart a
program — they differ in **which process** is the program, and that
difference reaches the roles' shutdown.

| | Node.js | Bun (POSIX) | Bun (Windows) |
| --- | --- | --- | --- |
| Where the program runs | a process of its own | **the watcher's own process** | a process of its own, but the watcher keeps it alive |
| A role whose work is done | the program ends when its event loop drains | the program **stays alive** — the watcher's file handle keeps the event loop alive | the program **stays alive** too, until the source changes |
| A reload | a new process is started, and the watcher **waits** for the old one to finish | the running process is **replaced at once**, so an asynchronous shutdown is cut short | the program is terminated and a **new** one is started |
| An asynchronous shutdown | the program gets the signal and takes the time it needs | the process is replaced mid-shutdown | **neither runtime waits**: a signal cannot be delivered to another process on Windows, so `SIGTERM` terminates the program outright |

Three consequences, and each one is a rule the roles follow:

1. **A role that has released everything it held ends its own process.** This
   is not a workaround; it is the only thing that is true under both
   runtimes. The API does it in its terminate path
   (`apps/api/src/server.ts`), the notification worker after its cleanup
   (`apps/api/src/persistence/notification-worker.ts`). Under Node it changes
   nothing observable — the program would have ended anyway — and under Bun it
   is the difference between a chain that stops and a chain that has to kill.
   The same holds on Windows: Bun's watcher keeps the program alive there
   too, until the source changes.

2. **The report of a *reload* is not the report of a *shutdown*.** Under Bun a
   reload replaces the process as soon as the signal arrives, so the old run's
   asynchronous cleanup never finishes and never writes its report. The
   *supervisor's* shutdown is a different matter: the process is asked to
   stop, it finishes its cleanup, it writes its report, and it ends. The
   regression test
   (`apps/api/src/infrastructure/worker-watch-process.test.ts`) asserts
   exactly that split — a reload has to produce a second `worker_ready`, and
   the final `SIGTERM` has to produce a complete shutdown report and a clean
   exit.

3. **A role's last words have to leave the process.** `process.exit()` ends
   the process at once, and whatever the runtime still had buffered goes with
   it. Measured on both runtimes: a role that writes a few thousand log lines
   into a pipe whose reader is slow, and then ends its process, loses its
   last line. The roles therefore wait for their last write to leave before
   they end (`apps/api/src/infrastructure/process-output.ts`), bounded by their
   own cleanup budget so the wait can never outlive the supervisor.

   The wait covers the role's **two** output streams and covers them
   **together**: a shutdown report is written to the **error** stream, so
   the wait ends when the *last* stream has emptied — not when the first
   one has.

The differences are not written here from memory: `pnpm runtime:capabilities`
measures them, and the `watch-exit` capability is the one that covers this
section.

### 3.4 The runtime declaration, and how it is checked

`pnpm runtime:inventory` prints the declaration — every process in this
repository that runs under a runtime, whether the deployment chooses that
runtime, the event it announces itself with, and the fields that event
carries:

```text
The HTTP API — switchable (RUNTIME=node|bun)
    entry point   apps/api/src/server.ts
    announces     api.runtime_identity
    fields        runtime, runtimeVersion, runtimePath
```

The command also **checks** it: a role whose event name is no longer in the
file it names has drifted, and the command says so and exits non-zero. A
declaration nobody checks is a comment.

`pnpm runtime:doctor --json` prints the same kind of report for the machine
rather than for the repository: which runtimes are installed, which
combinations are refused on this platform, and whether the requested runtime
is usable.

Every process states its runtime once at startup, in a structured event whose
*name* is the same under both runtimes, so the parity check still compares
like with like:

| Process | Event | Fields |
| --- | --- | --- |
| API | `api.runtime_identity` | `runtime`, `runtimeVersion`, `runtimePath` |
| API (SQLite) | `api.sqlite_runtime` | `runtime`, `platform`, `usable`, `missingCapabilities` |
| Notification worker | `worker_started` | `runtime`, `runtimeVersion`, `runtimePath` |
| Web | `server_listening` | `runtime`, `runtimeVersion`, `runtimePath` |

The Web used to log `node: process.version`, which under Bun carries Bun's
*emulated* Node.js version — a log line naming the wrong runtime. The field
is now called `runtime`, and the emulated version is kept beside it as
`nodeCompatVersion`.

Environment knobs: `HOST`, `PORT`, `WEB_HOST`, `WEB_PORT`, `DATABASE_PROVIDER`,
`DATABASE_URL`, `DATABASE_PATH`, `DATABASE_AUTO_MIGRATE`, `AUTH_JWT_*`,
`AUTH_REGISTER_IP_LIMIT`, `NO_WAVE_BUILD_VERSION`, `ARTICLE_TOMBSTONE_RETENTION_DAYS`, `API_BASE_URL`,
`OUTBOX_HEALTH_HOST`, `OUTBOX_HEALTH_PORT`, `DEV_RECOVERY_TIMEOUT_MS`,
`SHUTDOWN_GRACE_MS`, `SHUTDOWN_CLEANUP_MS`, `API_TIMEOUT_MS` (see
[upstream timeouts](../architecture/web-upstream-timeouts.md)),
`WEB_DEV_ALLOWED_ORIGINS`, `TEST_DATABASE_URL`, `POSTGRES_PORT` (compose host
port), `NW_RUNTIME`, `NW_NODE_BINARY`, `NW_BUN_BINARY`. Every one is
documented in `.env.example`.

## 4. What the probe asserts

| Step | Endpoint | Proves |
| --- | --- | --- |
| `api-health` | `GET /health` | The API process is listening (no database involved). |
| `api-ready` | `GET /ready` | The configured adapter (SQLite or PostgreSQL) answers. |
| `rest-list` | `GET /api/v1/articles` | Routing, locale parsing and the read path. |
| `auth-register` | `POST /api/v1/auth/register` | JWT configuration is valid and identity writes land. |
| `profile-write` | `PUT /api/v1/me/profile` | Bearer authentication and an authorised write. |
| `article-publish` | `POST /api/v1/articles` | The publish path (after the profile prerequisite). |
| `public-read` | `GET /api/v1/articles/:slug` | Published content is anonymously readable. |
| `web-auth-proxy` | `POST :3000/api/auth/login` | Web -> API auth, the `Origin`/`Host` guard and the HttpOnly cookie boundary. |
| `web-render` | `GET :3000/articles/:slug` | The Web server reached `API_BASE_URL` and rendered API data (the title must appear in the HTML). |
| `web-comment-proxy` | `GET :3000/api/articles/:slug/comments` | The browser-facing same-origin proxy path. |

The numbering is the debugging order: fix the lowest failing layer first. A 503
on `auth-register` while `api-ready` passes is almost always the JWT secret; a
`web-render` failure while the API steps pass is almost always `API_BASE_URL`.

### 4.1 Publishing visibility without mail

Email verification does **not** gate publishing: `authoring-workspace.tsx`
offers the verification button, but an unverified account can still write and
publish. A work that the writing desk reports as published is usually invisible
for one of these reasons instead:

1. **No author profile (legacy accounts).** Registration now creates a default
   profile in the same transaction, but an older account can still have none. The
   API then returns `author: null`, and `mapArticle()` in
   `packages/web-ui/src/lib/api-content.ts` filters that article out of every
   public list and page. The writing desk shows "未设置" and can create one.
2. **The Web app is reading fixtures.** Without `API_BASE_URL`, the Web process
   renders its static fixture registry rather than the API that stored the work.
3. **Locale mismatch.** The writing desk currently hard-codes `locale: "zh-CN"`,
   so a newly published work appears at `/articles/...`, not `/en/articles/...`.
4. **Home is curated.** The home shelf is editor-selected; the archive
   (`/articles`) is the reliable "all published works" view.

`pnpm verify:publish` proves all four boundaries without a mail service. It
starts a disposable SQLite stack on free loopback ports with a random JWT secret,
assembles only the documented portable-stack environment (no `MAIL_*`), then:

- registers a disposable, unverified account;
- reads back the default author profile created by that registration;
- publishes through the same `/api/authoring/articles` proxy the desk uses;
- reads the article anonymously from the API detail and list endpoints;
- asserts the server-rendered article page and archive contain the title/body;
- prints the API, article and archive URLs.

By default it stops the processes and removes the temporary database. Use
`--keep` to leave the stack up and open the printed links,
`pnpm --silent verify:publish --json` for pure machine-readable output,
`--timeout <ms>` to widen cold-start budgets, or `--database-path <file>` to
keep the SQLite file. To verify an existing chain instead of starting one, pass
`--api-url` and `--web-url` together. The command never calls
`/api/v1/auth/verify-email`, `/api/v1/auth/forgot-password` or
`/api/v1/me/email-verification`.

## 5. PostgreSQL locally

```sh
pnpm db:up                  # postgres:17-alpine, health check, no_wave_dev + no_wave_test
pnpm setup:local --force --postgres
pnpm db:migrate
pnpm dev
```

`compose.yaml` publishes `POSTGRES_PORT` (default 5432) and creates two
databases:

- `no_wave_dev` — what the API uses (`DATABASE_URL`);
- `no_wave_test` — reserved for the integration tests. Uncomment
  `TEST_DATABASE_URL` in `.env.local` for `pnpm --filter @no-wave/api test:integration`,
  which reads that file. The root `pnpm test` deliberately does not load env
  files; export `TEST_DATABASE_URL` explicitly to include PostgreSQL there.

The credentials are throwaway local values. Never point `.env.local` at a shared,
staging or production database: the probe writes data. `pnpm setup:local --postgres`
uses the local compose URL and ignores an external `DATABASE_URL` inherited from
the shell; `pnpm dev` also warns when `DATABASE_URL` or `DATABASE_URL_UNPOOLED`
points to an external host. If that happens, unset both variables and regenerate
`.env.local` with `pnpm setup:local --force --postgres`.

`DATABASE_URL_UNPOOLED` is for deployment migrations (for example Neon's direct
connection), not for the local development loop. Leave it unset locally.

## 6. Verification levels

| Level | Command | Runtime | Needs Docker |
| --- | --- | --- | --- |
| Unit | `pnpm test` | seconds | no (PostgreSQL suites skip themselves) |
| Type | `pnpm typecheck` | seconds | no |
| Route smoke (Web, fixtures) | `pnpm test:routes` | ~1 min | no |
| Persistence integration | `TEST_DATABASE_URL=... pnpm --filter @no-wave/api test:integration` | ~1 min | PostgreSQL |
| Local chain | `pnpm check:local` | seconds | only for the PostgreSQL profile |
| Publish visibility (mail-free) | `pnpm verify:publish` | ~1 min | no |
| CI | `.github/workflows/ci.yml` | ~30 s per chain leg | GitHub service container |

The CI `local-dev-chain` job runs exactly the documented commands —
`pnpm dev --check --exit` (SQLite) and `pnpm dev --api-only --check --exit`
(PostgreSQL) — so the developer path and the CI path cannot drift apart. The
`verify` job also runs `pnpm --silent verify:publish --json`, so the mail-free
publish path is part of the required-checks gate.

The `bun-dev-chain` job runs the same two commands with the runtime switched
— `pnpm dev --runtime bun --check --exit` and
`pnpm dev --runtime bun --api-only --check --exit` — so the chain is a gate
under Bun as well as under Node. The chain is where the two runtimes'
process models meet (§3.3): the tests start a role directly, and the chain
starts it through a watcher, so a difference in the watcher's process model
is invisible to the test suite. It was invisible for long enough to reach a
developer's terminal.

The `bun-pilot` job runs the test suite under Bun's runner, with the same
file list as Node's, so the two runners cannot disagree about what runs. It
also runs `pnpm runtime:business-parity` — once on SQLite and once on
PostgreSQL — so the **business** layer is compared under both runtimes in CI
and not only on someone's laptop. The other comparisons in that job
(`runtime:parity`, `runtime:web-parity`, `runtime:api-wire-parity`) compare
**answers**; this one compares the **state** each runtime leaves behind, which
is the only way to see a difference that only exists because of order.

The `windows-capabilities` job measures the two runtimes **on Windows**,
where the platform's own limits change the answer — a signal cannot be
delivered to another process there, so no watcher waits for a finished
shutdown. It is inside the one required gate, because the table of
differences is what the whole capability model rests on, and a
difference only Windows can see is a difference nobody wrote down until
the job said so. Its failures are written as **annotations**: the log
and the artifact storage have both answered with an EOF, and a pull
request comment needs a pull-request event the job does not have — so
the annotation is the only channel that always answers.

`pnpm test` runs the tooling's own unit tests
(`scripts/lib/local-dev-config.test.ts`, `scripts/local-dev-check.test.ts`,
`packages/web-ui/src/lib/dev-origins.test.ts`) on every run, so the environment rules and
the probe's skip semantics cannot silently regress.

## 7. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `AUTH_JWT_SECRET is N bytes` from `pnpm dev` | Secret shorter than 32 bytes. | `pnpm setup:local --force`. |
| Two browsers on this machine share one login/quota bucket, or anonymous views merge | `.env.local` has no `BFF_CLIENT_ADDRESS_SECRET`, so the API sees the Web's socket address for every visitor. | `pnpm setup:local --force` (the generated file carries a bridge key); see §2.7. |
| Auth routes return `503 SERVICE_UNAVAILABLE` without a startup error | The API is running with a missing/short secret (the REST layer masks it). | Restart with a valid secret; `pnpm dev` now checks this. |
| `DATABASE_URL is required when DATABASE_PROVIDER=postgres.` | PostgreSQL selected without a URL. | `pnpm db:up` and set `DATABASE_URL`, or switch to SQLite. |
| `SQLite schema is not current` | Never migrated after checkout. | `pnpm db:migrate`. |
| `Port ... is unavailable` | A previous API/worker/Web process is still running. | Stop it, or change `PORT` / `OUTBOX_HEALTH_PORT` / `WEB_PORT`. |
| The dev server refuses a second start | One dev server per app directory. | Stop the other one; do not run two `pnpm dev`s. |
| `web-render` fails, API steps pass | The Web app is serving fixtures (`API_BASE_URL` unset) or cannot reach the API. | Set `API_BASE_URL=http://127.0.0.1:4000` in the root `.env.local`, restart `pnpm dev`. |
| Page loads unstyled from another device | The dev server's host allowlist. | Add the hostname to `WEB_DEV_ALLOWED_ORIGINS`. |
| `fetch failed` against `localhost` | `localhost` resolved to `::1` while the API listens on IPv4. | Use `127.0.0.1` in `API_BASE_URL`. |
| `pnpm dev` warns about an external database | A Neon/shared `DATABASE_URL` or `DATABASE_URL_UNPOOLED` is exported in the shell or left in `.env.local`. | Unset both variables and run `pnpm setup:local --force` (or `--force --postgres`). |
| Web page 404 for an article you just created | Created without `publish: true`, or no author profile. | Update the profile, publish the article (the probe shows the full sequence). |
| Writing desk says published, but public pages are empty | Missing author profile, Web fell back to fixtures, or `/en/articles` was opened. | Run `pnpm verify:publish`; set `API_BASE_URL`, write the profile, and open `/articles`. |
| `429 RATE_LIMITED` in the probe | 20 registrations per IP per hour. | Wait, or use `--read-only`. |
| `image upload returns 503` | `MEDIA_S3_*` is not configured. | Expected; see [Web authoring operations](../operations/web-authoring.md). |
| Under Bun, `pnpm dev` hangs at "Stopping API, notification worker and web together…" | The role did not end its own process, so the supervisor waits out its shutdown budget and then kills it. | The roles end themselves after their cleanup (`apps/api/src/persistence/notification-worker.ts`); if you see this, the role is failing before it gets there — run the chain with `--runtime node` and read the role's own report. |
| `test:integration` fails with `Media materialization audit encountered unsupported or oversized data.` (`INVALID_DATA`) | The PostgreSQL cluster was initialised with `server_encoding = SQL_ASCII` — a hand-rolled `initdb` without `--encoding`, unlike `postgres:17-alpine`. The media audit and comparison refuse to decode rows they cannot prove are UTF-8. | Re-create the cluster with `initdb --encoding=UTF8 --locale=C`, or use `pnpm db:up`. Check with `SHOW server_encoding`. |

## 8. Known limits

- `pnpm check:local` asserts the *chain*, not the UI: layout, motion, WebGL and
  accessibility still need a human or a browser test.
- Mail-dependent email verification and account recovery are implemented but
  switched off until `MAIL_ENABLED` is set; `pnpm verify:publish` deliberately
  proves that publishing works with mail off, while the recovery flows themselves
  remain uncovered by that probe. The notification worker can be started manually
  with `pnpm --filter @no-wave/api worker:notifications`.
- GitHub Actions is the only supported CI gate; the incomplete GitLab pipeline
  was removed. Forks using another provider must implement all required jobs.
- Windows is supported by the scripts (no shell operators in `package.json`, no
  POSIX-only flags), but the documented commands are exercised on Linux/macOS in
  CI.
- Under Bun, a **reload** cuts an asynchronous shutdown short: the watcher
  replaces the running process as soon as the signal arrives, so the old run's
  shutdown report is never written (§3.3). The report of a supervisor's
  shutdown is complete under both runtimes, and the regression test asserts
  that split.

## 9. Durable notification verification

The default dev chain is tested against real SQLite and PostgreSQL by
`scripts/dev-notifications.test.ts`: three roles, one persisted message, an
identical idempotent retry, recipient-only notification within 2 seconds of the
commit acknowledgement, anonymous denial and complete process/port shutdown.
`pnpm test:notification-delivery` repeats the HTTP delivery contract against an
already running **disposable** stack (`SMOKE_API_URL`, optional
`SMOKE_WORKER_URL`); it creates three accounts and a private conversation, so do
not point it at production. Container CI uses the same HTTP probe, not a fake
in-process drain. [ADR 0040](../architecture/decisions/0040-notification-service-operations.md)
and the [worker runbook](../operations/notification-worker.md) define health,
backlog thresholds, bounded shutdown and same-image role dispatch.

## 10. Restricted networks and custom CA certificates

`pnpm test` starts by running `pnpm fonts:prepare`, which restores the pinned
font subset from the local cache (`scripts/fonts/` / `.cache/`) when present,
and otherwise downloads pinned Google Fonts blobs from `raw.githubusercontent.com`
(falling back to `api.github.com`) with strict SHA-256 verification.

If your environment sits behind a TLS-inspecting corporate proxy or uses a
custom root CA, Node's bundled trust store may reject the upstream certificate
with `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `SELF_SIGNED_CERT_IN_CHAIN`:

- **Use the operating system trust store** (Node 22.15+ / 24+):

  ```sh
  NODE_OPTIONS=--use-system-ca pnpm fonts:prepare
  ```

- **Or supply an explicit PEM bundle**:

  ```sh
  NODE_EXTRA_CA_CERTS=/path/to/corporate-ca.pem pnpm fonts:prepare
  ```

Once the local font cache is populated, subsequent `pnpm fonts:prepare` and
`pnpm test` runs verify the cached files offline without contacting GitHub.
