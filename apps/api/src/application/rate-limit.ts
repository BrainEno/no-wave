import { createHmac, randomBytes } from "node:crypto";
import { ReadRateLimitError, WriteRateLimitError } from "../domain/errors.ts";
import { runReportedTask, type BackgroundFailureReporter } from "./background-tasks.ts";

export type RateLimitBucket = {
  key: string;
  limit: number;
  windowSeconds: number;
};
export type RateLimitStore = {
  consumeRateLimit(input: RateLimitBucket): Promise<{ allowed: boolean; resetAt: string }>;
  pruneExpiredIdentityState?: () => Promise<unknown>;
};
export type WriteRateLimitPolicy = {
  endpoint: string;
  windowSeconds: number;
  ipLimit: number;
  userLimit: number;
};

/**
 * One entry per mutating route, keyed by `<METHOD> <route id>`.
 *
 * The key is the route table's identity, not a path. That matters twice:
 *
 * - a renamed path keeps its bucket, so renaming a route cannot silently stop
 *   throttling it (the previous resolution was a hand-written list of path
 *   regexes — a second route table nothing could keep honest);
 * - there is no default entry. An unknown route does not fall back to "some
 *   limits": `assertWriteRateLimitsCoverRoutes` refuses to boot, and
 *   `resolveWriteRateLimitPolicy` answers `null` for anything it does not name.
 *
 * `endpoint` is the canonical operation name the HMAC bucket keys are derived
 * from (ADR 0011 §3). Two routes that are one operation on the product level —
 * `POST tags` and `POST taxonomies` — deliberately share it, and the two methods
 * of one route (`PUT` vs `DELETE` on an article) deliberately do not.
 */
const POLICIES: Readonly<Record<string, WriteRateLimitPolicy>> = Object.freeze({
  "POST articles": { endpoint: "article.create", windowSeconds: 3600, ipLimit: 30, userLimit: 10 },
  "PUT articles.item": { endpoint: "article.update", windowSeconds: 3600, ipLimit: 60, userLimit: 20 },
  // Deleting a work is the most expensive write in the API: it also writes one
  // notification per commenter (bounded, but real work), so it is throttled like
  // a creation rather than like a click.
  "DELETE articles.item": { endpoint: "article.delete", windowSeconds: 60, ipLimit: 60, userLimit: 20 },
  "POST articles.restore": { endpoint: "article.restore", windowSeconds: 60, ipLimit: 60, userLimit: 20 },
  "PUT articles.like": { endpoint: "article.like.set", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  // A view beacon: the dedupe key already limits one hit per reader per day, and
  // this is what stops a caller who does not bother inventing new readers.
  "POST articles.views": { endpoint: "article.view", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST articles.comments": { endpoint: "comment.create", windowSeconds: 60, ipLimit: 60, userLimit: 20 },
  // An edit writes one row and sends no notification, so it is throttled like the
  // delete next to it rather than like a creation.
  "PATCH comments.item": { endpoint: "comment.update", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "DELETE comments.item": { endpoint: "comment.delete", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST me.media": { endpoint: "media.upload", windowSeconds: 3600, ipLimit: 20, userLimit: 10 },
  // Every media (row) delete is guarded by a reference check; since #217 that
  // check can also scan bodies, so it costs more than the row it removes.
  "DELETE me.media.item": { endpoint: "media.delete", windowSeconds: 60, ipLimit: 60, userLimit: 20 },
  "PUT me.profile": { endpoint: "profile.update", windowSeconds: 3600, ipLimit: 60, userLimit: 20 },
  // Editorial writes: few callers, whole-site consequences.
  "PUT featured": { endpoint: "featured.set", windowSeconds: 60, ipLimit: 30, userLimit: 10 },
  "PUT users.role": { endpoint: "user.role.set", windowSeconds: 60, ipLimit: 30, userLimit: 10 },
  "POST users.follow": { endpoint: "user.follow", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "DELETE users.follow": { endpoint: "user.unfollow", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST tags": { endpoint: "taxonomy.create", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST taxonomies": { endpoint: "taxonomy.create", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "DELETE taxonomies.item": { endpoint: "taxonomy.delete", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  // An import writes many works in one request, so it is throttled over a longer
  // window than a single create: ten per ten minutes per account is enough for a
  // careful author (a dry run, a few applies, a retry after a fixed bundle) and
  // far too few for a loop. The report is what makes retrying rarely necessary:
  // a failed page is named, so the fix is a new bundle, not another attempt.
  "POST imports.notion": { endpoint: "import.notion", windowSeconds: 600, ipLimit: 20, userLimit: 10 },
  // A pull is many short Notion reads (ADR 0052): one listing plus a slice per
  // ~minute of reading. Its own budget, so pulling never spends the import's.
  "POST imports.notion.fetch": { endpoint: "import.notion.fetch", windowSeconds: 600, ipLimit: 120, userLimit: 60 },
  // Starting and finishing a Notion authorization (ADR 0053): an author needs one
  // of each per import, a few more after a cancelled popup.
  "POST imports.notion.oauth.start": { endpoint: "import.notion.oauth.start", windowSeconds: 600, ipLimit: 20, userLimit: 10 },
  "POST imports.notion.oauth.exchange": { endpoint: "import.notion.oauth.exchange", windowSeconds: 600, ipLimit: 20, userLimit: 10 },
  "POST imports.notion.jobs": { endpoint: "import.notion", windowSeconds: 600, ipLimit: 20, userLimit: 10 },
  "DELETE imports.notion.jobs.item": { endpoint: "import.notion.cancel", windowSeconds: 60, ipLimit: 120, userLimit: 30 },
  "POST conversations": { endpoint: "conversation.create", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST conversations.messages": { endpoint: "message.send", windowSeconds: 60, ipLimit: 120, userLimit: 30 },
  // ADR 0070 §6: withdrawing a message is rarer than sending one and no
  // heavier, so it gets its own budget rather than a share of the send one.
  "POST conversations.messages.revoke": { endpoint: "message.revoke", windowSeconds: 60, ipLimit: 120, userLimit: 30 },
  // ADR 0070 §2: blocking somebody is a decision, not a click — a handful a
  // day is plenty, and the per-account budget is what stops one account from
  // blocking a list of people one after another.
  "POST blocks": { endpoint: "message.block", windowSeconds: 3600, ipLimit: 30, userLimit: 10 },
  "DELETE blocks.item": { endpoint: "message.unblock", windowSeconds: 60, ipLimit: 120, userLimit: 30 },
  // ADR 0070 §3: a receiving preference is a setting, not an event.
  "PUT message-preferences": { endpoint: "message.preference.set", windowSeconds: 3600, ipLimit: 60, userLimit: 20 },
  // ADR 0070 §7: switching the account off ends every session, so it is
  // deliberately hard to do by accident.
  "POST me.deactivation": { endpoint: "account.deactivate", windowSeconds: 3600, ipLimit: 10, userLimit: 5 },
  "POST me.newsletter.drafts": { endpoint: "newsletter.draft.save", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST me.newsletter.campaigns": { endpoint: "newsletter.campaign.create", windowSeconds: 600, ipLimit: 20, userLimit: 10 },
  "POST me.newsletter.dispatch": { endpoint: "newsletter.dispatch", windowSeconds: 60, ipLimit: 30, userLimit: 15 },
  "POST me.newsletter.calendar": { endpoint: "newsletter.calendar.save", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "DELETE me.newsletter.calendar.item": { endpoint: "newsletter.calendar.delete", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST newsletter.subscribe": { endpoint: "newsletter.subscribe", windowSeconds: 600, ipLimit: 30, userLimit: 15 },
  "POST newsletter.confirm": { endpoint: "newsletter.confirm", windowSeconds: 600, ipLimit: 60, userLimit: 30 },
  "POST newsletter.unsubscribe": { endpoint: "newsletter.unsubscribe", windowSeconds: 600, ipLimit: 120, userLimit: 60 },
  "POST newsletter.webhooks": { endpoint: "newsletter.webhook", windowSeconds: 60, ipLimit: 600, userLimit: 600 },
  "POST me.submissions.create": { endpoint: "submissions.create", windowSeconds: 600, ipLimit: 30, userLimit: 15 },
  "POST me.submissions.assign": { endpoint: "submissions.assign", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST me.submissions.ballots": { endpoint: "submissions.ballot", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST me.submissions.decision": { endpoint: "submissions.decision", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST me.submissions.revisions": { endpoint: "submissions.revision", windowSeconds: 600, ipLimit: 30, userLimit: 15 },
  "POST me.submissions.withdraw": { endpoint: "submissions.withdraw", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST me.submissions.serializations": { endpoint: "submissions.serialization.save", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "DELETE me.submissions.serializations.item": { endpoint: "submissions.serialization.delete", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST me.articles.revisions": { endpoint: "articles.revisions.create", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "PUT me.articles.rights": { endpoint: "articles.rights.save", windowSeconds: 60, ipLimit: 60, userLimit: 30 },
  "POST me.articles.attestations": { endpoint: "articles.attestations.issue", windowSeconds: 600, ipLimit: 30, userLimit: 15 },
  "PATCH conversations.participants": { endpoint: "conversation.participants.update", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "PUT conversations.read": { endpoint: "conversation.read", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "DELETE conversations.item": { endpoint: "conversation.delete", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "DELETE me.session": { endpoint: "session.revoke", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  // ADR 0026: a report flood is the abuse the moderation feature must not
  // become. The queue is bounded by the case, not by the report count.
  "POST reports": { endpoint: "moderation.report", windowSeconds: 3600, ipLimit: 60, userLimit: 20 },
  "POST me.moderation-decisions.item.appeals": { endpoint: "moderation.appeal", windowSeconds: 3600, ipLimit: 60, userLimit: 20 },
  "POST admin.moderation.cases.item.decisions": { endpoint: "moderation.decide", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST admin.moderation.appeals.item.resolutions": { endpoint: "moderation.resolve", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST admin.governance.holds.reassess": { endpoint: "governance.hold.reassess", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST admin.governance.escalations.sweep": { endpoint: "governance.escalation.sweep", windowSeconds: 60, ipLimit: 30, userLimit: 15 },
  "POST admin.governance.escalations.status": { endpoint: "governance.escalation.status", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST admin.governance.policy": { endpoint: "governance.policy.publish", windowSeconds: 600, ipLimit: 30, userLimit: 15 },
  "POST admin.governance.transparency.snapshots": { endpoint: "governance.transparency.snapshot", windowSeconds: 600, ipLimit: 30, userLimit: 15 },
  "PUT me.notifications.read": { endpoint: "notification.read", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
  "POST me.notifications.read-all": { endpoint: "notification.read-all", windowSeconds: 60, ipLimit: 120, userLimit: 60 },
});

/** Methods that can change state, and therefore need a policy or an exemption. */
const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Write routes the generic limiter deliberately does not cover.
 *
 * These are throttled by the identity service instead, which runs *before* this
 * one and keeps its own durable per-account and per-address buckets. They are
 * named here — by route id, like the policy table — so
 * `assertWriteRateLimitsCoverRoutes` can tell "handled elsewhere" from
 * "forgotten". Without the list those two states look identical: neither has a
 * generic policy.
 */
export const IDENTITY_THROTTLED_ROUTE_IDS: readonly string[] = Object.freeze([
  "auth",
  "me.password",
  "me.email",
  "me.email-verification",
  "me.sessions",
  "me.sessions.item",
]);

/** The table key for one route and method. */
function writeRateLimitPolicyKey(method: string, routeId: string): string {
  return `${method.toUpperCase()} ${routeId}`;
}

/** The read table uses the same key shape as the write table. */
function readRateLimitPolicyKey(method: string, routeId: string): string {
  return `${method.toUpperCase()} ${routeId}`;
}

/**
 * The read budget for the public directory and search endpoints (issue #438).
 *
 * These four reads are the only ones an unauthenticated caller can use to make
 * the database do a full scan: `GET /users`, `GET /authors`, `GET /tags` and
 * `GET /categories` each read a directory of every profile, work or taxonomy
 * the site has, and none of them needs a session. The admission pool bounds how
 * many of them run at once; this policy bounds how many a single address may
 * *start*, which is the half an attacker with many connections would otherwise
 * get for free.
 *
 * One budget for all four, on purpose: they cost the same order of magnitude,
 * they answer the same product question ("what does this site contain?"), and a
 * caller that is throttled on one of them has no business hammering the other
 * three either. The limit is per address, never per account: the whole point is
 * that the caller does not need an account.
 */
export type ReadRateLimitPolicy = {
  /** The canonical operation name the HMAC bucket keys are derived from. */
  endpoint: string;
  windowSeconds: number;
  /** How many reads one address may start inside one window. */
  limit: number;
};

/**
 * The single read policy the four directory endpoints share.
 *
 * The numbers are a budget for a reader, not a wall: the author directory, the
 * tag list and the category index are pages somebody browses and a search box
 * somebody types into, so a few dozen reads a minute per address is ordinary
 * use. It is also two orders of magnitude below what an unthrottled loop can
 * reach, which is the difference between "a page" and "a full table scan per
 * request".
 */
export const DIRECTORY_READ_RATE_LIMIT: ReadRateLimitPolicy = Object.freeze({
  endpoint: "directory.read",
  windowSeconds: 60,
  limit: 120,
});

/**
 * The route ids that are charged to the directory read budget.
 *
 * Keyed by `<METHOD> <route id>`, like the write table: `tags` answers `GET`
 * and `POST`, and only the read is a directory read. The route id is the route
 * table's own identity, so a resource id or a slug can never become part of a
 * bucket key.
 */
const READ_POLICIES: Readonly<Record<string, ReadRateLimitPolicy>> = Object.freeze({
  "GET users": DIRECTORY_READ_RATE_LIMIT,
  "GET authors": DIRECTORY_READ_RATE_LIMIT,
  "GET tags": DIRECTORY_READ_RATE_LIMIT,
  "GET categories": DIRECTORY_READ_RATE_LIMIT,
});

/**
 * The read policy for a request the transport already matched.
 *
 * `null` means "not a directory read": unthrottled by *this* limiter, never
 * silently throttled by some default. Every route the route table marks as a
 * directory read has to be listed here — the boot check below is what makes
 * that a requirement rather than a hope.
 */
export function resolveReadRateLimitPolicy(method: string, routeId: string | null): ReadRateLimitPolicy | null {
  if (typeof routeId !== "string" || routeId.length === 0) return null;
  return READ_POLICIES[readRateLimitPolicyKey(method, routeId)] ?? null;
}

/**
 * The policy for a request the transport already matched.
 *
 * `routeId` is the matched route's id (`null` when nothing matched), so resource
 * ids and slugs are never part of the lookup and can never become part of a
 * bucket key. An unknown route answers `null`: unthrottled by *this* limiter,
 * never silently throttled by some default. Every such case has to be listed in
 * `IDENTITY_THROTTLED_ROUTE_IDS` or given a policy — the boot check below and its
 * test are what make that a requirement rather than a hope.
 */
export function resolveWriteRateLimitPolicy(method: string, routeId: string | null): WriteRateLimitPolicy | null {
  if (typeof routeId !== "string" || routeId.length === 0) return null;
  return POLICIES[writeRateLimitPolicyKey(method, routeId)] ?? null;
}

type RateLimitedRoute = { id: string; methods: readonly string[] };

/**
 * Refuse to start when the policy table and the route table disagree.
 *
 * This is the structural half of the fix: the old resolver was a second,
 * hand-written route list, and nothing could tell "throttled elsewhere" from
 * "forgotten" — five write routes had shipped unthrottled before a test noticed.
 * Called by the transport (which owns the route table) at module load, so a route
 * added, renamed or deleted without its policy fails at boot instead of going
 * quietly unthrottled. The unit test calls it too, so a failure is reported as a
 * readable assertion rather than an import-time stack.
 */
export function assertWriteRateLimitsCoverRoutes(routes: readonly RateLimitedRoute[]): void {
  const mutating = new Map<string, string>();
  for (const route of routes) {
    for (const method of route.methods) {
      if (WRITE_METHODS.has(method)) mutating.set(writeRateLimitPolicyKey(method, route.id), route.id);
    }
  }

  const problems: string[] = [];
  for (const [key, routeId] of mutating) {
    if (key in POLICIES) {
      if (IDENTITY_THROTTLED_ROUTE_IDS.includes(routeId)) {
        problems.push(`${key} has a generic policy but is also throttled by the identity service`);
      }
      continue;
    }
    if (IDENTITY_THROTTLED_ROUTE_IDS.includes(routeId)) continue;
    problems.push(`${key} has no policy and no identity-service exemption`);
  }
  for (const key of Object.keys(POLICIES)) {
    if (!mutating.has(key)) problems.push(`${key} has a policy but is not a mutating route`);
  }
  for (const routeId of IDENTITY_THROTTLED_ROUTE_IDS) {
    const anyMutating = [...mutating.values()].some((id) => id === routeId);
    if (!anyMutating) problems.push(`${routeId} is exempt from the generic limiter but is not a mutating route`);
  }

  if (problems.length > 0) {
    throw new Error(`The write rate-limit table does not match the route table: ${problems.join("; ")}.`);
  }
}

/**
 * Refuse to start when the directory read policy and the route table disagree.
 *
 * The write side has the same shape for the same reason: a limiter that is
 * pointed at a route that no longer exists is a limiter that no longer runs.
 * Here the two tables are checked against each other in both directions:
 *
 * - a route the table marks as a directory read that has no policy (a new
 *   search endpoint that nobody gave a budget), and
 * - a policy that no marked route points at (a renamed or removed route).
 *
 * The route table is the only thing that knows a route exists, so this runs at
 * module load there, and the unit test calls it too.
 */
export function assertReadRateLimitsCoverRoutes(routes: readonly (RateLimitedRoute & { directoryRead?: boolean })[]): void {
  const problems: string[] = [];
  const marked = new Set<string>();

  for (const route of routes) {
    if (route.directoryRead !== true) continue;
    marked.add(route.id);
    if (!route.methods.includes("GET")) {
      problems.push(`${route.id} is marked as a directory read but does not answer GET`);
      continue;
    }
    if (!(readRateLimitPolicyKey("GET", route.id) in READ_POLICIES)) {
      problems.push(`${route.id} is marked as a directory read but has no read rate-limit policy`);
    }
  }
  for (const key of Object.keys(READ_POLICIES)) {
    const routeId = key.slice(key.indexOf(" ") + 1);
    if (!marked.has(routeId)) problems.push(`${key} has a read policy but is not a directory read`);
  }

  if (problems.length > 0) {
    throw new Error(`The read rate-limit table does not match the route table: ${problems.join("; ")}.`);
  }
}

/**
 * The HMAC namespace a bucket key is derived in.
 *
 * Two namespaces, never one: a read bucket and a write bucket that share a key
 * would let a caller spend the write budget by reading, or the read budget by
 * writing. The version suffix is what makes a change to the derivation a new
 * namespace instead of a silent reinterpretation of the rows already stored.
 */
const BUCKET_NAMESPACES = Object.freeze({
  write: "bot-thk:write-rate-limit:v1",
  read: "bot-thk:read-rate-limit:v1",
});

function bucketKey(secret: string, namespace: string, endpoint: string, scope: "user" | "ip", subject: string): string {
  const namespaced = createHmac("sha256", secret).update(namespace).digest();
  return createHmac("sha256", namespaced).update(JSON.stringify([endpoint, scope, subject])).digest("hex");
}

function retryAfterSeconds(resetAt: string, windowSeconds: number): number {
  const reset = new Date(resetAt).getTime();
  if (!Number.isFinite(reset)) throw new Error("Rate limiter returned an invalid reset time.");
  return Math.max(1, Math.ceil((reset - Date.now()) / 1000)) || windowSeconds;
}

export function createRateLimitService({ store, env, onBackgroundFailure = null }: {
  store: RateLimitStore;
  env: NodeJS.ProcessEnv;
  /** Where a failed expired-state prune goes (audit F-22). */
  onBackgroundFailure?: BackgroundFailureReporter;
}) {
  let rateOperations = 0;
  // The read budget must work on an instance that has no identity configured:
  // these four reads are public, so "no JWT secret" must not mean "no limit".
  // The JWT secret is still the first choice — it is already a secret the
  // instance has, and it keeps the buckets shared between the instances of one
  // deployment. Without it the buckets are derived from a secret this process
  // made up, which still caps one process but not a fleet: an operator who
  // wants a fleet-wide budget configures a JWT secret, exactly as the write
  // limiter already requires for the same reason.
  const readSecret = (() => {
    const configured = env.AUTH_JWT_SECRET;
    if (typeof configured === "string" && Buffer.byteLength(configured, "utf8") >= 32) return configured;
    return randomBytes(32).toString("hex");
  })();

  return Object.freeze({
    /**
     * Charge the buckets for one already-matched write.
     *
     * The caller resolves the policy from the route id, so this function never
     * re-derives an operation name from a path — a second opinion about what a
     * request is, which is how the two lists drifted apart in the first place.
     */
    async checkWrite(input: {
      policy: WriteRateLimitPolicy;
      ip: string;
      actorId: string | null;
    }): Promise<void> {
      const policy = input.policy;

      // All successful private writes already require a valid JWT configuration.
      // During a misconfigured startup, leave the existing authentication path
      // to fail closed with its established error instead of masking it here.
      const secret = env.AUTH_JWT_SECRET;
      if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) return;

      // Opportunistic expired-state cleanup, every 128 checks. It is a supplement
      // to the scheduled `runMaintenance`, not the trigger: an instance with no
      // writes never reaches this line.
      rateOperations += 1;
      if (rateOperations >= 128) {
        rateOperations = 0;
        if (typeof store.pruneExpiredIdentityState === "function") {
          // Reported and swallowed. This used to be awaited bare, so a failed
          // prune answered the *user's write* with a 500 — a maintenance problem
          // charged to whoever happened to be writing at the time.
          await runReportedTask({
            task: "identity-prune",
            report: onBackgroundFailure,
            work: () => store.pruneExpiredIdentityState!(),
          });
        }
      }

      // Charge the authenticated user's route bucket first. A blocked user
      // therefore cannot consume the shared IP allowance for other users.
      const buckets: RateLimitBucket[] = [];
      if (input.actorId) {
        buckets.push({
          key: bucketKey(secret, BUCKET_NAMESPACES.write, policy.endpoint, "user", input.actorId),
          limit: policy.userLimit,
          windowSeconds: policy.windowSeconds,
        });
      }
      buckets.push({
        key: bucketKey(secret, BUCKET_NAMESPACES.write, policy.endpoint, "ip", input.ip || "unknown"),
        limit: policy.ipLimit,
        windowSeconds: policy.windowSeconds,
      });

      for (const bucket of buckets) {
        const result = await store.consumeRateLimit(bucket);
        if (!result || typeof result.allowed !== "boolean" || typeof result.resetAt !== "string") {
          throw new Error("Rate limiter returned an invalid response.");
        }
        if (!result.allowed) {
          throw new WriteRateLimitError(retryAfterSeconds(result.resetAt, policy.windowSeconds));
        }
      }
    },

    /**
     * Charge the budget for one already-matched public directory read.
     *
     * One bucket, keyed by the address the transport already resolved (the
     * signed BFF address when the bridge is configured, otherwise the socket
     * peer or the configured trusted-proxy hop — never a bare
     * `X-Forwarded-For`). No account is involved: the reads are public, so a
     * caller without a session is exactly the caller this budget is for.
     */
    async checkRead(input: {
      policy: ReadRateLimitPolicy;
      ip: string;
    }): Promise<void> {
      const policy = input.policy;
      const bucket: RateLimitBucket = {
        key: bucketKey(readSecret, BUCKET_NAMESPACES.read, policy.endpoint, "ip", input.ip || "unknown"),
        limit: policy.limit,
        windowSeconds: policy.windowSeconds,
      };
      const result = await store.consumeRateLimit(bucket);
      if (!result || typeof result.allowed !== "boolean" || typeof result.resetAt !== "string") {
        throw new Error("Rate limiter returned an invalid response.");
      }
      if (!result.allowed) {
        throw new ReadRateLimitError(retryAfterSeconds(result.resetAt, policy.windowSeconds));
      }
    },
  });
}
