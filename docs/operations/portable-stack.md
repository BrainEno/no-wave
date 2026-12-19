# One portable command: the whole stack on plain Node.js

Status: active

> The host-side half of deployment qualification — sleep/wake, cold starts on a
> real instance, log drains, the platform's shutdown signal — is in
> [Host qualification](host-qualification.md). Nothing there has been run
> against a host yet.

`pnpm stack:start` and `pnpm stack:check` bring up the entire application —
database migration, API, React Router Web server — on a standard Node.js
runtime, using only the environment variables documented in `.env.example`.
Nothing in the path depends on Vercel, on a Next.js adapter, or on a platform
service binding.

This is Phase 6, item 1 of the [frontend portability
migration](../archive/frontend-portability-migration.md): the step that turns
"the migration target works" into "nobody needs the platform binding".

## The two commands

```sh
pnpm stack:start     # build, migrate, start, then keep running until Ctrl+C
pnpm stack:check     # build, migrate, start, probe, stop, exit non-zero on failure
```

Both are the same program, `scripts/portable-stack.ts`. `stack:start` prints
the two URLs and waits; `stack:check` runs a ten-step probe, prints a report and
exits `1` if any step failed (`2` for a bad command line). Use `stack:start`
when you want to click around, `stack:check` when you want an answer.

What the command does, in order:

1. `pnpm --filter @no-wave/web-rr build` — the React Router production build, so
   the command works from a clean checkout.
2. `node apps/api/src/persistence/migrate.ts` — the explicit migration step.
   Migrations are never automatic, and this command does not make them so.
3. `node apps/api/src/server.ts` — the API.
4. `node apps/web-rr/server.ts` — the Web server: a plain Node.js process with no
   platform adapter. That is the point: the command proves portability.
5. `node apps/api/src/persistence/notification-worker.ts` — only with
   `--worker`. The default is the cardless path instead: the probe writes a
   direct message, the outbox holds it, and a one-shot `notification-drain.ts`
   delivers it — the shape a free host schedules. The long-lived worker is what a
   self-hosted deployment runs. Both resolve the configured provider the same way
   the API does, so this works against SQLite as well as PostgreSQL.

Ports are reserved on ephemeral ports, so several stacks — yours, a CI job, a
second branch — can run at once without colliding.

| Flag | Effect |
| --- | --- |
| `--keep` | Do not stop the processes after the probe (`stack:start` sets this). |
| `--json` | Print the report as JSON instead of a table. |
| `--database-url=<dsn>` | Use this PostgreSQL DSN instead of SQLite. |
| `--database-path=<file>` | Use this SQLite file instead of a throwaway one. |
| `--worker` | Start the long-lived notification worker (PostgreSQL only) instead of relying on the one-shot drain. |
| `--runtime <node\|bun>` | Run the whole stack — build, migration, API, Web and worker — under that runtime. `--nw-runtime` is the launcher's own spelling and means the same. |
| `--help` | Print usage. |

Any other argument is a usage error (exit `2`), not a silent default.

The runtime is a deployment decision, so the stack checks the combination it
was asked for **before** it builds the Web app, migrates the database or
starts a process. Bun on Windows with SQLite is refused there, with the
reason and the way out: that is the combination the API itself refuses
([ADR 0061](../architecture/decisions/0061-runtime-migration-phase-6-data-layer-web-tier-and-install-integrity.md)).
The refusal has the API's scope — with `--database-url` the stack runs
PostgreSQL, which the API does not refuse.

## The environment contract

Every child process receives **the operating-system minimum plus its own role
variables, and nothing else**. The whole point of the command is that the stack
runs on what it is told, so a variable the developer's shell happens to export
is not allowed to be the reason it works.

**Inherited from the parent process (OS minimum):**
`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TEMP`, `TMP`,
`SystemRoot`, `COMSPEC`, `LANG`, `LC_ALL`.

**Supplied by the command (the portable set, all documented in `.env.example`):**

| Variable | Role | Value the command chooses |
| --- | --- | --- |
| `DATABASE_PROVIDER` | all | `postgres` when a DSN is configured, otherwise `sqlite` |
| `DATABASE_PATH` | all | a throwaway file under the temp dir, or your documented `DATABASE_PATH` |
| `DATABASE_URL` | all | the DSN, when configured |
| `DATABASE_URL_UNPOOLED` | all | the same DSN (pooler-neutral) |
| `AUTH_JWT_SECRET` | all | see below |
| `BFF_CLIENT_ADDRESS_SECRET` | API, Web only | explicit value, or a separate random key generated once per run; empty disables |
| `TRUSTED_PROXY_HOPS` | API | `0` when the bridge is enabled |
| `WEB_TRUSTED_PROXY_HOPS` | Web | `0` when the bridge is enabled (this command has no external ingress) |
| `AUTH_JWT_ISSUER` | all | the Web origin the command chose |
| `AUTH_JWT_AUDIENCE` | all | `no-wave` |
| `PORT` | API, Web | the reserved port for that role |
| `HOST` | API, Web | `127.0.0.1` |
| `API_BASE_URL` | Web | `http://127.0.0.1:<api port>` |
| `SITE_URL` | Web | `http://127.0.0.1:<web port>` |

`DATABASE_URL`, `DATABASE_PATH`, `AUTH_JWT_SECRET` and
`BFF_CLIENT_ADDRESS_SECRET` are read from your environment first; the rest are derived. Because every name above must appear in
`.env.example`, `scripts/portable-stack.test.ts` fails when the command starts
relying on an undocumented variable — the documentation is a tested property,
not a promise.

**Deleted from every child environment (the platform set):**
`API_SERVICE_URL`, `API_GRAPHQL_URL`, `VERCEL`, `VERCEL_URL`, `VERCEL_ENV`,
`VERCEL_REGION`, `VERCEL_GIT_COMMIT_SHA`.

### Why deletion rather than an empty value

`API_SERVICE_URL` is Vercel's private service binding: the Web app used to fall
back to it when `API_BASE_URL` was unset. A deployment that needs it cannot run
anywhere else, so "关掉 `API_SERVICE_URL` 一切照常" has to be demonstrated, not
asserted. Deleting the variable is stronger than emptying it: an empty string
still proves a code path was taken to ignore it, while absence proves no code
path read it. The probe's last check, `no-platform`, reports that all seven
names are absent from a live child's environment.

Setting them anyway changes nothing:

```sh
VERCEL=1 API_SERVICE_URL=http://127.0.0.1:9 pnpm stack:check
# → 9 passed, 0 failed, 1 skipped; no-platform: 7 platform variables absent
```

The URL above points at a closed port. If anything in the stack read the
binding, the run would fail. It does not.

### `AUTH_JWT_SECRET` is never fatal

A missing secret is replaced by `randomBytes(48).toString("hex")` and one
warning: the stack starts, and no session survives a restart. A supplied secret
shorter than 32 characters is replaced too, because the API refuses short ones.
Set `AUTH_JWT_SECRET` (or run `pnpm setup:local`) when you want sessions to
outlive the command.

## Visitor address provenance

A browser → Web BFF → API chain needs an authenticated address bridge; the API's
socket alone identifies the Web server. This is opt-in for separately managed
processes. Use the same server-only `BFF_CLIENT_ADDRESS_SECRET` on Web and API,
generated independently of `AUTH_JWT_SECRET` (at least 32 random bytes encoded as
hex; accepted configuration length 32–512 non-whitespace ASCII characters).
Supply it through your host's secret facility, not a public build variable.
Neither the key nor proof headers belong in request/debug logs.

For a **directly observed Web visitor**:

| Role | Configuration |
| --- | --- |
| Web | `BFF_CLIENT_ADDRESS_SECRET` from the secret facility; `WEB_TRUSTED_PROXY_HOPS=0`; existing `API_BASE_URL` |
| API | the same `BFF_CLIENT_ADDRESS_SECRET`; `TRUSTED_PROXY_HOPS=0` |

For **one reviewed appending ingress before Web**, keep the API configuration
above, set Web `WEB_TRUSTED_PROXY_HOPS=1` and
`WEB_TRUSTED_PROXY_PEERS=<literal ingress IP or narrowly scoped CIDR>`. For two
proxies use `2` and name both the observed socket peer and the intermediate
proxy. Every intermediate must match. Each proxy must append the peer it actually
observed or safely overwrite incoming forwarding input. Never copy an incoming
XFF unchanged and call that an appending ingress. `/0`, hostnames, zone IDs,
more than 32 entries and over-4096-character lists are rejected at startup.
A container port mapping does not itself establish a forwarding header or a hop.

The same reviewed ingress list also gates **HSTS**, even with BFF signing disabled.
Append a matching `http`/`https` observation to `X-Forwarded-Proto` at every
trusted hop; the selected protocol and address suffix must both be complete.
For two hops a visitor TLS connection followed by internal HTTP is represented
as `X-Forwarded-For: <visitor>, <first-proxy>` and
`X-Forwarded-Proto: https, http`. Every intermediate address and the socket peer
must be explicitly trusted. Arbitrary browser prefixes, `Forwarded`, Host and
`SITE_URL=https:…` do not establish TLS. Unknown/malformed evidence cannot grant
HSTS, and internal proxy TLS does not prove the visitor used HTTPS. If an ingress
cannot provide this contract, set HSTS at the reviewed TLS terminator instead of
broadening peer trust. The app sends `max-age=31536000`, without preload or
includeSubDomains. This is separate from the unchanged Secure-cookie contract.
See [ADR 0039](../architecture/decisions/0039-browser-security-policy.md) for
hash-based CSP, the 8 MiB / 6 s HTML buffer and its first-byte latency tradeoff.

Unknown peers and malformed/incomplete/oversized chains fall back to the Web
socket. Browser-written `Forwarded`, `X-Real-IP`, XFF prefixes and private bridge
headers are not relayed as authority. Every upstream call gets a fresh,
method/path/query-bound HMAC. In bridge mode the API refuses nonzero legacy
`TRUSTED_PROXY_HOPS`; otherwise an invalid proof could recover authority via XFF.
The dev CLI and production Node entry use the same socket policy. The runtime
container already includes the native `web-http` source entry; configure keys at
runtime, not while building assets.

**Verify behavior before exposure:** from two real source addresses through the
actual ingress, read one article anonymously: each address contributes once,
repeating either does not. Check the persisted API counter. Exhaust one client's
login/create IP quota and prove another remains independent, without increasing
any production quota; moving an account to another IP must not reset its user
quota. Repeat with forged forwarding/private headers and overlapping requests.
The regression suite uses real TCP `localAddress` peers, a real appending edge,
production and dev Web processes, the API and persistent SQLite data. Browser
coverage uses Chromium's actual cookie jar for author self-views and different
logged-in readers sharing one NAT; it does not manually forge their Cookie header.

**Failure/rollout:** with neither side configured, the old BFF peer bucket remains.
One configured side, mismatched keys, stale clocks (more than 30 seconds), or bad
proofs also fall back to the API socket: `/healthz` may still succeed, so it is not
proof of attribution. Invalid configured key/trust policy fails startup without
printing the value. Synchronize Web/API clocks and use TLS/trusted private
transport. An approved key change must coordinate both tiers; there is no
multi-key grace period. Keys grant provenance only, never login or ownership.
No configuration has been applied to a live deployment by this change.

`pnpm stack:check`/`stack:start` generate one separate per-run bridge key unless an
explicit value (including empty to disable) is supplied. Their API and Web roles
receive the same key with zero proxy hops; the worker never receives it. Isolated
browser fixtures likewise generate a separate key and discard any inherited
proxy policy. Live refresh credentials use database-confirmed stable-session
120/15-minute buckets; unknown credentials keep the 120/IP/15-minute fallback.
Explicit and automatic BFF refresh share the same process-local ledger even
when the access cookie is omitted, and propagate 429/normalized Retry-After
without clearing cookies. These complete the remaining #314/#324 refresh work;
no production rate is raised.

**Multi-replica warning:** the default ledger is in-memory in one Web process.
The explicit `ApiProxyConfig.refreshCoordinator` port is not an installed
external service or an environment toggle. Review stable session routing or
provide an external atomic coordinator/result store before multiple Web replicas
serve the same refresh generation; test claim loss/outage and protect token
results. This change does **not** implement or close #318 and does not authorize
a rollout. See [ADR 0025](../architecture/decisions/0025-browser-session-refresh-protocol.md)
and [ADR 0027](../architecture/decisions/0027-client-address-behind-a-proxy.md).

## The probe

`stack:check` probes over HTTP only — it never imports application code, so what
it proves is what a browser would see. Steps run from the lowest layer up, and
the report prints a remedy for each failure.

| Step | What it proves |
| --- | --- |
| `api.health` | the API process answers `GET /health` |
| `api.ready` | the API reached the database (`GET /ready`) |
| `web.home` | the Web app renders server-side, with a title and the site shell |
| `identity.register` | two accounts register and the author's profile is created |
| `web.auth` | login sets HttpOnly cookies, the session resolves, no token in the body |
| `web.authoring` | the writing desk publishes an article through the same-origin proxy |
| `web.article` | the published page is server-rendered HTML containing the title |
| `web.comments` | a second reader comments and reads the comment back |
| `outbox.drain` | a reader's direct message is delivered by a one-shot drain outside the Web server (PostgreSQL only) |
| `no-platform` | none of the seven platform variables is present in a live child |

Each step reports `pass`, `FAIL` or `skip`. `outbox.drain` skips on SQLite —
the durable outbox is a PostgreSQL table — so a SQLite run ends with `9 passed,
0 failed, 1 skipped`; a PostgreSQL run reports ten passes and also exercises
`notification-drain.ts`, the one-shot path a cardless host schedules.

## PostgreSQL

```sh
pnpm db:up                                   # postgres:17-alpine from compose.yaml
pnpm db:up
DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5432/no_wave_dev' pnpm stack:check
```

When `DATABASE_URL` is set the provider flips to `postgres`, `DATABASE_PATH` is
dropped from the child environment, and the probe gains its tenth step: a reader
opens a conversation with the author and writes into it, the message sits in the
outbox, one `notification-drain.ts` run delivers it, and the author's inbox —
read through the Web tier's same-origin proxy — goes from 0 to 1. Nothing in the
Web server delivered it; that is what makes the free-host model (a scheduler
invoking the drain) something CI proves rather than assumes. Pass `--worker` to
run the long-lived worker instead.

## Continuous integration

CI runs the command on both providers, in the `portable-stack` job of
`.github/workflows/ci.yml`. The job sets no platform variable at all, so a
Vercel binding cannot be what makes CI green. On the PostgreSQL leg the job also
covers the outbox drain, which no local SQLite run can.

## What this command does *not* do

- It does not build a container image — [the images](#container-images) are
  built by CI, not by this command. Running one needs `docker`, which the
  command deliberately does not require.
- It is not a deployment. `pnpm dev` is still the developer path; this command is
  the proof that nothing in the stack needs a platform to run.
- It does not send mail. The outbox check is an in-app notification; account mail
  stays switched off until an operator sets `MAIL_ENABLED` — see [Account
  mail](mail-setup.md).
- It does not deploy anything. Cold-start numbers in the report are a laptop's;
  the host-side procedure is [Host qualification](host-qualification.md).
- It does not touch a deployment, DNS entry or production database. Running it
  needs no account anywhere.

## Container images

Two images, both built from the repository's single lockfile, both plain
`node:24-alpine`:

| Image | File | Build | Serves |
| --- | --- | --- | --- |
| API | `apps/api/Dockerfile` | production dependencies only | `node apps/api/src/server.ts` (or Bun, see below) |
| Web | `apps/web-rr/Dockerfile` | two stages: build with devDependencies, then production dependencies only | `node server.ts` (or Bun, see below) |

Both files are built by the `container-image` CI job, which then runs them on one
network and probes them over HTTP — the images are exercised, not just built. The
API image was called `Dockerfile.vercel` until [ADR 0029](../architecture/decisions/0029-one-deployment-path.md)
retired the platform manifest that referenced it; the file never contained
anything Vercel-specific, and the rename removed the last name that said
otherwise.

**Both images can serve under either runtime.** Each image carries **both**
runtimes — Node.js from the base image, and Bun installed from the official
release artifact, pinned by the artifact's SHA256 and verified after download,
so a changed or truncated download fails the build instead of shipping. (The
API image is Alpine, so it takes the musl build; the Web image is Debian, so
it takes the glibc build. The digest is the one of the asset that matches the
base image.) The deployment chooses with one environment variable:

```sh
docker run --rm -p 4000:4000 -e RUNTIME=bun no-wave-api
docker run --rm -p 3100:3100 -e RUNTIME=bun no-wave-web-rr
```

`RUNTIME` defaults to `node`, and an unknown value is refused with a
sentence instead of a shell error. The **health check runs under the same
runtime that serves** (`apps/api/healthcheck.mjs`, `apps/web-rr/healthcheck.mjs`),
so the container's health verdict comes from the runtime that is actually
serving rather than from a second process that may disagree. The probes are
files instead of strings in the Dockerfiles for the same reason: the same
file runs in the image and in the repository's own guard, which executes it
under every runtime the machine has.

**The install has to be the same under either installer.** pnpm applies the
three patches in `patches/` — they swap the bundled glob implementation for
the repository's own `@no-wave/glob-match`. Bun's installer consumes the same
lockfile but has no equivalent of `patchedDependencies`, so it can install
**successfully** and leave a tree that does not match the lockfile, with
nothing saying so. `pnpm patches:check` closes that hole: it derives, from
each patch file, the file it changes and the line it adds, and then checks
that the **installed tree** contains that line. It also checks that the
patches in `patches/` and the references in `pnpm-workspace.yaml` are the
same set, because a patch nobody references is a patch nobody applies. CI
runs it in the `verify` job.

CI proves the Bun half rather than assuming it. The `container-image` job
starts the **same API image** a second time with `RUNTIME=bun` against its own
migrated database, requires the API to report `"runtime":"bun"`, probes
`/ready` from outside the container, and requires Docker's own health status
to reach `healthy`. It then does the same for the **Web image**: the Web tier
needs an API behind it to render a page, so the job starts a second API
instance, serves the Web under Bun against it, and requires the rendered page
(200), an unknown route (404) and the health check (healthy).

The Web tier is a service of this repository, so it belongs on the same
switchable surface as the API. The Web **development** server stays on Node.js:
that is a Vite process, not this repository's service.

**Why the Web image has two stages.** The build needs `vite`, `@react-router/dev`
and — because the application compiles the shared source tree in
`packages/web-ui/src` through the `@/*` alias — that tree's own dependencies
(Lexical, gsap); the runtime needs none of them. Installing production dependencies
only in the runtime stage is also a test of the dependency graph: anything
`server.ts` imports at boot has to be a real dependency. That test caught a real
defect — `@react-router/node` was a devDependency even though the production
server imports `createRequestListener` from it, so a `--prod` install produced
an image that could not start. It is a `dependency` now.

**Running it.** The container's entrypoint needs no platform variable:

```sh
docker build -f apps/web-rr/Dockerfile -t no-wave-web-rr .
docker run --rm -p 3100:3100 \
  -e API_BASE_URL=https://api.example.example \
  -e SITE_URL=https://www.example.example \
  no-wave-web-rr
```

`PORT` defaults to 3100 and `HOST` to `0.0.0.0`. The server starts from
`/app/apps/web-rr` because `server.ts` resolves `RR_BUILD_DIR` and
`RR_SERVER_BUILD_DIR` relative to the working directory — the same reason
`pnpm --filter @no-wave/web-rr start` runs from the application directory.
Migrations are never run by the image; they are an explicit step, inside a
container as much as on a host.

**How it is verified.** The CI `container-image` job builds both images, starts
them on one network — the Web container reaching the API through `API_BASE_URL`
alone — and probes them from outside: `/health` and `/ready` on the API, and the
home page (200, server-rendered title, site shell) plus a 404 on an unknown
route from the Web container. No image is built inside this repository's
sandbox, so those assertions are the only evidence that the images work, and
they run on every pull request.

The same job also measures the Web container's cold start (`docker run` to the
first answered request) and starts it again after `docker stop`, which is the
closest available analogue of a free instance waking up — and, because
`docker stop` sends SIGTERM, it exercises the server's graceful shutdown on the
way.

### API container: identity, storage and readiness

The API image runs as `node` (UID/GID 1000 in the upstream image), listens on
unprivileged port **4000** by default, and probes `GET /ready` on its configured
`PORT`. A successful HTTP probe changes Docker health to `healthy`; an invalid
authentication configuration, unavailable persistence, timeout or non-2xx
response causes the check to fail. The process still requires a migrated schema
and a valid JWT configuration before startup. Docker health is a signal to the
orchestrator, not an automatic restart policy.

SQLite defaults to `/var/lib/no-wave/no-wave.sqlite` inside the image. The image
creates that directory for the non-root user, so Docker initializes a **new named
volume** with the right ownership. Migrate the database with the same image,
volume, `DATABASE_PATH` and UID before starting the API; do not run migrations
as root and leave root-owned files behind. SQLite also needs to create `-wal` and
`-shm` files, so the directory, not just the database file, must be writable.
For a bind mount or an existing volume, arrange ownership/permissions for UID
1000 on the host first. Never solve a permission error by making the database
world-writable. Back up existing data before changing its ownership or location.
PostgreSQL deployments do not need a SQLite volume.

Existing deployments that routed traffic to container port 80 must update their
service/container port and API URLs to 4000 (or deliberately set `PORT` and
provide a compatible host configuration). The published host port can remain 80
or 443 at the proxy; it need not match the unprivileged internal port. The CI
image test runs migrations as `node` against a named volume, checks both image
and running-process identity, and waits for Docker's health status to become
`healthy` in addition to the HTTP smoke test.

### Web response compression

The standalone Node Web server negotiates Brotli, gzip or deflate for Vite's
JavaScript/CSS assets and anonymous, public HTML. It streams compressed bodies
and sets `Vary: Accept-Encoding`; the public HTML variant also varies by Cookie
and Authorization. The uncompressed representation remains available to clients
that do not advertise a supported encoding. Payloads below 1 KiB and already
compressed responses are left alone. The server honors `Cache-Control:
no-transform` and never compresses responses carrying `Set-Cookie`, private or
no-store responses, API responses, or non-success responses.

HTML requested with a Cookie, Authorization header or query string is left
uncompressed: this avoids mixing per-request or reflected data and secrets in a
compressed stream. Static JS/CSS are not personalized and remain compressible
when cookies are present. This conservative policy trades some transfer savings
for safety; in particular authenticated page loads and searches do not benefit.
Any proxy or CDN that adds compression must preserve these restrictions as well
as `Vary` and must not compress an already encoded body. TLS and caching remain
separate responsibilities of the host.

CI builds and starts the production server and checks raw HTTP bytes for HTML,
JS and CSS with gzip and Brotli, including decompression and private-response
exclusions. Additional socket-level tests cover encoding quality values, HEAD,
small bodies, pre-encoded responses, `Vary`, and streaming. This means a host
without a compression proxy still delivers the eligible resources compressed.
