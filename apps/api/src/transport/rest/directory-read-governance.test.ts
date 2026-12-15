/**
 * The governance of the four public directory reads (issue #438).
 *
 * `GET /users`, `GET /authors`, `GET /tags` and `GET /categories` are the only
 * reads an unauthenticated caller can use to make the database read a whole
 * directory: every profile, every author, every taxonomy the site has, with a
 * filter that cannot use an index. They were outside every layer of
 * protection — not in the admission pool, not in the read budget, not in the
 * rate limiter — so a handful of concurrent requests could take the whole site
 * down, writes and logins included.
 *
 * These are the tests that say the protection is there: the same 503 the
 * article collection has always answered, a per-address budget with a
 * `Retry-After`, and the hard caps that keep one request's scan bounded.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createApiServer } from "../../server.ts";
import { completeFakeAdapter } from "../../test-support/rest-server-harness.ts";

/** The four reads that are charged to the directory read budget. */
const DIRECTORY_READS = [
  "/api/v1/users?query=someone",
  "/api/v1/authors",
  "/api/v1/tags",
  "/api/v1/categories",
] as const;

type StoreOverrides = Parameters<typeof completeFakeAdapter>[0];

/**
 * A fake store whose directory reads answer an empty directory.
 *
 * The default fake answers `null` for every port method it does not implement,
 * and a directory route maps over its answer — so the empty arrays are what a
 * real store would return for a site with nobody in it.
 */
function directoryStore(overrides: StoreOverrides = {}): ReturnType<typeof completeFakeAdapter> {
  return completeFakeAdapter({
    async searchAuthors() { return []; },
    async searchUsers() { return []; },
    async listTaxonomies() { return []; },
    async listPublishedArticles() { return []; },
    ...overrides,
  });
}

async function withApiServer(
  run: (origin: string) => Promise<void>,
  options: { env?: NodeJS.ProcessEnv; store?: StoreOverrides } = {},
): Promise<void> {
  const server = createApiServer({
    env: { API_METRICS_ENABLED: "true", ...(options.env ?? {}) },
    logger: () => {},
    store: directoryStore(options.store ?? {}),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/**
 * The admission pool is saturated: one directory read holds the only slot and
 * the next one is told the capacity is gone.
 *
 * The pool is shared with the article collection on purpose. Two pools would
 * raise the bound on how much the database may be doing at once instead of
 * keeping it.
 */
test("a saturated admission pool refuses the directory reads with 503 COLLECTION_BUSY", { timeout: 5000 }, async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const reads: string[] = [];

  await withApiServer(async (origin) => {
    const holding = fetch(`${origin}/api/v1/authors?query=hold`);
    void holding.catch(() => {});
    await started;

    for (const path of DIRECTORY_READS) {
      const refused = await fetch(`${origin}${path}`);
      assert.equal(refused.status, 503, `${path} must be refused while the pool is full`);
      assert.equal(refused.headers.get("retry-after"), "1");
      assert.equal((await refused.json()).error.code, "COLLECTION_BUSY");
    }
    // The refusals never reached the database.
    assert.deepEqual(reads, ["hold"]);

    // Health and identity are not collection reads: they must not queue
    // behind a directory scan.
    assert.equal((await fetch(`${origin}/health`)).status, 200);
    assert.equal((await fetch(`${origin}/api/v1/me`)).status, 401);

    release();
    assert.equal((await holding).status, 200);
    assert.equal((await fetch(`${origin}/api/v1/authors?query=after`)).status, 200);
    assert.deepEqual(reads, ["hold", "after"]);
  }, {
    env: { API_COLLECTION_CONCURRENCY: "1", API_COLLECTION_QUEUE: "0" },
    store: {
      async searchAuthors(input: { query?: string } = {}) {
        reads.push(input.query ?? "");
        if (input.query === "hold") { entered(); await blocked; }
        return [];
      },
    },
  });
});

/**
 * The per-address budget.
 *
 * The reads are public, so the bucket is charged to the address the transport
 * already resolved — never to an account the caller may not have, and never to
 * a header the caller can write.
 */
test("the directory reads are charged to the caller's address and answer 429 with a retry-after", { timeout: 5000 }, async () => {
  const charged: { key: string; limit: number }[] = [];
  await withApiServer(async (origin) => {
    for (const path of DIRECTORY_READS) {
      const refused = await fetch(`${origin}${path}`);
      assert.equal(refused.status, 429, `${path} must be throttled`);
      assert.equal((await refused.json()).error.code, "RATE_LIMITED");
      const retryAfter = Number(refused.headers.get("retry-after"));
      assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, "the refusal names when to come back");
    }
    assert.equal(charged.length, DIRECTORY_READS.length, "every directory read is charged once");
    assert.ok(charged.every((bucket) => bucket.limit === 120), "the documented budget is 120 reads a minute");
    assert.ok(charged.every((bucket) => /^[a-f0-9]{64}$/.test(bucket.key)), "the bucket key is an opaque digest");
    assert.equal(new Set(charged.map((bucket) => bucket.key)).size, 1, "the four reads share one budget");
  }, {
    store: {
      async consumeRateLimit(input: { key: string; limit: number }) {
        charged.push({ key: input.key, limit: input.limit });
        return { allowed: false, resetAt: new Date(Date.now() + 30_000).toISOString() };
      },
    },
  });
});

test("the directory read budget does not throttle the article collection", { timeout: 5000 }, async () => {
  const charged: string[] = [];
  await withApiServer(async (origin) => {
    // One directory read charges one bucket; the article collection charges
    // none, because it is not a directory read.
    assert.equal((await fetch(`${origin}/api/v1/authors`)).status, 200);
    assert.equal(charged.length, 1);
    assert.equal((await fetch(`${origin}/api/v1/articles`)).status, 200);
    assert.equal(charged.length, 1, "the article collection is not charged to the directory budget");
  }, {
    store: {
      async consumeRateLimit(input: { key: string }) {
        charged.push(input.key);
        return { allowed: true, resetAt: new Date(Date.now() + 60_000).toISOString() };
      },
    },
  });
});

/**
 * A caller who goes away must not leave the database working.
 *
 * The read budget's signal is what the stores watch, so a directory read that
 * nobody is waiting for stops: on PostgreSQL the driver cancels the statement,
 * and on SQLite the next statement never begins. This test watches the signal
 * the store was handed, because that is the seam the two providers share.
 */
test("a directory read that is cancelled hands the database an aborted signal", { timeout: 5000 }, async () => {
  let observed: AbortSignal | undefined;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });

  await withApiServer(async (origin) => {
    const controller = new AbortController();
    const pending = fetch(`${origin}/api/v1/authors?query=cancel`, { signal: controller.signal }).catch(() => null);
    await started;
    assert.ok(observed, "the store was handed the read's cancellation");
    assert.equal(observed.aborted, false, "the read is still wanted while the caller waits");
    controller.abort();
    await pending;
    // The connection closed; the budget cancelled the read.
    for (let attempt = 0; attempt < 50 && observed?.aborted !== true; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(observed?.aborted, true, "the database work was cancelled with the request");
    release();
  }, {
    store: {
      async searchAuthors(input: { signal?: AbortSignal } = {}) {
        observed = input.signal;
        entered();
        await blocked;
        return [];
      },
    },
  });
});

/**
 * A read that runs out of time is answered 504, and its database work stops.
 *
 * The deadline belongs to the collection read, so a directory read has one
 * too. The 504 is written by the budget, which then cancels the read: the
 * query does not keep running after the client has been told the answer.
 */
test("a directory read that runs out of time answers 504 and cancels its query", { timeout: 5000 }, async () => {
  let observed: AbortSignal | undefined;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });

  await withApiServer(async (origin) => {
    const pending = fetch(`${origin}/api/v1/authors?query=slow`);
    await started;
    const response = await pending;
    assert.equal(response.status, 504, "the deadline is the budget's, and it answers");
    assert.equal((await response.json()).error.code, "COLLECTION_READ_TIMEOUT");
    for (let attempt = 0; attempt < 50 && observed?.aborted !== true; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(observed?.aborted, true, "the query was cancelled with the deadline");
    release();
  }, {
    env: { API_COLLECTION_READ_TIMEOUT_MS: "100" },
    store: {
      async searchAuthors(input: { signal?: AbortSignal } = {}) {
        observed = input.signal;
        entered();
        await blocked;
        return [];
      },
    },
  });
});

/**
 * The scan cost of one request is bounded (issue #438, acceptance 4).
 *
 * The directory answers a bare array, so there is no cursor to page with: the
 * caps on `limit` and `offset` are the only thing that keeps a single request
 * from asking the database for an unbounded stretch of the directory. They are
 * enforced at the transport, and the stores enforce them again.
 */
test("the directory reads refuse a page that is larger or deeper than the cap", { timeout: 5000 }, async () => {
  await withApiServer(async (origin) => {
    const cases: [string, number][] = [
      ["/api/v1/authors?limit=101", 400],
      ["/api/v1/authors?offset=100001", 400],
      ["/api/v1/authors?limit=0", 400],
      ["/api/v1/authors?offset=-1", 400],
      ["/api/v1/tags?limit=101", 400],
      ["/api/v1/tags?offset=1000001", 400],
      ["/api/v1/categories?limit=101", 400],
      ["/api/v1/categories?offset=1000001", 400],
      ["/api/v1/users?limit=101", 400],
      ["/api/v1/users?limit=0", 400],
      // The caps are boundaries, not off-by-one accidents.
      ["/api/v1/authors?limit=100&offset=100000", 200],
      ["/api/v1/tags?limit=100&offset=1000000", 200],
    ];
    for (const [path, status] of cases) {
      const response = await fetch(`${origin}${path}`);
      assert.equal(response.status, status, `${path} must answer ${status}`);
      await response.arrayBuffer();
    }
  });
});
