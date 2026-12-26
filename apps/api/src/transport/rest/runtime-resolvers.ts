import type { CreatorTrustService } from "../../application/creator-trust-service.ts";
import type { GovernanceRuntimeService } from "../../application/governance-service.ts";
import type { NewsletterStudioService } from "../../application/newsletter-studio-service.ts";
import type { SubmissionsRuntimeService } from "../../application/submissions-runtime-service.ts";
import {
  createCreatorTrustRuntime,
  getAttachedCreatorTrust,
  type CreatorTrustRuntime,
} from "../../infrastructure/creator-trust-runtime.ts";
import {
  createGovernanceRuntime,
  getAttachedGovernanceRuntime,
  type GovernanceRuntime,
} from "../../infrastructure/governance-runtime.ts";
import {
  createNewsletterStudioRuntime,
  getAttachedNewsletterStudio,
  type NewsletterStudioRuntime,
} from "../../infrastructure/newsletter-studio-runtime.ts";
import {
  createSubmissionsDeskRuntime,
  getAttachedSubmissionsDesk,
  type SubmissionsDeskRuntime,
} from "../../infrastructure/submissions-desk-runtime.ts";
import type { RestServices } from "./http.ts";

export type DomainRuntimeInputs = {
  readonly services: RestServices | null;
  readonly env: NodeJS.ProcessEnv;
  readonly newsletterStudio: NewsletterStudioService | null;
  readonly submissionsDesk: SubmissionsRuntimeService | null;
  readonly governance: GovernanceRuntimeService | null;
  readonly creatorTrust: CreatorTrustService | null;
};

export type ResolvedDomainRuntimes = {
  readonly newsletterStudio: NewsletterStudioService | null;
  readonly submissionsDesk: SubmissionsRuntimeService | null;
  readonly governance: GovernanceRuntimeService | null;
  readonly creatorTrust: CreatorTrustService | null;
};

const CREATOR_TRUST_ROUTES = new Set([
  "me.articles.revisions",
  "me.articles.revisions.item",
  "me.articles.rights",
  "me.articles.attestations",
  "articles.rights",
]);

const GOVERNANCE_EXACT_ROUTES = new Set([
  "me.moderation-decisions",
  "me.reports",
  "governance.transparency",
]);

/**
 * Lazily resolves optional domain runtimes (Newsletter Studio, Submissions Desk,
 * Governance, and Creator Trust) only when a request matches a route that needs
 * them, avoiding startup overhead on unrelated endpoints.
 */
export function createDomainRuntimeResolver({
  services,
  env,
  newsletterStudio,
  submissionsDesk,
  governance,
  creatorTrust,
}: DomainRuntimeInputs) {
  let lazyNewsletterRuntime: Promise<NewsletterStudioRuntime | null> | null = null;
  let lazySubmissionsRuntime: Promise<SubmissionsDeskRuntime | null> | null = null;
  let lazyGovernanceRuntime: Promise<GovernanceRuntime | null> | null = null;
  let lazyCreatorTrustRuntime: Promise<CreatorTrustRuntime | null> | null = null;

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

  const resolveGovernance = async (routeId: string | null): Promise<GovernanceRuntimeService | null> => {
    if (governance) return governance;
    const attached = getAttachedGovernanceRuntime(env);
    if (attached) return attached;
    if (!routeId || (!GOVERNANCE_EXACT_ROUTES.has(routeId) && !routeId.startsWith("admin.governance."))) {
      return null;
    }
    if (!lazyGovernanceRuntime) {
      lazyGovernanceRuntime = createGovernanceRuntime({ env }).catch(() => null);
    }
    const runtime = await lazyGovernanceRuntime;
    return runtime?.service ?? null;
  };

  const resolveCreatorTrust = async (routeId: string | null): Promise<CreatorTrustService | null> => {
    if (creatorTrust) return creatorTrust;
    const attached = getAttachedCreatorTrust(env);
    if (attached) return attached;
    if (!routeId || !CREATOR_TRUST_ROUTES.has(routeId)) {
      return null;
    }
    if (!lazyCreatorTrustRuntime) {
      lazyCreatorTrustRuntime = createCreatorTrustRuntime({ env }).catch(() => null);
    }
    const runtime = await lazyCreatorTrustRuntime;
    return runtime?.service ?? null;
  };

  return async function resolveDomainRuntimes(routeId: string | null): Promise<ResolvedDomainRuntimes> {
    const [resolvedNewsletterStudio, resolvedSubmissionsDesk, resolvedGovernance, resolvedCreatorTrust] =
      await Promise.all([
        resolveNewsletterStudio(routeId),
        resolveSubmissionsDesk(routeId),
        resolveGovernance(routeId),
        resolveCreatorTrust(routeId),
      ]);
    return {
      newsletterStudio: resolvedNewsletterStudio,
      submissionsDesk: resolvedSubmissionsDesk,
      governance: resolvedGovernance,
      creatorTrust: resolvedCreatorTrust,
    };
  };
}
