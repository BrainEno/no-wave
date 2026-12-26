import type { NotionJobPoller } from "../../../application/notion-job-poll.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { NotionJobService } from "../../../application/notion-job-service.ts";
import type { createIdentityService } from "../../../application/identity.ts";
import type { createRateLimitService } from "../../../application/rate-limit.ts";
import type { SocialObservability } from "../../../infrastructure/social-observability.ts";
import type { NewsletterStudioService } from "../../../application/newsletter-studio-service.ts";
import type { SubmissionsRuntimeService } from "../../../application/submissions-runtime-service.ts";
import type { GovernanceRuntimeService } from "../../../application/governance-service.ts";
import type { CreatorTrustService } from "../../../application/creator-trust-service.ts";
import type { MediaAssetsPort, RestServices } from "../http.ts";

/**
 * Everything a route group may touch, resolved once per request by
 * `createRestHandler`.
 *
 * The point of this object is structural: route groups are plain async functions
 * of one dependency bag, so they can be split across files, reordered behind an
 * explicit list, and unit-tested without a live HTTP server or a fake framework
 * request object.
 */
export type RestRouteContext = {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  /** The matched route id, or `null` when no route matched and the request is a read. */
  readonly routeId: string | null;
  readonly routeParams: Readonly<Record<string, string>>;
  /**
   * The address this request is charged to — the socket peer, or the address the
   * configured number of trusted proxies says it came from. Resolved once, here,
   * so no route can re-derive it differently (audit F-21); see
   * `../client-address.ts`.
   */
  readonly clientAddress: string;
  readonly services: RestServices | null;
  readonly env: NodeJS.ProcessEnv;
  readonly mediaAssets: MediaAssetsPort | null;
  readonly notionJobs: NotionJobService | null;
  readonly notionPoller: NotionJobPoller | null;
  readonly onNotionJobEnqueued?: (() => void) | null;
  readonly identity: ReturnType<typeof createIdentityService> | null;
  /**
   * The durable limiter, shared by the write and the read policies.
   *
   * One service, two namespaces: the write buckets and the read buckets are
   * derived from different HMAC namespaces, so spending one never spends the
   * other, and both are charged against the same durable store.
   */
  readonly rateLimiter: ReturnType<typeof createRateLimitService> | null;
  readonly socialObservability?: SocialObservability | null;
  readonly newsletterStudio?: NewsletterStudioService | null;
  readonly submissionsDesk?: SubmissionsRuntimeService | null;
  readonly governance?: GovernanceRuntimeService | null;
  readonly creatorTrust?: CreatorTrustService | null;
};

/**
 * A route group owns a set of route ids. Returning `true` means it wrote a
 * response; `false` means "not mine", and dispatch continues with the next group.
 */
export type RestRouteGroup = (context: RestRouteContext) => Promise<boolean>;

/**
 * One route id's handler inside a group.
 *
 * Handlers are `Promise<void>`, not `Promise<boolean>`: a matched route always
 * writes exactly one response, so the boolean was pure noise (`return true` on
 * every exit path). The group owns the claim, the handler owns the response.
 */
export type RestRouteHandler = (context: RestRouteContext) => Promise<void>;
