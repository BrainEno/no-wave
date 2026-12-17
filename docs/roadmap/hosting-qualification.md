# Hosting Qualification — Zero-Cost / No-Card Gate

Status: active

- Date: 2026-10-29
- Amended: 2026-12-16 — evidence grading per component, notification topology ([ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md)), Zeabur free-plan facts, browser-proxy TLS finding
- Gate defined in: [ADR 0012](../architecture/decisions/0012-portable-web-framework-migration.md) (decision 8) and [migration roadmap §3](../archive/frontend-portability-migration.md)
- Verdict: **PARTIAL, and the verdict is graded per component rather than given once for the whole gate.** Web, database, object storage and transactional mail each have a cardless, zero-cost, hard-stop candidate **on published terms**; none of them has been deployed, so none of them carries *hosted qualification* or *real deployment* evidence. The notification component is **not** a pass: the scheduler-invoked drain is cardless, but it is **not** equivalent to the long-lived worker the readiness contract assumes, and the two differ in a way that decides whether a deployment is healthy — see §5 and [ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md).

## 1. What the gate actually demands

A candidate must, *in writing and by observable product behavior*, allow:

1. signup **and** deployment without a card, trial payment method, or billing preauthorization;
2. staying at $0 with a **hard stop** instead of an automatic paid overage;
3. public HTTPS and a Node.js runtime able to serve the React Router 7 production build;
4. network access to a durable database and private object storage;
5. durable media/database storage across restart, redeploy and idle sleep;
6. a durable path for the notification outbox worker — a resident worker, **or** a
   scheduler-compatible drain that carries its own health-check contract (see §5 and
   [ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md));
7. a documented failure mode where an exhausted free instance degrades safely.

Evidence rule from ADR 0012: *"documentation and a free-price badge alone are insufficient evidence."* No live deployment was created in this round (that would need an owner-approved account and DNS is out of scope), so the table below separates **verified published terms** from **unverified runtime behavior**. The runtime rows stay unchecked until a disposable deployment is actually run — which is Phase 6, not this round.

### 1.1 The five evidence grades, and where this gate stands

Every claim in this document names its grade. The grades are not interchangeable, and a
higher grade never implies a lower one was skipped — it implies the lower one was
*actually observed*.

| Grade | What it means | Reached by |
| --- | --- | --- |
| **local** | Observed on this repository's own machine, against a disposable database | The API's cold start and RSS (§8.1); the notification regression (§5.3) |
| **CI** | Observed on a GitHub-hosted runner, on both persistence providers | The API's integration group; the PostgreSQL job; the container-image job |
| **published terms** | A vendor's own pricing, limits or documentation page, read and cited | Every row in §2, §3, §4, §6 |
| **hosted qualification** | A disposable deployment was actually run against that host and its behaviour was observed | **Nothing in this document** |
| **real deployment** | A production-shaped deployment was run and observed | **Nothing in this document** |

The gap between the third grade and the fourth is the whole point of this document: the
gate was **passed on published terms**, which is what ADR 0012 asks for *before*
provider-specific code is written. It is not a deployment, and no sentence here may be
read as one.

## 2. Candidate: Web SSR host

| Candidate | No card | Zero cost with hard stop | Node SSR fit | Verdict |
| --- | --- | --- | --- | --- |
| **Render — Free web service** | Yes, free instance needs no payment method | Yes: 750 instance hours/workspace/month, 512 MB RAM / 0.1 CPU; services suspend after 15 min idle; without a card, overage suspends service instead of billing | Yes: plain Node container/`node server.js`, exactly what `apps/web-rr/server.ts` already produces | **Primary candidate — qualified on published terms** |
| Netlify — Free | Yes, free plan needs no card | Yes: 300 credits/month, hard monthly cap, site *pauses* (not billed) when credits run out | Yes, but through Netlify's own RR7 preset/adapter | **Secondary — needs adapter-specific code, so not used for Phase 3** |
| Cloudflare Workers/Pages — Free | Yes | Yes: 100k req/day, 10 ms CPU/req, 128 MB | Poor: V8 isolate, no `node:http` server, 10 ms CPU ceiling | Conditional only; would force a different SSR shape |
| Cloudflare **Containers** (Workers Paid) | **No** — container usage exists only in the $5/month Workers Paid plan; the Free plan lists no container allowance | Only on a paid plan: 25 GiB-hours memory, 375 vCPU-minutes and 200 GB-hours included, then per-second rates | Yes: the two container images run unchanged | **Excluded from the zero-cost path**, and kept as a prepared alternative — see [ADR 0067](../architecture/decisions/0067-cloudflare-containers-shape-prepared-not-enabled.md) |
| Vercel — Hobby | Yes | Yes | Yes | **Excluded**: Hobby is non-commercial only; the site may carry ads/monetization |
| Railway | Trial is cardless | **No durable free stop** in practice ($5 one-time, then $1/month credit; card for anything beyond) | Yes | **Excluded for the long-term target**: cannot host this app at $0 indefinitely |
| Fly.io | **No** — card required, no free tier for new users | n/a | Yes | **Excluded** |
| Heroku | Eco is $5/mo, payment upfront | No | Yes | **Excluded** |
| **Zeabur — Free** | Yes — the Free plan needs no payment method | $0, but **free services auto-sleep when idle**, and the Free plan carries no SLA, no automatic backups and no log forwarding; a free **containerized** service must be converted to *serverless* or the project upgraded to the **Developer plan ($5/month)** (Pro $19, Team $79) | Yes | **Secondary — the free tier cannot hold a warm API or a long-lived worker; the $5/month Developer plan is the smallest shape that can, so this is not on the zero-cost path** |

Decision: **Render free web service is the qualified target for the Web SSR process.** It satisfies the gate on published terms, it needs no provider-specific code inside business logic (a plain `node server.js` listening on `0.0.0.0:$PORT`), and its cold-start behavior (30–60 s wake after 15 min idle) is explicitly acceptable under ADR 0012.

Consequences to design against, not to paper over:

- **Cold start**: public pages must serve from SSR without a client-only data fetch, or a cold wake becomes a blank page. Phase 3 already requires meaningful server HTML.
- **0.1 CPU / 512 MB**: no image transcoding in the Web process, no long-lived in-process workers — consistent with Phase 5's requirement that the outbox worker be a separate process.
- **Ephemeral disk**: Render's free instance disk is *not* durable and must never hold the SQLite file or uploads for a hosted deployment (ADR 0012 decision 6).
- **No card on file**: exceeding free bandwidth/instance hours suspends the service until the next month. Acceptable failure mode (hard stop, no surprise bill), and it must be documented in the operations guide.

## 3. Candidate: database

| Candidate | No card | Limits | Verdict |
| --- | --- | --- | --- |
| **Neon Free Postgres** | Yes | 100 CU-hours/project/month, 0.5 GB storage/project, 10 branches, forced scale-to-zero (5 min), 5 GB egress, hard cutoff at the limit | **Qualified** — matches the existing `postgres` adapter |
| Render Postgres Free | Yes | 256 MB, **expires after 90 days** | **Excluded for hosting**: a 90-day expiry is not durable storage |
| Self-hosted SQLite on the Web instance | Yes | n/a | **Excluded**: instance disk is ephemeral; SQLite stays the local/default adapter per ADR 0010 |

Decision: **Neon Free** is the qualified durable database for a hosted deployment, used through the existing PostgreSQL adapter. The hard cutoff is a real constraint: hitting 100 CU-hours suspends the DB until the cycle resets, so the operations guide must include a usage check and a recovery step. This validates Neon as *implementation* only — ADR 0012 decision 6 explicitly refuses to treat the pre-existing Neon integration as proof.

## 4. Candidate: private object storage (media) — **PASSES via Neon Object Storage**

| Candidate | No card | Notes |
| --- | --- | --- |
| **Neon Object Storage** | Yes — the Free plan needs no payment method | 5 GB per project, S3-compatible (AWS SDK/boto3/CLI), private buckets, presigned URLs, branch-scoped credentials, objects branch copy-on-write with the database |
| Cloudflare R2 (10 GB free) | **No** | R2 is a usage-based service; activating it requires a payment method / billing profile even inside the free allowance |
| Render persistent disk | **No** | $0.25/GB/month |
| Instance-local disk | n/a | Ephemeral — forbidden as the only copy |

Verified on Neon's own documentation (object-storage overview, plans, and pricing, read 2026-10-29):

- **Free plan allowance**: 5 GB Object Storage *per project*, available on every plan including Free; storage is metered at `$0.023/GB-month` on paid plans with **no per-operation charge**; egress counts against the project's transfer allowance (5 GB/month on Free, shared with Postgres and Functions).
- **Object size**: 5 GiB per single-request upload, 10 GiB per multipart upload. Article images are normalized to WebP and capped at 8 MiB by the API, so this is not a constraint.
- **Regions**: `aws-us-east-2`, `aws-us-east-1`, `aws-eu-central-1`, `aws-ap-southeast-1`. The project must be created in one of them.
- **Failure mode**: throttling returns `503 SlowDown`; Neon documents "back off and retry" rather than requiring a paid tier.

**Result: the media part of the gate now passes**, so no ADR violation occurs in continuing media work. Two properties of the adapter matter for this provider and were added/hardened this round:

1. `requestChecksumCalculation: "WHEN_REQUIRED"` on the S3 client — the flexible-checksum trailer the SDK adds by default is rejected by S3-compatible stores, Neon's included.
2. Bounded retry (`withStorageRetry`, 3 attempts, 100/200 ms backoff) for `SlowDown` / `RequestTimeout` / `Throttling` / HTTP 429 / 503 on the three idempotent operations (`putObject`, `getObject`, `deleteObject`). Non-retryable errors (bad key, credentials, checksum) still fail on the first attempt so misconfiguration is not masked.

Configuration stays provider-neutral (`MEDIA_S3_*` with `AWS_*` fallbacks, path-style addressing); see [Neon deployment](../operations/neon-deployment.md) and
[ADR 0028](../architecture/decisions/0028-s3-compatible-media-storage.md). No Neon-specific code exists in business logic, and no live bucket was created or tested this round — the runtime rows in §1 stay unverified until Phase 6.

## 5. Candidate: notification outbox worker — **not a pass; a topology conflict**

### 5.1 The candidates

| Candidate | Fit | Grade |
| --- | --- | --- |
| A long-lived `SERVICE_ROLE=notification-worker` process | Polls every 1000 ms by default; the only topology that can hold the backlog age under the 120 s readiness threshold. Needs a host that keeps a process alive. | local + CI (contract and real-process tests) |
| Render free "Background Worker" | **Not available**: the free instance type is limited to web services; background workers start on paid instances | published terms |
| Render Cron Job | **Not available**: starts on paid instances | published terms |
| A one-shot drain process started by an external free scheduler (`pnpm --filter @no-wave/api drain:notifications`) | Cardless; drains persisted outbox rows with the lease/idempotency semantics already in the DB; implemented 2026-10-29. **But its cadence is the deployment's to state, and the cardless schedulers' cadences are coarser than the readiness threshold.** | local + CI (drain semantics); published terms (the schedulers) |
| A `/api/internal/drain` route invoked by an external free scheduler | Same delivery semantics, but needs a new public route plus a shared secret in the Web app's environment, and pays a cold start on every tick. Rejected in favour of the process: the only credential involved is the `DATABASE_URL` the API already holds. | — |

### 5.2 The conflict, stated plainly

The served API only **enqueues**. The API's readiness contract
([ADR 0040](../architecture/decisions/0040-notification-service-operations.md) §4) says
`/ready` answers `503` with `notifications.status=backlogged` once the oldest pending
event is older than `API_OUTBOX_MAX_PENDING_AGE_MS` — **120 seconds in production**.
`/health` stays `200`: the process is alive; the service is not ready.

Now compare that with the cadence a cardless scheduler can offer:

| Scheduler | Published cadence and failure behaviour | Fits under 120 s? |
| --- | --- | --- |
| GitHub Actions, scheduled | Shortest **5 minutes**; runs only on the default branch; may be delayed or dropped under load | **No** |
| cron-job.org, free | Fastest **every minute**; request timeout 30 s; **may auto-disable after 25 consecutive failures**; no on-time guarantee | Only in the ideal case, and it stops when it fails repeatedly |
| Cloudflare Cron | Finest **one minute**; Free plan allows 10 ms CPU per invocation; Containers have no Free plan | Bounded by the CPU budget, not by the calendar |
| Render free web service | Sleeps after 15 min idle; a failing health check stops routing after 15 s and restarts after 60 s | A `503` health check **restarts the instance** |

So the deployment that "passes" this component on paper — a free Web service plus a
weekly or five-minute scheduled drain — is a deployment whose `/ready` is `503` for most
of the time, and whose platform has been told the instance is unhealthy.

**A one-shot drain is not equivalent to a long-lived worker.** It covers only what it
happens to be running for; the gap between invocations has no consumer; and the
invocation itself can fail (credentials, network, a 30-second request timeout, an
auto-disabled schedule). A scheduler's *ideal* cadence does not substitute for a
resident consumer, and latency, failure, disablement and auto-sleep are not optional
details.

### 5.3 What is now decided, and what is still missing

The topology choice and its deployment gates are fixed in
[ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md). In short:

- the **production** topology is the long-lived worker, because the 120-second threshold
  is a service SLO and only a resident consumer can hold it;
- a deployment that can only afford a scheduler **must point its platform health check
  at `/health`**, not `/ready`, and must have the `notification_backlog` alert live —
  otherwise the drain failure is silence;
- the strict option (`/ready` as the health check) needs a scheduler whose cadence is
  *stated* and strictly under the threshold, which neither GitHub Actions cron nor
  cron-job.org is.

What is **not** missing is the proof that the coupling behaves as described. It is
pinned by a permanent regression test on the real REST path
(`apps/api/src/infrastructure/notification-drain-readiness.integration.test.ts`,
**CI** grade): a served message enqueues and writes no inbox row; an undrained outbox
answers `/ready` `503` while `/health` stays `200`; a real `runOutboxDrain` delivers the
event and readiness recovers. The test uses the smallest threshold the settings allow
(1000 ms) and asserts the **production default of 120000 ms** in the same file, so a
fast test cannot be mistaken for a production observation.

What is still missing, and is the only thing that can turn this row into a pass: a
deployment on a real host (grade *hosted qualification* or *real deployment*) that
shows a served message producing an inbox row inside the threshold, observed from
outside the host. The repository's weekly SMTP probe does **not** count: it proves relay
reachability, not that an account mail was delivered, that a drain ran on time, or that
the deployment is healthy.

The worker's own start/stop, retry, metrics and shutdown contract is written down in
[notification worker](../operations/notification-worker.md); the drain's is in
[notification worker §6a](../operations/notification-worker.md).

## 6. Candidate: transactional mail

Recovery and verification (ADR 0014) end in an outbound mail, so the same gate
has to be asked of a mail provider: signup without a card, and a hard stop at $0
rather than an automatic overage.

| Candidate | No card | Zero cost with hard stop | Verdict |
| --- | --- | --- | --- |
| **Brevo — Free** | Yes — the free plan needs no payment method | Yes: **300 emails/day** (~9,000/month), no time limit, quota resets daily; SMTP relay (`smtp-relay.brevo.com:587` STARTTLS) **and** REST API; sender addresses must be added/verified first | **Primary candidate — qualified on published terms** |
| Resend — Free | Yes | Yes: 3,000 emails/month, no card, **but capped at 100/day**; REST API and SMTP | **Secondary** — passes the same gate with a third of the daily ceiling |
| Postmark | Yes (trial) | Free tier is ~100 emails/month total — enough to verify an integration, not to run one | **Excluded** for this use |
| SendGrid | Free tier has changed repeatedly | Not a durable published no-card allowance for transactional sending | **Excluded** |
| Mailgun / usage-billed ESPs | Card required for anything beyond a short trial | No hard stop at $0 | **Excluded** |

Read from vendor and third-party pages on 2026-10-31 (Brevo's email-API and
pricing pages, Resend pricing/plan write-ups, and a Brevo/Postmark comparison).
**No account was created and no credential was obtained** — the same evidence
rule as the rest of this document: published terms now, runtime behaviour at
Phase 6.

Why Brevo over Resend: the daily ceiling. The API throttles recovery to five
requests per address per hour and 20 per peer, so this site's account mail is a
few dozen messages a day at most — but a quota that resets *daily* rather than
*monthly* is what keeps a burst (a mail outage that everybody retries at once)
from pausing recovery for the rest of the month.

Decision: **Brevo Free is the qualified relay.** It is reached over **generic
SMTP submission** — not a provider SDK — so switching to Resend or any other
relay is an environment change rather than a code change, and no provider name
appears in business logic. See ADR 0015.

## 7. What is now allowed, and what is still forbidden

Allowed after this gate:
- Phase 3 public SSR route migration against the **plain Node server** (no adapter imports, no provider SDK).
- Treating Render's free instance shape as the sizing/behavior baseline (cold start, 0.1 CPU, ephemeral disk).
- Documenting environment variables and the `PORT`/`0.0.0.0` contract.
- A **generic SMTP submission client** behind the identity mail port (ADR 0015):
  no provider SDK, no new dependency, configured only through `MAIL_SMTP_*`
  environment variables.
- Keeping the **Cloudflare Containers shape prepared but not enabled** (ADR 0067):
  a shape that is checked against the repository's own sources, with no
  account, no manifest, no deployment and no cost. It is an alternative
  deployment, not a candidate for the zero-cost path — container usage exists
  only in the paid plan.

Still forbidden:
- Any Render-specific deploy file, `render.yaml`, or provider SDK in business logic. A deploy descriptor, if added later, stays a top-level ops artifact.
- Any Cloudflare-specific deploy file, manifest or Worker source in business
  logic. The same rule as Render: a platform descriptor stays a top-level ops
  artifact, and ADR 0029 requires it to arrive with a deployment that proves it.
- Any Neon-specific media code: the storage adapter must stay a generic S3 client, configured only through environment variables.
- Any Brevo- or Resend-specific code, SDK or credential handling: the mailer talks
  SMTP submission, and which relay answers is an environment variable.
- Creating a live deployment, provisioning Neon **or a mail account**, changing DNS,
  or touching production. Credentials are never committed (AGENTS.md).
- Relaxing the no-card requirement (it no longer needs relaxing: web, database, and object storage all have cardless free tiers).

## 8. Evidence ledger

### 8.1 What each component has actually been shown to do

| Component | local | CI | published terms | hosted qualification | real deployment |
| --- | --- | --- | --- | --- | --- |
| Web SSR (Render free) | The plain-Node server, SSR output, cookie auth, no-store private responses (`apps/web-rr/test/`) | The container-image job: both images build and serve; the Web container cold start is bounded at 60 s | Render's free plan, 750 instance hours, 512 MB / 0.1 CPU, sleep after 15 min idle, no-card overage suspends | — | — |
| Database (Neon Free) | Both providers in the API's test suites | The `postgres-integration` job and the `local-dev-chain` matrix | 100 CU-hours, 0.5 GB, forced scale-to-zero, hard cutoff | — | — |
| Media (Neon Object Storage) | The S3-compatible adapter's checksum, bounded retry and slow-down handling | The adapter's contract tests | 5 GB per project, S3-compatible, private, presigned | — | — |
| Transactional mail (Brevo Free) | The mailer against a local SMTP server; failure is invisible to an enumerating caller | The notification integrity suite | 300 emails/day, quota resets daily, generic SMTP submission | — | — |
| Notification delivery | The regression in §5.3; the drain's bounded semantics | The same test in the API's integration group (SQLite **and** PostgreSQL) | The schedulers' cadences and failure modes (§5.2) | — | — |
| API cold start and RSS | **Measured** below | — | — | — | — |

**Local measurement — the API process.** Three runs of the real `src/server.ts` on
SQLite, in this sandbox, measuring the time from process spawn to a `200` from `/ready`
and the resident set read from `/proc/<pid>/status`:

| Measurement | Observed | Note |
| --- | --- | --- |
| Cold start to `/ready` 200 | **796, 799, 796 ms** | Node v22.22.3, warm page cache, local disk |
| Idle RSS | **141.3, 142.7, 141.6 MiB** | includes `sharp`, which the API imports at module load |
| RSS after 20 article reads | **145.2, 145.9, 142.4 MiB** | the working set grows by a few MiB, not by a factor |
| `SERVICE_ROLE=notification-worker` ready | **648 ms** | the third process of [ADR 0029](../architecture/decisions/0029-one-deployment-path.md) |
| Worker RSS | **135.8 MiB** | a resident worker is a second full runtime, not a free extra |

Two caveats, stated because they change the number: this is **Node v22.22.3** while the
repository targets **Node 24.19.0** (`.nvmrc`), and it is a **local** measurement with no
media bucket configured. It is a sizing input for a 512 MB instance — the API and the
worker are ~277 MiB together — and it is **not** a hosted measurement.

### 8.2 The honesty note

Terms above come from vendor pricing/product pages and from third-party trackers that
quote them, not from a live signup. The published-terms check is what ADR 0012 asks for
*before* provider-specific code; the runtime rows (§1 items 3–7) remain unverified until
a disposable deployment exists. This document therefore claims, and only this:

- **published terms**: the gate passed for Render (web), Neon Postgres (database), Neon
  Object Storage (media) and Brevo (transactional mail, over generic SMTP submission);
- **local and CI**: the notification delivery contract, the drain's bounded semantics and
  the API's cold start and RSS are measured as in §8.1;
- **hosted qualification and real deployment**: **nothing**. No account was created, no
  resource was provisioned, no DNS was changed and no credential was obtained, so no
  runtime row is checked.

And one correction to the earlier version of this document: the notification component
was recorded here as a cardless fallback with a documented gap, which read as a pass next
to four other passes. It is not one. The scheduler drain is cardless and it is the right
fallback, but it **requires the platform health check to be `/health` rather than
`/ready`** and a live backlog alert, and it must not be described as equivalent to the
long-lived worker. That is now fixed in
[ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md) and in §5.

## 9. Browser-facing proxy: TLS termination decides whether writes work at all

Every browser-facing mutation in the Web app refuses a foreign `Origin` before it looks
at a credential. That check compares the browser's `Origin` with the authority the
browser addressed — and, when a trusted edge terminated TLS, with the scheme the browser
actually used.

**The audit found a defect, and it is fixed.** Three routes consulted the forwarded
scheme (`X-Forwarded-Proto`) and the rest did not. A request that reached the Web
process over plain HTTP behind a TLS-terminating edge therefore had an `http:` request
URL and an `https:` browser origin, so the routes that forgot the forwarded scheme
answered **`403 ORIGIN_REJECTED` to every legitimate same-origin write** — article
creation, the editorial shelf, the profile, the media upload, comments, the view beacon,
the notification read receipts, the Notion import. The three routes that remembered
worked. Every hosted shape terminates TLS at an edge, so the failure was invisible in the
local HTTP tests and would have been total in production.

The fix is one helper (`isSameOriginRequest` in `packages/web-http/src/policy.ts`) used by
all 31 call sites, so the four inputs — `Origin`, `Host`, the request scheme and the
forwarded scheme — are read in one place and no route can forget one. It does not weaken
the check: the browser's `Origin` is the one input an attacker cannot forge, and it
still has to match the authority exactly.

The regression is permanent: `packages/web-http/test/same-origin-routes.test.ts`
(**CI** grade) asserts, for **29 mutating routes**, that a TLS-terminated same-origin
request is accepted and that a foreign origin, a missing origin, a scheme downgrade and
an unusable forwarded scheme are each still refused — 89 assertions in all. Reverting a
single call site to the old three-argument form fails six of them.

Two deployment rules follow, and they belong in the same place as the rest of this
document rather than in a comment:

- the edge **must overwrite** `X-Forwarded-Proto` and `Host` rather than forward a
  client-supplied value;
- the Web process must not be exposed directly to the internet without that edge, or the
  browser-facing scheme is whatever the client says it is.

This is gate **G7** in [ADR 0069](../architecture/decisions/0069-notification-delivery-topology.md):
a deployment is not qualified until its own TLS termination has been exercised.
