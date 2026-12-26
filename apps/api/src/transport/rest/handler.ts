import { createNotionJobPoller } from "../../application/notion-job-poll.ts";
import { HttpCollectionAdmission as InputAdmission } from "../../infrastructure/http-collection-admission.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CollectionReadLease, HttpCollectionAdmission } from "../../infrastructure/http-collection-admission.ts";
import { CollectionReadBudget, collectionReadTimeout } from "./collection-read-budget.ts";
import { createIdentityService } from "../../application/identity.ts";
import { createRateLimitService, type RateLimitBucket, type RateLimitStore } from "../../application/rate-limit.ts";
import type { BackgroundFailureReporter } from "../../application/background-tasks.ts";
import { createBffClientAddressResolver } from "./bff-client-address.ts";
import { resolveRestRoute } from "./routes.ts";
import { REST_ROUTE_GROUPS } from "./routes/index.ts";
import { createNotionJobService } from "../../application/notion-job-service.ts";
import type { SocialObservability } from "../../infrastructure/social-observability.ts";
import type { NewsletterStudioService } from "../../application/newsletter-studio-service.ts";
import type { SubmissionsRuntimeService } from "../../application/submissions-runtime-service.ts";
import type { GovernanceRuntimeService } from "../../application/governance-service.ts";
import {
  createGovernanceRuntime,
  getAttachedGovernanceRuntime,
  type GovernanceRuntime,
} from "../../infrastructure/governance-runtime.ts";
import type { CreatorTrustService } from "../../application/creator-trust-service.ts";
import {
  createCreatorTrustRuntime,
  getAttachedCreatorTrust,
  type CreatorTrustRuntime,
} from "../../infrastructure/creator-trust-runtime.ts";
import {
  createSubmissionsDeskRuntime,
  getAttachedSubmissionsDesk,
  type SubmissionsDeskRuntime,
} from "../../infrastructure/submissions-desk-runtime.ts";
import {
  createNewsletterStudioRuntime,
  getAttachedNewsletterStudio,
  type NewsletterStudioRuntime,
} from "../../infrastructure/newsletter-studio-runtime.ts";
import type { RestRouteContext } from "./routes/context.ts";
import { hasDuplicateQueryParameters, NO_ROUTE_PARAMS, sendBadInput, sendJson, type MediaAssetsPort, type RestServices } from "./http.ts";

/**
 * The address a stored media asset carries.
 *
 * `POST /api/v1/me/media` answers with `src: /api/media/<id>` — the
 * *application* path, not this API's versioned one — because that is the
 * address a content body keeps. The Web app serves `/api/media/<id>` itself and
 * relays to `/api/v1/media/<id>`; a client that talks to the API directly used
 * to have to rewrite the address it had just been handed.
 *
 * The stored `src` is not changed (it would break every body already saved, and
 * the editor that only accepts it), so the API answers the application path
 * too: one address, both deployments.
 */
const MEDIA_APPLICATION_PATH = /^\/api\/media\/([^/]+)\/?$/;
/**
 * The reads that are allowed to hold a database connection while they work.
 *
 * These are the reads that read a *collection* of the catalogue: a page of
 * works, a shelf, an author's works, a tag's works. They are the expensive
 * ones, and they are the ones an admission pool has to bound, because a pool
 * that bounds nothing bounds nothing.
 *
 * The four directory reads (`users`, `authors`, `tags`, `categories`) are in
 * here for the same reason and were missing for a long time (issue #438): each
 * of them reads a whole directory of the site — every profile, every work or
 * every taxonomy — and none of them needs a session, so an unauthenticated
 * caller could start as many of them as it liked. `users.relationships` reads
 * one account's followers or following, which is an indexed lookup rather than
 * a scan, but it is a profile projection and it belongs to the same budget.
 *
 * One pool, one set of limits: the point of the admission is to bound how much
 * work the database may be doing at once, and a second pool would raise that
 * bound instead of keeping it.
 */
const COLLECTION_READS = new Set(["articles", "articles.related", "featured", "authors.articles", "tags.articles", "categories.articles",
  "me.articles", "me.deleted-articles", "me.liked-articles", "me.feed",
  "users", "authors", "tags", "categories", "users.relationships"]);

/**
 * The REST entry point.
 *
 * This file owns only the request-level concerns that must run exactly once,
 * before any route body: the `/api/v1` prefix check, repeated query parameters,
 * route resolution (including the derived 405 allow-list) and assembly of the
 * per-request {@link RestRouteContext}. Everything else lives in `./routes/*.ts`
 * behind the ordered `REST_ROUTE_GROUPS` list (issue #58).
 */
export function createRestHandler({
  services,
  env = process.env,
  mediaAssets = null,
  onMailDelivery = null,
  onBackgroundFailure = null,
  onRouteMatched = null,
  collectionAdmission = null,
  onNotionJobEnqueued = null,
  socialObservability = null,
  newsletterStudio = null,
  submissionsDesk = null,
  governance = null,
  creatorTrust = null,
}: {
  services: RestServices | null;
  collectionAdmission?: HttpCollectionAdmission | null;
  env?: NodeJS.ProcessEnv;
  mediaAssets?: MediaAssetsPort | null;
  onMailDelivery?: ((sample: { purpose: string; outcome: string; durationMs: number; code?: string; message?: string }) => void) | null;
  /** Where a background task's failure goes (audit F-22); see `application/background-tasks.ts`. */
  onBackgroundFailure?: BackgroundFailureReporter;
  /**
   * Told which route id answered, for the access log and the metrics.
   *
   * The observation starts before routing, when the only thing known is the URL,
   * so every versioned request is labelled `/api/v1/*`. This is how it learns the
   * endpoint — a bounded id from the route table, never the path — and it is why
   * a terminal full of one endpoint can be read at a glance.
   */
  onRouteMatched?: ((request: IncomingMessage, routeId: string) => void) | null;
  onNotionJobEnqueued?: (() => void) | null;
  socialObservability?: SocialObservability | null;
  newsletterStudio?: NewsletterStudioService | null;
  submissionsDesk?: SubmissionsRuntimeService | null;
  governance?: GovernanceRuntimeService | null;
  creatorTrust?: CreatorTrustService | null;
}) {
  // The facade is assembled dynamically from the validated persistence ports.
  // `ApplicationServices` already carries the identity store methods
  // (`createIdentityAccount`, `findIdentityAccount`, ...), so no assertion is
  // needed to reach them (issue #66).
  const notionPoller = services ? createNotionJobPoller({ read: input => services.getMyNotionImportJob(input) }) : null;
  const notionInputs = new InputAdmission({ active: 2, queued: 0, waitMs: 1 });
  const notionJobs = services ? createNotionJobService({ store: services, deps: services, env }) : null;
  const identity = services ? createIdentityService({ store: services, env, onMailDelivery }) : null;
  const rateLimitStore: RateLimitStore | null = services && typeof services.consumeRateLimit === "function"
    ? {
        consumeRateLimit: (input: RateLimitBucket) => services.consumeRateLimit!(input),
        pruneExpiredIdentityState: typeof services.pruneExpiredIdentityState === "function"
          ? () => services.pruneExpiredIdentityState!()
          : undefined,
      }
    : null;
  // Resolved at composition time, not per request: an invalid value must fail
  // the process at startup, not produce a 500 on the first login attempt.
  const resolveClientAddress = createBffClientAddressResolver(env);
  const readTimeoutMs = collectionReadTimeout(env);
  // One limiter, two policies: the write buckets and the read buckets are
  // derived from different HMAC namespaces but share the durable store.
  const rateLimiter = rateLimitStore
    ? createRateLimitService({ store: rateLimitStore, env, onBackgroundFailure })
    : null;
  let lazyNewsletterRuntime: Promise<NewsletterStudioRuntime | null> | null = null;
  const resolveNewsletterStudio = async (routeId: string | null): Promise<NewsletterStudioService | null> => {
    if (newsletterStudio) return newsletterStudio;
    const attached = getAttachedNewsletterStudio(env);
    if (attached) return attached;
    if (!services || !routeId || (!routeId.startsWith("newsletter.") && !routeId.startsWith("me.newsletter."))) {
      return null;
    }
    if (!lazyNewsletterRuntime) {
      lazyNewsletterRuntime = createNewsletterStudioRuntime({ env }).catch(() => null);
    }
    const runtime = await lazyNewsletterRuntime;
    return runtime?.service ?? null;
  };
  let lazySubmissionsRuntime: Promise<SubmissionsDeskRuntime | null> | null = null;
  const resolveSubmissionsDesk = async (routeId: string | null): Promise<SubmissionsRuntimeService | null> => {
    if (submissionsDesk) return submissionsDesk;
    const attached = getAttachedSubmissionsDesk(env);
    if (attached) return attached;
    if (!services || !routeId || !routeId.startsWith("me.submissions.")) {
      return null;
    }
    if (!lazySubmissionsRuntime) {
      lazySubmissionsRuntime = createSubmissionsDeskRuntime({ env }).catch(() => null);
    }
    const runtime = await lazySubmissionsRuntime;
    return runtime?.service ?? null;
  };
  let lazyGovernanceRuntime: Promise<GovernanceRuntime | null> | null = null;
  const resolveGovernance = async (routeId: string | null): Promise<GovernanceRuntimeService | null> => {
    if (governance) return governance;
    const attached = getAttachedGovernanceRuntime(env);
    if (attached) return attached;
    if (
      !routeId ||
      (routeId !== "me.moderation-decisions" &&
        routeId !== "me.reports" &&
        routeId !== "governance.transparency" &&
        !routeId.startsWith("admin.governance."))
    ) {
      return null;
    }
    if (!lazyGovernanceRuntime) {
      lazyGovernanceRuntime = createGovernanceRuntime({ env }).catch(() => null);
    }
    const runtime = await lazyGovernanceRuntime;
    return runtime?.service ?? null;
  };
  let lazyCreatorTrustRuntime: Promise<CreatorTrustRuntime | null> | null = null;
  const resolveCreatorTrust = async (routeId: string | null): Promise<CreatorTrustService | null> => {
    if (creatorTrust) return creatorTrust;
    const attached = getAttachedCreatorTrust(env);
    if (attached) return attached;
    if (
      !routeId ||
      (routeId !== "me.articles.revisions" &&
        routeId !== "me.articles.revisions.item" &&
        routeId !== "me.articles.rights" &&
        routeId !== "me.articles.attestations" &&
        routeId !== "articles.rights")
    ) {
      return null;
    }
    if (!lazyCreatorTrustRuntime) {
      lazyCreatorTrustRuntime = createCreatorTrustRuntime({ env }).catch(() => null);
    }
    const runtime = await lazyCreatorTrustRuntime;
    return runtime?.service ?? null;
  };

  const handleRest = async function handleRest(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    let url = new URL(request.url ?? "/", "http://localhost");
    // Rewritten before anything else reads it, so the alias resolves through
    // the same route table, the same handler and the same 405 allow-list as the
    // versioned path. Only the path is rewritten: the query string is kept, so
    // the duplicate-parameter check below still applies.
    const mediaAlias = MEDIA_APPLICATION_PATH.exec(url.pathname);
    if (mediaAlias) url = new URL(`/api/v1/media/${mediaAlias[1]}${url.search}`, url.origin);
    if (url.pathname !== "/api/v1" && !url.pathname.startsWith("/api/v1/")) return false;
    // Private catalogue refusals (including repeated query fields and 405s)
    // are as unindexable as successful reads, before a route body can run.
    if (url.pathname === "/api/v1/me/article-catalogue" || url.pathname.startsWith("/api/v1/me/article-catalogue/")) {
      response.setHeader("x-robots-tag", "noindex, nofollow");
    }

    // Every current REST query parameter is scalar. Reject duplicates rather
    // than silently accepting URLSearchParams' first-value interpretation.
    // Close the connection because a rejected write request may still have an unread body.
    if (hasDuplicateQueryParameters(url.searchParams)) {
      request.pause();
      response.shouldKeepAlive = false;
      response.setHeader("connection", "close");
      sendBadInput(response, "Query parameters must not be repeated.");
      return true;
    }

    // One parse per request. The route table owns every path, the methods each one
    // accepts, and therefore the 405 allow-list; nothing below re-derives them.
    const route = resolveRestRoute(url.pathname, request.method ?? "GET");
    // Named before anything answers: a `405` names the endpoint it refused, and a
    // matched route names itself, so the log line and the metrics agree with the
    // handler that actually ran.
    if (onRouteMatched) {
      const routeId = route.kind === "matched" ? route.id : route.kind === "method_not_allowed" ? route.id : undefined;
      if (routeId !== undefined) onRouteMatched(request, routeId);
    }
    if (route.kind === "method_not_allowed") {
      response.setHeader("allow", route.allow);
      sendJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "The HTTP method is not supported for this endpoint." } });
      return true;
    }

    const matchedRouteId = route.kind === "matched" ? route.id : null;
    const resolvedNewsletterStudio = await resolveNewsletterStudio(matchedRouteId);
    const resolvedSubmissionsDesk = await resolveSubmissionsDesk(matchedRouteId);
    const resolvedGovernance = await resolveGovernance(matchedRouteId);
    const resolvedCreatorTrust = await resolveCreatorTrust(matchedRouteId);

    const context: RestRouteContext = Object.freeze({
      request,
      response,
      url,
      routeId: matchedRouteId,
      routeParams: route.kind === "matched" ? route.params : NO_ROUTE_PARAMS,
      clientAddress: resolveClientAddress(request),
      services,
      env,
      mediaAssets,
      notionJobs,
      notionPoller,
      onNotionJobEnqueued,
      identity,
      rateLimiter,
      socialObservability,
      newsletterStudio: resolvedNewsletterStudio,
      submissionsDesk: resolvedSubmissionsDesk,
      governance: resolvedGovernance,
      creatorTrust: resolvedCreatorTrust,
    });

    const isCollectionRead = request.method === "GET" && route.kind === "matched" && COLLECTION_READS.has(route.id);
    let collectionLease: CollectionReadLease | undefined;
    if (collectionAdmission && isCollectionRead) {
      const acquired = await collectionAdmission.acquire(response);
      if (!acquired) {
        if (!response.destroyed && !response.writableEnded) {
          response.setHeader("retry-after", "1");
          sendJson(response, 503, { error: { code: "COLLECTION_BUSY", message: "Collection capacity is unavailable." } });
        }
        return true;
      }
      collectionLease = acquired;
    }
    if (route.kind === "matched" && route.id === "imports.notion.jobs" && request.method === "POST") {
      const lease = await notionInputs.acquire(response);
      if (!lease) {
        request.pause();
        response.shouldKeepAlive = false;
        response.setHeader("connection", "close");
        response.setHeader("retry-after", "2");
        sendJson(response, 503, { error: { code: "IMPORT_STATUS_BUSY", message: "Import input capacity is unavailable. Retry with the same idempotency key." } });
        return true;
      }
      collectionLease = lease;
    }
    const readBudget = isCollectionRead ? new CollectionReadBudget(response, readTimeoutMs) : undefined;
    try {
      readBudget?.checkpoint();
      for (const group of REST_ROUTE_GROUPS) {
        if (await group(context)) return true;
      }
      sendJson(response, 404, { error: { code: "NOT_FOUND", message: "The API route was not found." } });
      return true;
    } finally { readBudget?.dispose(); collectionLease?.finish(); }
  };
  return Object.assign(handleRest, {
    close() { notionPoller?.close(); notionInputs.stop(); },
    async drain() { await Promise.all([notionPoller?.drain(), notionInputs.drain()]); },
  });
}
