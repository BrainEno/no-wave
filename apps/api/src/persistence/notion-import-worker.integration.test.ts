import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { createApplicationServices } from "../application/services.ts";
import { importNotionBundle } from "../application/notion-import.ts";
import { createNotionJobService, executeNextNotionJob } from "../application/notion-job-service.ts";
import { createNotionImportWorker } from "../application/notion-import-worker.ts";
import { NotionJobError, type NotionJobsPersistencePort } from "../application/notion-durable-jobs.ts";
import { notionWorkerSettings } from "../infrastructure/notion-job-settings.ts";
import { createSqliteClient, runSqliteMigrations } from "./sqlite.ts";
import { createSqliteStore } from "./sqlite-store.ts";
import { createPostgresStore } from "./postgres.ts";
import { createIsolatedPostgresTestSchema } from "./test-support/isolated-postgres-schema.ts";
import { createApiServer, shutdownApiServer } from "../server.ts";

const baseEnv = {
  AUTH_JWT_SECRET: "worker-runtime-test-only-secret-more-than-thirty-two-bytes",
  AUTH_JWT_ISSUER: "https://auth.example.test",
  AUTH_JWT_AUDIENCE: "no-wave-api",
  API_METRICS_ENABLED: "true",
  NOTION_IMPORT_JOBS_ENABLED: "true",
  NOTION_IMPORT_JOB_KEY: Buffer.alloc(32, 11).toString("base64"),
  NOTION_IMPORT_WORKER_ENABLED: "true",
  NOTION_IMPORT_WORKER_CONCURRENCY: "2",
  NOTION_IMPORT_WORKER_POLL_INTERVAL_MS: "50",
  NOTION_IMPORT_WORKER_SWEEP_INTERVAL_MS: "200",
  NOTION_IMPORT_WORKER_LEASE_MS: "2000",
  NOTION_IMPORT_WORKER_MAX_ATTEMPTS: "3",
  NOTION_IMPORT_WORKER_BACKOFF_BASE_MS: "50",
  NOTION_IMPORT_WORKER_BACKOFF_MAX_MS: "200",
  NOTION_IMPORT_WORKER_SHUTDOWN_GRACE_MS: "400",
};

const rich = (plain_text: string) => ({ type: "text", plain_text, text: { content: plain_text } });

function makeBundle(titles: readonly string[], imagesPerPage = 0) {
  return {
    version: 1,
    database: { id: "worker-runtime-test" },
    pages: titles.map((title, pageIdx) => ({
      id: randomUUID(),
      properties: {
        Page: { type: "title", title: [rich(title)] },
        Published: { type: "checkbox", checkbox: true },
      },
      blocks: [
        { id: `p-${pageIdx}`, type: "paragraph", paragraph: { rich_text: [rich(`Body for ${title}`)] } },
        ...Array.from({ length: imagesPerPage }, (_, imgIdx) => ({
          id: `img-${pageIdx}-${imgIdx}`,
          type: "image",
          image: {
            type: "file",
            file: { url: `https://prod-files-secure.s3.us-west-2.amazonaws.com/secret-${pageIdx}-${imgIdx}?X-Amz-Signature=top-secret-token` },
          },
        })),
      ],
    })),
  };
}

function makeAccessToken(sub: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "application/vnd.no-wave.access+jwt" })}.${encode({
    sub,
    iss: baseEnv.AUTH_JWT_ISSUER,
    aud: baseEnv.AUTH_JWT_AUDIENCE,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 600,
    sid: `worker-rt-${sub}`,
    jti: randomUUID(),
  })}`;
  return `${body}.${createHmac("sha256", baseEnv.AUTH_JWT_SECRET).update(body).digest("base64url")}`;
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 5_000, stepMs = 25): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

async function createFixture(t: import("node:test").TestContext, provider: "sqlite" | "postgres", envOverride: Record<string, string> = {}) {
  const env = { ...baseEnv, ...envOverride };
  const db = provider === "sqlite" ? createSqliteClient({ filename: ":memory:" }) : null;
  if (db) await runSqliteMigrations(db);
  const pg = provider === "postgres" ? await createIsolatedPostgresTestSchema(process.env.TEST_DATABASE_URL!) : null;
  const store = db ? createSqliteStore(db) : createPostgresStore(pg!.sql);
  const deps = createApplicationServices({ persistence: store, env });
  const jobs = createNotionJobService({ store, deps, env })!;
  const actorId = randomUUID();
  t.after(async () => {
    db?.close();
    await pg?.cleanup();
  });
  async function enqueue(bundle = makeBundle(["Runtime Story"]), key = randomUUID(), maxAttempts?: number) {
    const dry = await importNotionBundle({ actorId, bundle, apply: false, deps });
    return jobs.start({ actorId, bundle, planToken: dry.planToken, idempotencyKey: key, ...(maxAttempts ? { maxAttempts } : {}) });
  }
  async function query(sql: string, values: unknown[] = []) {
    if (db) return db.prepare(sql).all(...values);
    let index = 0;
    return pg!.sql.unsafe(sql.replaceAll("?", () => `$${++index}`), values);
  }
  return { env, db, sql: pg?.sql, store, deps, jobs, actorId, enqueue, query };
}

for (const provider of ["sqlite", "postgres"] as const) {
  const options = {
    skip: provider === "postgres" && !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL to run real PostgreSQL worker parity tests.",
  };

  test(`${provider}: crash right after claim recovers expired lease and completes once via peer worker`, options, async t => {
    const f = await createFixture(t, provider);
    const job = await f.enqueue(makeBundle(["Crash After Claim"]), randomUUID(), 3);

    // Worker 1 claims the job and immediately crashes without releasing or heartbeating.
    const claim1 = (await f.store.claimNotionImportJob({ leaseMs: 1_500 }))!;
    assert.equal(claim1.status.id, job.id);
    assert.equal(claim1.attemptCount, 1);
    assert.equal(claim1.maxAttempts, 3);

    // Expire Worker 1's lease in the database to simulate hard crash.
    await f.query("UPDATE notion_import_jobs SET lease_expires_at = 1 WHERE id = ?", [job.id]);

    // Worker 1's stale heartbeat and finish must be rejected.
    assert.equal(await f.store.heartbeatNotionImportJob({ fence: claim1.fence }), false);
    assert.equal(await f.store.finishNotionImportJob({ fence: claim1.fence, state: "succeeded" }), false);

    // Sweep recovers the expired lease back to queued with recovered_count = 1.
    const swept = await f.store.sweepNotionImportJobs();
    assert.equal(swept.expiredLeases, 1);
    assert.equal(swept.recoveredLeases, 1);
    assert.equal((await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id }))?.state, "queued");

    // Worker 2 claims and completes the job cleanly.
    const processed = await executeNextNotionJob({ jobs: f.jobs, store: f.store, deps: f.deps, leaseMs: 2_000 });
    assert.equal(processed, true);
    const finalStatus = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id });
    assert.equal(finalStatus?.state, "succeeded");
    assert.equal(finalStatus?.completed, 1);
    assert.equal((await f.store.listMyArticles({ actorId: f.actorId, locale: "en" })).length, 1);
  });

  test(`${provider}: crash mid-execution after committing page 1 recovers idempotently with zero duplicate articles`, options, async t => {
    const f = await createFixture(t, provider);
    const bundle = makeBundle(["Chapter One", "Chapter Two"]);
    const job = await f.enqueue(bundle, randomUUID(), 3);

    // Simulate crash right after Page 1 is committed: commit #2 throws a fatal/simulated crash
    // and we force lease expiry before Worker 2 takes over.
    let commitCount = 0;
    const crashingDeps = {
      ...f.deps,
      commitNotionImportWork: async (input: Parameters<typeof f.deps.commitNotionImportWork>[0]) => {
        if (input.editions.length > 0) commitCount += 1;
        if (input.editions.length > 0 && commitCount === 2) {
          // Simulate Worker 1 hanging past lease expiry and crashing mid-way.
          await f.query("UPDATE notion_import_jobs SET lease_expires_at = 1 WHERE id = ?", [job.id]);
          throw new Error("SimulatedMidExecutionCrash");
        }
        return f.deps.commitNotionImportWork(input);
      },
    };

    await executeNextNotionJob({ jobs: f.jobs, store: f.store, deps: crashingDeps, leaseMs: 2_000, backoffBaseMs: 10, backoffMaxMs: 20 });
    assert.equal((await f.store.listMyArticles({ actorId: f.actorId, locale: "en" })).length, 1);

    // Sweep recovers the expired lease (may already have run on status read); verify recovered_count = 1 and state = queued.
    await f.store.sweepNotionImportJobs();
    const midStatus = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id });
    assert.equal(midStatus?.state, "queued");
    const recRows = await f.query("SELECT recovered_count FROM notion_import_jobs WHERE id = ?", [job.id]);
    assert.equal(Number(recRows[0].recovered_count), 1);

    const processed = await executeNextNotionJob({ jobs: f.jobs, store: f.store, deps: f.deps, leaseMs: 2_000 });
    assert.equal(processed, true);
    const status = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id });
    assert.equal(status?.state, "succeeded");
    assert.equal(status?.completed, 2);
    const articles = await f.store.listMyArticles({ actorId: f.actorId, locale: "en" });
    assert.equal(articles.length, 2, "must have exactly 2 articles, never duplicates");
  });

  test(`${provider}: two concurrent workers racing for queued jobs never execute the same job twice`, options, async t => {
    const f = await createFixture(t, provider);
    const jobA = await f.enqueue(makeBundle(["Race A"]), randomUUID(), 3);
    const jobB = await f.enqueue(makeBundle(["Race B"]), randomUUID(), 3);

    const claimedIds: string[] = [];
    const origClaim = f.store.claimNotionImportJob.bind(f.store);
    const trackedStore: NotionJobsPersistencePort = {
      ...f.store,
      claimNotionImportJob: async input => {
        const claim = await origClaim(input);
        if (claim) claimedIds.push(claim.status.id);
        return claim;
      },
    };

    const settings = notionWorkerSettings({ ...f.env, NOTION_IMPORT_WORKER_CONCURRENCY: "1" });
    const w1 = createNotionImportWorker({ jobs: f.jobs, store: trackedStore, deps: f.deps, settings });
    const w2 = createNotionImportWorker({ jobs: f.jobs, store: trackedStore, deps: f.deps, settings });
    w1.start();
    w2.start();
    t.after(async () => { await Promise.all([w1.stop(), w2.stop()]); });

    await waitFor(async () => {
      const sA = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: jobA.id });
      const sB = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: jobB.id });
      return sA?.state === "succeeded" && sB?.state === "succeeded";
    });

    assert.equal(claimedIds.length, 2);
    assert.equal(new Set(claimedIds).size, 2);
    assert.equal((await f.store.listMyArticles({ actorId: f.actorId, locale: "en" })).length, 2);
  });

  test(`${provider}: Notion image/API transient failure retries with backoff, exhausts into DLQ, and succeeds on manual replay`, options, async t => {
    const f = await createFixture(t, provider);
    const job = await f.enqueue(makeBundle(["Transient Image Failure"], 1), randomUUID(), 2);

    let copyAttempts = 0;
    let shouldFail = true;
    const flakyCopier = async () => {
      copyAttempts += 1;
      if (shouldFail) throw new Error("NotionUpstream503");
      return { ok: true as const, src: `/api/media/${randomUUID()}` };
    };

    // Attempt 1 -> partial image failure -> requeued with backoff.
    await executeNextNotionJob({ jobs: f.jobs, store: f.store, deps: f.deps, copyImage: flakyCopier, backoffBaseMs: 20, backoffMaxMs: 50 });
    assert.equal((await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id }))?.state, "queued");
    await new Promise(resolve => setTimeout(resolve, 40));

    // Attempt 2 -> fails again -> retry budget exhausted -> dead_letter!
    await executeNextNotionJob({ jobs: f.jobs, store: f.store, deps: f.deps, copyImage: flakyCopier, backoffBaseMs: 20, backoffMaxMs: 50 });
    assert.equal((await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id }))?.state, "dead_letter");
    assert.equal(copyAttempts, 2);

    // Dead-lettered job is NEVER auto-claimed by workers.
    assert.equal(await f.store.claimNotionImportJob(), null);
    const backlog = await f.store.notionImportJobBacklog();
    assert.equal(backlog.states.dead_letter, 1);

    // Operator manually replays the DLQ job after upstream recovers.
    shouldFail = false;
    const replayed = await f.store.replayDeadLetterNotionImportJob({ jobId: job.id, actorId: f.actorId });
    assert.equal(replayed?.state, "queued");

    await executeNextNotionJob({ jobs: f.jobs, store: f.store, deps: f.deps, copyImage: flakyCopier });
    const done = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id });
    assert.equal(done?.state, "succeeded");
    assert.equal((await f.store.listMyArticles({ actorId: f.actorId, locale: "en" })).length, 1);
  });

  test(`${provider}: DB outage triggers worker backoff without crashing and recovers automatically`, options, async t => {
    const f = await createFixture(t, provider);
    const job = await f.enqueue(makeBundle(["DB Recovery Story"]), randomUUID(), 3);

    let outageRemaining = 2;
    const flakyStore: NotionJobsPersistencePort = {
      ...f.store,
      claimNotionImportJob: async input => {
        if (outageRemaining > 0) {
          outageRemaining -= 1;
          throw new Error("ECONNRESET: transient database outage");
        }
        return f.store.claimNotionImportJob(input);
      },
    };

    const backgroundFailures: string[] = [];
    const settings = notionWorkerSettings({ ...f.env, NOTION_IMPORT_WORKER_CONCURRENCY: "1" });
    const worker = createNotionImportWorker({
      jobs: f.jobs,
      store: flakyStore,
      deps: f.deps,
      settings,
      onBackgroundFailure: sample => backgroundFailures.push(sample.task),
    });
    worker.start();
    t.after(async () => { await worker.stop(); });

    await waitFor(async () => {
      const current = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: job.id });
      return current?.state === "succeeded" && worker.snapshot().succeededTotal === 1;
    });
    assert.ok(backgroundFailures.includes("notion_import_worker"));
    assert.equal(worker.snapshot().abnormalExitsTotal, 0);
    assert.equal(worker.snapshot().succeededTotal, 1);
  });

  test(`${provider}: API server runtime lifecycle runs worker, exposes real /metrics without secrets, and releases in-flight lease on shutdown`, options, async t => {
    const f = await createFixture(t, provider, {
      NOTION_IMPORT_WORKER_CONCURRENCY: "1",
      NOTION_IMPORT_WORKER_SHUTDOWN_GRACE_MS: "150",
    });

    // Gate image copy so we can catch an in-flight job right during shutdown!
    let inFlightStarted!: () => void;
    const inFlightPromise = new Promise<void>(resolve => { inFlightStarted = resolve; });
    let allowFinish = false;

    const server = createApiServer({
      store: f.store,
      env: f.env,
      copyNotionImage: async () => {
        inFlightStarted();
        while (!allowFinish) await new Promise(resolve => setTimeout(resolve, 25));
        return { ok: true as const, src: `/api/media/${randomUUID()}` };
      },
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    const auth = { authorization: `Bearer ${makeAccessToken(f.actorId)}` };

    // 1. Submit a job via real REST API (duplicate idempotency key returns same job).
    const bundle = makeBundle(["API Lifecycle Work"], 1);
    const dry = await importNotionBundle({ actorId: f.actorId, bundle, apply: false, deps: f.deps });
    const idemKey = `idem-${randomUUID()}`;
    const post1 = await fetch(`${base}/api/v1/imports/notion/jobs`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json", "idempotency-key": idemKey },
      body: JSON.stringify({ bundle, planToken: dry.planToken }),
    });
    assert.equal(post1.status, 202);
    const created1 = (await post1.json() as { data: { id: string } }).data;

    const post2 = await fetch(`${base}/api/v1/imports/notion/jobs`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json", "idempotency-key": idemKey },
      body: JSON.stringify({ bundle, planToken: dry.planToken }),
    });
    assert.equal(post2.status, 202);
    const created2 = (await post2.json() as { data: { id: string } }).data;
    assert.equal(created2.id, created1.id, "duplicate submission must return same job id");

    // Wait for worker to pick up the job in-flight.
    await inFlightPromise;

    // 2. Scrape real /metrics while in-flight and verify zero secret leakage.
    const metricsRes = await fetch(`${base}/metrics`);
    assert.equal(metricsRes.status, 200);
    const metricsText = await metricsRes.text();
    assert.match(metricsText, /no_wave_notion_import_telemetry_available 1/);
    assert.match(metricsText, /no_wave_notion_import_worker_active 1/);
    assert.match(metricsText, /no_wave_notion_import_worker_inflight_jobs 1/);
    assert.match(metricsText, /no_wave_notion_import_jobs_depth\{state="running"\} 1/);
    assert.equal(metricsText.includes("top-secret-token"), false);
    assert.equal(metricsText.includes("API Lifecycle Work"), false);
    assert.equal(metricsText.includes(f.actorId), false);

    // 3. Gracefully shut down the API while job is still in-flight.
    // Shutdown grace expires -> abort -> releaseNotionImportJobOnShutdown requeues job cleanly!
    const releaseTimer = setTimeout(() => { allowFinish = true; }, 250);
    const shutdownReport = await shutdownApiServer(server, { signal: "SIGTERM" });
    clearTimeout(releaseTimer);
    assert.equal(shutdownReport.exitCode, 0);

    // Verify NO permanently held running lease remains after shutdown.
    const afterShutdown = await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: created1.id });
    assert.equal(afterShutdown?.state, "queued", "in-flight job must be cleanly released back to queued on shutdown");
    const leaseRows = await f.query("SELECT lease_token, lease_expires_at FROM notion_import_jobs WHERE id = ?", [created1.id]);
    assert.equal(leaseRows[0].lease_token, null);
    assert.equal(leaseRows[0].lease_expires_at, null);

    // 4. Restart a fresh API server instance -> worker recovers and completes the job!
    const server2 = createApiServer({
      store: f.store,
      env: f.env,
      copyNotionImage: async () => ({ ok: true as const, src: `/api/media/${randomUUID()}` }),
    });
    await new Promise<void>(resolve => server2.listen(0, "127.0.0.1", resolve));
    const port2 = (server2.address() as { port: number }).port;
    t.after(async () => { await shutdownApiServer(server2, { signal: "SIGTERM" }); });

    await waitFor(async () => (await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: created1.id }))?.state === "succeeded");

    let metricsAfter = "";
    await waitFor(async () => {
      metricsAfter = await (await fetch(`http://127.0.0.1:${port2}/metrics`)).text();
      return /no_wave_notion_import_jobs_succeeded_total 1/.test(metricsAfter);
    });
    assert.match(metricsAfter, /no_wave_notion_import_jobs_succeeded_total 1/);
    assert.match(metricsAfter, /no_wave_notion_import_end_to_end_duration_ms_count 1/);
    assert.equal((await f.store.listMyArticles({ actorId: f.actorId, locale: "en" })).length, 1);
  });

  test(`${provider}: queued and in-flight cancellation both stop execution cleanly`, options, async t => {
    const f = await createFixture(t, provider);
    const queuedJob = await f.enqueue(makeBundle(["Cancel Queued"]), randomUUID(), 3);
    const cancelledQueued = await f.store.cancelNotionImportJob({ actorId: f.actorId, jobId: queuedJob.id });
    assert.equal(cancelledQueued?.state, "cancelled");
    assert.equal(await f.store.claimNotionImportJob(), null);

    const runningJob = await f.enqueue(makeBundle(["Cancel Running"], 1), randomUUID(), 3);
    await executeNextNotionJob({
      jobs: f.jobs,
      store: f.store,
      deps: f.deps,
      copyImage: async () => {
        await f.store.cancelNotionImportJob({ actorId: f.actorId, jobId: runningJob.id });
        return { ok: true as const, src: `/api/media/${randomUUID()}` };
      },
    });
    assert.equal((await f.store.getMyNotionImportJob({ actorId: f.actorId, jobId: runningJob.id }))?.state, "cancelled");
    assert.equal((await f.store.listMyArticles({ actorId: f.actorId, locale: "en" })).length, 0);
  });

  test(`${provider}: metrics collector distinguishes telemetry unavailable from empty zero backlog`, options, async t => {
    const f = await createFixture(t, provider);
    const brokenStore: NotionJobsPersistencePort = {
      ...f.store,
      notionImportJobBacklog: async () => { throw new Error("DB_UNAVAILABLE"); },
    };
    const settings = notionWorkerSettings(f.env);
    const worker = createNotionImportWorker({ jobs: f.jobs, store: brokenStore, deps: f.deps, settings });
    const snapshot = await worker.collectObservabilitySnapshot({ forceFresh: true });
    assert.equal(snapshot.telemetryAvailable, false);
    assert.equal(snapshot.telemetryCollectionFailures, 1);
    assert.equal(snapshot.status, "degraded");
    assert.ok(snapshot.alerts.some(a => a.code === "notion_telemetry_unavailable"));
    const prom = await worker.renderMetrics();
    assert.match(prom, /no_wave_notion_import_telemetry_available 0/);
    assert.match(prom, /no_wave_notion_import_telemetry_collection_failures_total 1/);
  });
}
