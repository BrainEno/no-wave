# Cloudflare Containers: prepared, not enabled

Status: active

> **Nothing here has been deployed.** There is no Cloudflare account, no domain,
> no manifest in this repository and no Hyperdrive configuration. The
> zero-cost path stays the mainline — see
> [hosting qualification](../roadmap/hosting-qualification.md). This document
> describes a shape that is *checked against the code*, and the steps that
> would be needed to turn it on.
>
> The decision, and the evidence behind it, is
> [ADR 0067](../architecture/decisions/0067-cloudflare-containers-shape-prepared-not-enabled.md).

## The shape

| | |
| --- | --- |
| API | `apps/api/Dockerfile`, port 4000, readiness `/ready`, outbound internet on |
| Web | `apps/web-rr/Dockerfile`, port 3100, liveness `/healthz`, outbound internet **off** |
| Notification worker | `apps/api/Dockerfile`, port 4001, one-shot drain on a schedule |
| Edge | one thin Worker that routes to the two served roles |
| Database | the API container opens its own connection to Neon's pooled endpoint |
| Cost | requires the $5/month Workers Paid plan; the Free plan has no container allowance |

Both images are the ones the `container-image` CI job already builds and proves
under Node and under Bun ([ADR 0066](../architecture/decisions/0066-one-production-image-contract-for-both-runtimes.md)).
Nothing about this shape needs a new image, a new runtime or a new build.

The Web container needs no route to the public internet: it reaches the API
through the Worker — a container can call its own Worker over an outbound
intercept — so the API is never a public origin on its own.

## The database path is a direct connection, not Hyperdrive

Hyperdrive is a **Worker binding**. A container cannot use one:
[cloudflare/containers#97](https://github.com/cloudflare/containers/issues/97)
carries Cloudflare's own answer — *"hyperdrive from inside a container isn't
supported currently"* — and a January 2026 report in that thread still could not
resolve the generated `*.hyperdrive.local` name.

So the API container connects to Neon itself, using `DATABASE_URL`, which in this
repository already means *Neon's pooled URL*. No new variable and no application
code change are involved: the same value that works on every other host works
here.

Two details that make this safe rather than merely convenient:

- Every advisory lock in the codebase is **transaction-scoped**
  (`pg_advisory_xact_lock`: migrations, the featured shelf, the Notion import
  transaction, the Notion jobs store). A pooled endpoint holds one server
  connection for the duration of a transaction, so transaction-scoped locks
  still hold. Session-scoped locks would not, and the repository has none.
- The Web tier does not touch the database at all. It calls the API over HTTP.

## The routing rule is one prefix

The Worker gives the API exactly `/api/v1`. Everything else goes to the Web
tier.

The rule is one prefix because the API and the Web tier **both** answer
`/api/media/:id`:

- the API answers it as an alias for clients that talk to the API origin
  directly;
- the Web tier answers it for the browser, through the shared
  `@no-wave/web-http` adapter, with the caching and ETag rules.

On a single-origin deployment the browser's media request has to keep reaching
the Web tier. Routing `/api/media/*` to the API container would answer the same
path with a different set of headers — a difference nobody would go looking
for.

The same rule keeps `/metrics` off the public origin: it is not under the
versioned prefix, so it lands on the Web tier, which does not serve it.

## What is checked, and how

The shape is not a document. It is a value in
[`scripts/cloudflare-deployment-shape.ts`](../../scripts/cloudflare-deployment-shape.ts)
that is compared against the repository's own sources — the two Dockerfiles,
the two probe files, the REST handler's route gate, the Web route table, the
Web runtime's environment reads and the API's persistence runtime.

```sh
node scripts/cloudflare-deployment-shape.ts
```

The same comparison runs as a test in CI
([`scripts/cloudflare-deployment-shape.test.ts`](../../scripts/cloudflare-deployment-shape.test.ts)),
which also carries a **negative control for every check**: a deliberately wrong
shape or a deliberately wrong source that each check has to reject. A check
that cannot fail proves nothing, so each one is shown to be able to fail.

One check is about the readiness answer itself. The Durable Object forwards
traffic only after `/ready` answers `200`, which is only a safe wait if the API
can also say "not yet" — and it must, because the database may still be waking
up when the container starts. The API answers `503` with `retry-after: 1` until
its database is ready, and the check fails if that refusal ever disappears.

One of the checks is that **the repository ships no platform manifest**. ADR
0029 deleted the last one for describing an architecture nobody had run; a
manifest is only allowed back together with a deployment that proves it. That
check fails the moment a `wrangler.toml` appears, which is the point: the file
has to arrive with its evidence, not before.

## What enabling it would take

Not done, and not to be done without the owner's explicit approval and an
account with a payment method.

1. **An account and a plan.** Workers Paid, $5/month, because the Free plan has
   no container allowance. This is the point at which the zero-cost promise
   stops being the project's own to keep.
2. **Two images.** `apps/api/Dockerfile` and `apps/web-rr/Dockerfile`, built by
   Cloudflare from the repository root (the Dockerfiles are the repository's,
   not Cloudflare's).
3. **A Worker** with one Durable Object class per served role. Each class starts
   the container, waits for the role's probe path, sets an inactivity timeout so
   idle instances scale to zero, and forwards requests to the container's TCP
   port. The Worker routes by the one prefix above.
4. **An outbound intercept** on the Web container, pointing at a Worker
   entrypoint that forwards to the API role. The Web container's
   `API_BASE_URL` is then the intercepted hostname, not a public URL.
5. **Secrets in the platform's store**, never in this repository: the API
   role's `DATABASE_URL`, `AUTH_JWT_SECRET`, `AUTH_JWT_ISSUER`,
   `AUTH_JWT_AUDIENCE`, `SITE_URL`, `BFF_CLIENT_ADDRESS_SECRET`; the Web role's
   `SITE_URL`.
6. **Migrations as a separate step.** The API image never migrates on start
   (`DATABASE_AUTO_MIGRATE` stays unset), so a release runs the migration
   explicitly — a container `exec`, or a CI step — before the new code serves
   traffic.
7. **A scale-to-zero budget.** The container-image contract already measures
   the process's own cold start and its stop/start wake cycle, but Cloudflare's
   time to pull and boot an instance is a separate number, and the first
   request after an idle period pays it. The readiness wait has to cover that
   boot **plus** the database waking up, because the API's `/ready` answers
   `503` with `retry-after: 1` while its database is not ready — the edge
   keeps polling, and the wait has to outlast the wake-up.

## Known gaps in this shape

- **The API's private metrics are not on the public origin.** Reach them with
  `wrangler containers ssh`, or put a private route in front of them.
- **No live run has happened.** No container has been started, no Worker has
  forwarded a request, no Neon pooled endpoint has been connected from a
  container, and the Cloudflare-side cold start has not been measured.
- **The notification drain is a scheduled one-shot**, not a resident role. The
  scheduler is not chosen here.
- **`postgres` 4.2.0 is newer than the version Cloudflare's Hyperdrive
  documentation names** (`postgres@3.4.5`). It does not matter here, because
  the container does not use Hyperdrive — but it would matter if this path ever
  moved to a Worker-side database call.

## What did not change

The zero-cost path is untouched: Render for the Web tier, Neon for the
database and object storage, Brevo over generic SMTP for account mail, and the
plain Node server contract that
[the portable stack](portable-stack.md) proves. The API and Web applications
have no Cloudflare-specific code, and neither does the deployment surface —
which is what makes this shape cheap to keep prepared and cheap to abandon.
