# Hosting provisioning — the manual procedure

Status: active

Related: [hosting qualification](../roadmap/hosting-qualification.md), [host qualification](host-qualification.md), [ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md), [ADR 0029](../architecture/decisions/0029-one-deployment-path.md), [Neon deployment](neon-deployment.md), [account mail](mail-setup.md), [notification worker](notification-worker.md)

**Nothing in this page has been executed.** No account was opened, no resource was
provisioned, no DNS record was created, no credential was obtained and no deployment was
run. This is the procedure a **human** follows when they are authorized to do those
things, written down so that the person doing it does not have to invent it, and so
that the result can be checked against
[ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md)'s gates
instead of against a feeling that it worked.

The ordering is not arbitrary: step 0 changes what steps 3 to 8 have to look like, and
step 9 is the only step that produces evidence.

## Before starting

1. **Get the authorization in writing.** It has to name: which accounts, which
   regions, whose card (the gate is cardless, so "none"), how long the resources may
   live, and who may delete them.
2. **Decide the notification topology (step 0).** It is the one decision that changes
   the shape of everything else: a resident worker needs a host that keeps a process
   alive; a scheduled drain does not, but it changes the health check.
3. **Keep credentials out of the repository.** Every secret below is set in the
   provider's own environment UI. Nothing in this procedure writes a secret to a file
   that is committed, and `AGENTS.md` forbids it.

## Step 0 — Choose the notification topology

| | Topology 1: resident worker | Topology 2: scheduled drain |
| --- | --- | --- |
| Process | A second instance of the API image with `SERVICE_ROLE=notification-worker` | A scheduled run of `pnpm --filter @no-wave/api drain:notifications` |
| Platform health check for the API | `/ready` | **`/health`** |
| Backlog failure mode | `/ready` answers `503` and the platform stops routing | The `notification_backlog` rule **fires** |
| Requires | A host that keeps a process alive | A scheduler, and a stated cadence |
| Cost on the qualified candidates | Render's background workers need a **paid** instance; Zeabur's free tier **auto-sleeps** | Free |

Read the two columns in [hosting qualification §5](../roadmap/hosting-qualification.md)
before choosing. Two traps:

- Do **not** point the platform health check at `/ready` on topology 2. The API's
  readiness contract fails after 120 seconds of undrained notifications, which on a
  five-minute schedule is the normal state — and Render restarts an instance whose
  health check fails (15 s to stop routing, 60 s to restart).
- Do **not** use a scheduler whose cadence you cannot state. GitHub Actions' scheduled
  runs are five minutes apart at best and may be delayed or dropped; cron-job.org may
  auto-disable after 25 consecutive failures.

## Step 1 — Neon: the database and the media bucket

1. Create a Neon account with **no card** and create a project in one region.
2. Create the branch the deployment will use; note the pooled **and** unpooled URLs.
   The API's normal traffic uses the pooled URL.
3. Enable **Neon Object Storage** and create a **private** bucket. Record the
   endpoint, region, access key and secret key. Private is not optional: the media
   adapter presigns every URL.
4. Keep every value in Neon's environment UI and in the platform's environment UI —
   never in the repository.

The detailed Neon procedure, including the `neon env pull` flow and the known local
side effects, is in [Neon deployment](neon-deployment.md).

## Step 2 — Brevo: the SMTP relay (optional, but the product's account mail needs it)

1. Create a Brevo account with **no card** and add the sender address (and its SPF /
   DKIM records) before anything else — an unverified sender silently fails.
2. Create the SMTP key. The relay is reached over **generic SMTP submission**
   (`MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURITY`, `MAIL_SMTP_USER`,
   `MAIL_SMTP_PASSWORD`, `MAIL_FROM`), so switching relay is an environment change and
   no provider name appears in the code.
3. Keep `MAIL_ENABLED` **off** until steps 3 to 8 agree on one value across the API,
   the Web app and the delivery process. The contract for that switch is in
   [account mail](mail-setup.md).

## Step 3 — The API

1. Create the API service from the API image (see [ADR 0066](../architecture/decisions/0066-one-production-image-contract-for-both-runtimes.md)
   for the single-image contract; the same image runs both roles).
2. Set the environment:

   | Variable | Value | Note |
   | --- | --- | --- |
   | `DATABASE_PROVIDER` | `postgres` | |
   | `DATABASE_URL` | the pooled Neon URL | a secret |
   | `AUTH_JWT_SECRET` | ≥ 32 random bytes | a secret; changing it invalidates every session |
   | `AUTH_JWT_ISSUER` / `AUTH_JWT_AUDIENCE` | the API's public origin and a fixed audience | |
   | `API_OUTBOX_MAX_PENDING_AGE_MS` | **leave at the 120000 default** | see [ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md) |
   | `MAIL_ENABLED` | `true` only if step 2 is done, and the same value everywhere | |
   | `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY` | ≥ 32 bytes, **identical** for the API and the delivery process | losing it makes queued mail undeliverable |
   | `MEDIA_S3_*` | the Neon Object Storage values from step 1 | secrets |
   | `API_METRICS_ENABLED` | `true` | the backlog alert scrapes `/metrics` |
   | `SERVICE_ROLE` | `api` | the default |

3. **Health check path**: `/ready` on topology 1, `/health` on topology 2.
4. Apply the migrations **before** the service serves traffic, with every writer
   stopped: `pnpm --filter @no-wave/api migrate`. A stale schema is a startup failure,
   not a runtime surprise.

## Step 4 — The notification delivery process

- **Topology 1**: create a second service from the **same image** with
  `SERVICE_ROLE=notification-worker`, the same `DATABASE_URL`, the same
  `AUTH_IDENTITY_MAIL_ENCRYPTION_KEY`, the same `MAIL_ENABLED`, and
  `OUTBOX_POLL_INTERVAL_MS=1000`. Its own `/ready` is the observation point (gate G1).
- **Topology 2**: schedule
  `pnpm --filter @no-wave/api drain:notifications` (or
  `node apps/api/src/persistence/notification-drain.ts`) with the same environment. It
  exits `0` on success and `1` on failure, so the scheduler records the failure. The
  **SQLite file must be reachable from wherever the scheduler runs** — a scheduled
  GitHub Action cannot open a file on a laptop.

## Step 5 — The Web app

1. Build the Web image and deploy it with `API_BASE_URL` pointing at the API's public
   origin and `SITE_URL` at the public site origin.
2. Set `BFF_CLIENT_ADDRESS_SECRET` and `TRUSTED_PROXY_HOPS` / `WEB_TRUSTED_PROXY_HOPS`
   to match the edge, or every visitor shares one rate-limit bucket
   ([ADR 0027](../architecture/decisions/0027-client-address-behind-a-proxy.md)).
3. The Web process's own health check is `/healthz`.

## Step 6 — DNS and the TLS edge

1. Point the public name at the platform's edge; the platform terminates TLS.
2. **The edge must overwrite `X-Forwarded-Proto` and `Host`**, not forward a
   client-supplied value. The browser-facing scheme is part of the same-origin check
   on every write ([hosting qualification §9](../roadmap/hosting-qualification.md)),
   and the Web process must not be reachable directly, bypassing the edge.
3. Wait for the certificate to issue and confirm the public origin answers.

## Step 7 — Migrations and the first deploy

```sh
# Locally, against the deployment database, with the writers stopped:
DATABASE_PROVIDER=postgres DATABASE_URL='<pooled url>' pnpm --filter @no-wave/api migrate
```

Then deploy the API, the delivery process and the Web app, and watch the logs for
`runtime_identity` and the provider description. A startup failure here is a
configuration error, and it exits non-zero rather than serving a half-configured
service.

## Step 8 — Alerting (gate G4)

Configure the monitor against the API's `/metrics` and the worker's metrics endpoint,
with the `notification_backlog` rule enabled. On topology 2 this rule is **the** signal
that the drain is not running — without it, a failed drain is silence.

## Step 9 — The acceptance run (gates G5, G6, G7)

This is the part that produces evidence. Run it **against the deployed origin**, from
outside the host.

```sh
ORIGIN=https://your-host.example        # the Web app's public origin
API=https://your-api-host.example       # the API's public origin

# G5 — a served message produces an inbox row inside the threshold.
#   Register two accounts, open a conversation, send a message, then read the
#   recipient's inbox. Time it: it must be under API_OUTBOX_MAX_PENDING_AGE_MS
#   (120 s by default).
#   The message id from the 201 response is the durable event's aggregate id.

# G6 — the relay really delivers, not just talks.
#   Trigger the password-recovery flow for a real mailbox and confirm the mail
#   arrives. A successful SMTP conversation is NOT this evidence: it proves
#   reachability, not delivery.

# G7 — the browser's own write path works behind this deployment's TLS edge.
#   Sign in through the browser, publish a work, comment, and mark a
#   notification read. Every one of these is a same-origin write that is
#   refused with 403 ORIGIN_REJECTED if the forwarded scheme is wrong.

# G2 — the platform health check points where the topology says it should.
curl -sS -o /dev/null -w '%{http_code}\n' "$API/ready"    # topology 1: 200
curl -sS -o /dev/null -w '%{http_code}\n' "$API/health"   # topology 2: 200
```

Also record, in the deployment's own notes: the cold start of the first request after
20 idle minutes, the sleep/wake time, the log drain behaviour, and the platform's
SIGTERM gap ([host qualification](host-qualification.md)).

## Step 10 — What "qualified" then means

A deployment is qualified only when **G1–G7** each have evidence:

| Gate | Evidence | Where it is recorded |
| --- | --- | --- |
| G1 a delivery process is observed | the worker's `/ready`, or the scheduler's run history | the deployment's notes |
| G2 the health check matches the topology | the platform's health-check setting | the platform's dashboard |
| G3 the drain cadence is stated and under the threshold | the schedule and the margin | the deployment's notes |
| G4 the backlog rule alerts | the monitor configuration and one fired alert | the monitor's own history |
| G5 a real end-to-end delivery | the timed run in step 9 | the deployment's notes |
| G6 a real account mail arrived | the mailbox | the deployment's notes |
| G7 the browser write path works behind the edge | the step-9 browser run | the deployment's notes |

Until then, the deployment's grade is *hosted qualification* at best — never *real
deployment* — and the hosting qualification document must say so.

## If something is wrong

- **The API answers `503` from `/ready` while notifications are queued.** That is the
  documented contract, not a bug: the backlog is older than the threshold. Check the
  delivery process first, then the threshold. On topology 2 it means the drain is not
  running — the health check should have been `/health`.
- **Every browser write answers `403 ORIGIN_REJECTED`.** The edge is not overwriting
  `X-Forwarded-Proto`, or the Web process is being reached directly. See
  [hosting qualification §9](../roadmap/hosting-qualification.md).
- **The instance restarts on its own.** Its health check is failing. If it is pointed
  at `/ready` on topology 2, that is the cause; move it to `/health`.
- **Rollback**: roll the Web app back first (it is stateless), then the API, and
  leave the delivery process running. The outbox keeps undelivered events across a
  rollback, and the retry policy is bounded — see
  [notification worker §7](notification-worker.md).
