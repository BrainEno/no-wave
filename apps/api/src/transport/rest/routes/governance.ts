/**
 * Platform Governance Closed-Loop REST Routes (Round 12 / ADR 0026).
 *
 * Covers:
 * - Subject & reporter self-service lists (`/me/moderation-decisions`, `/me/reports`)
 * - Public zero-PII transparency report (`/governance/transparency`)
 * - Admin governance console (`/admin/governance/*`): overview, holds & reassessment,
 *   SLA & deadlock escalations, global zero-PII audit explorer, policy rubric versions,
 *   and transparency snapshot publication.
 *
 * Every protected route authenticates the caller BEFORE checking `ctx.governance`
 * availability or reading request bodies (ADR 0058).
 */

import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import {
  authenticatedActorId,
  authenticatedWriteActor,
  decodeUserId,
  readJsonObject,
  sendBadInput,
  sendJson,
  sendJsonBodyError,
  sendServiceError,
  sendUnauthenticated,
  sendUnavailable,
} from "../http.ts";

async function requireReadActorAndGovernance(
  ctx: RestRouteContext,
): Promise<{ actorId: string; governance: NonNullable<RestRouteContext["governance"]> } | null> {
  if (!ctx.services) {
    sendUnavailable(ctx.response);
    return null;
  }
  const actorId = await authenticatedActorId(ctx.request, ctx.services, ctx.env);
  if (!actorId) {
    sendUnauthenticated(ctx.response);
    return null;
  }
  if (!ctx.governance) {
    sendUnavailable(ctx.response);
    return null;
  }
  return { actorId, governance: ctx.governance };
}

async function requireWriteActorAndGovernance(
  ctx: RestRouteContext,
): Promise<{ actorId: string; governance: NonNullable<RestRouteContext["governance"]> } | null> {
  if (!ctx.services) {
    sendUnavailable(ctx.response);
    return null;
  }
  const actorId = await authenticatedWriteActor(ctx.request, ctx.response, ctx.services, ctx.env);
  if (!actorId) return null;
  if (!ctx.governance) {
    sendUnavailable(ctx.response);
    return null;
  }
  return { actorId, governance: ctx.governance };
}

const GOVERNANCE_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  "me.moderation-decisions": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireReadActorAndGovernance(ctx);
    if (!resolved) return;
    try {
      const items = await resolved.governance.listMyModerationDecisions({
        actorId: resolved.actorId,
        env: ctx.env,
        limit: ctx.url.searchParams.get("limit") ?? undefined,
        offset: ctx.url.searchParams.get("offset") ?? undefined,
      });
      sendJson(ctx.response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "me.reports": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireReadActorAndGovernance(ctx);
    if (!resolved) return;
    try {
      const items = await resolved.governance.listMyModerationReports({
        actorId: resolved.actorId,
        env: ctx.env,
        limit: ctx.url.searchParams.get("limit") ?? undefined,
        offset: ctx.url.searchParams.get("offset") ?? undefined,
      });
      sendJson(ctx.response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "governance.transparency": async (ctx: RestRouteContext): Promise<void> => {
    const { response, env, governance } = ctx;
    if (!governance) {
      sendUnavailable(response);
      return;
    }
    try {
      const report = await governance.getPublicTransparencyReport(env);
      sendJson(response, 200, { data: report });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.overview": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireReadActorAndGovernance(ctx);
    if (!resolved) return;
    try {
      const overview = await resolved.governance.getGovernanceOverview({
        actorId: resolved.actorId,
        env: ctx.env,
      });
      sendJson(ctx.response, 200, { data: overview });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.holds": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireReadActorAndGovernance(ctx);
    if (!resolved) return;
    try {
      const activeOnly = ctx.url.searchParams.get("activeOnly") === "true";
      const items = await resolved.governance.listGovernanceHolds({
        actorId: resolved.actorId,
        env: ctx.env,
        activeOnly,
        limit: ctx.url.searchParams.get("limit") ?? undefined,
        offset: ctx.url.searchParams.get("offset") ?? undefined,
      });
      sendJson(ctx.response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.holds.reassess": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireWriteActorAndGovernance(ctx);
    if (!resolved) return;
    const holdId = decodeUserId(ctx.routeParams.holdId);
    if (!holdId) {
      sendBadInput(ctx.response, "Invalid hold ID.");
      return;
    }
    const idempotencyKey = ctx.request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      sendBadInput(ctx.response, "Reassessing a hold requires an Idempotency-Key.");
      return;
    }
    const bodyResult = await readJsonObject(ctx.request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(ctx.response, ctx.request, bodyResult);
      return;
    }
    const body = bodyResult.value;
    try {
      const record = await resolved.governance.reassessHold({
        actorId: resolved.actorId,
        env: ctx.env,
        holdId,
        outcome: body.outcome,
        rationale: body.rationale,
        nextReviewDays: body.nextReviewDays,
        idempotencyKey,
      });
      sendJson(ctx.response, record.idempotentReplay ? 200 : 201, { data: record });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.escalations": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireReadActorAndGovernance(ctx);
    if (!resolved) return;
    try {
      const items = await resolved.governance.listEscalations({
        actorId: resolved.actorId,
        env: ctx.env,
        status: ctx.url.searchParams.get("status") ?? undefined,
        limit: ctx.url.searchParams.get("limit") ?? undefined,
        offset: ctx.url.searchParams.get("offset") ?? undefined,
      });
      sendJson(ctx.response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.escalations.sweep": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireWriteActorAndGovernance(ctx);
    if (!resolved) return;
    try {
      const result = await resolved.governance.triggerEscalationSweep({
        actorId: resolved.actorId,
        env: ctx.env,
      });
      sendJson(ctx.response, 200, { data: result });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.escalations.status": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireWriteActorAndGovernance(ctx);
    if (!resolved) return;
    const escalationId = decodeUserId(ctx.routeParams.escalationId);
    if (!escalationId) {
      sendBadInput(ctx.response, "Invalid escalation ID.");
      return;
    }
    const bodyResult = await readJsonObject(ctx.request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(ctx.response, ctx.request, bodyResult);
      return;
    }
    const body = bodyResult.value;
    try {
      const updated = await resolved.governance.updateEscalationStatus({
        actorId: resolved.actorId,
        env: ctx.env,
        escalationId,
        status: body.status,
        note: body.note,
      });
      sendJson(ctx.response, 200, { data: updated });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.audit": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireReadActorAndGovernance(ctx);
    if (!resolved) return;
    try {
      const items = await resolved.governance.listGlobalAudit({
        actorId: resolved.actorId,
        env: ctx.env,
        filterActorId: ctx.url.searchParams.get("actorId") ?? undefined,
        filterAction: ctx.url.searchParams.get("action") ?? undefined,
        filterCaseId: ctx.url.searchParams.get("caseId") ?? undefined,
        limit: ctx.url.searchParams.get("limit") ?? undefined,
        offset: ctx.url.searchParams.get("offset") ?? undefined,
      });
      sendJson(ctx.response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.policy": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireWriteActorAndGovernance(ctx);
    if (!resolved) return;
    const bodyResult = await readJsonObject(ctx.request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(ctx.response, ctx.request, bodyResult);
      return;
    }
    try {
      const saved = await resolved.governance.publishPolicyVersion({
        actorId: resolved.actorId,
        env: ctx.env,
        body: bodyResult.value,
      });
      sendJson(ctx.response, 201, { data: saved });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },

  "admin.governance.transparency.snapshots": async (ctx: RestRouteContext): Promise<void> => {
    const resolved = await requireWriteActorAndGovernance(ctx);
    if (!resolved) return;
    const bodyResult = await readJsonObject(ctx.request);
    if (bodyResult.ok === false) {
      sendJsonBodyError(ctx.response, ctx.request, bodyResult);
      return;
    }
    const body = bodyResult.value;
    try {
      const snapshot = await resolved.governance.publishTransparencySnapshot({
        actorId: resolved.actorId,
        env: ctx.env,
        periodLabel: body.periodLabel,
        periodStart: body.periodStart,
        periodEnd: body.periodEnd,
      });
      sendJson(ctx.response, 201, { data: snapshot });
    } catch (error: unknown) {
      sendServiceError(ctx.response, error);
    }
  },
});

export const GOVERNANCE_ROUTE_IDS: readonly string[] = Object.freeze(
  Object.keys(GOVERNANCE_ROUTE_HANDLERS),
);

export async function handleGovernanceRoutes(ctx: RestRouteContext): Promise<boolean> {
  if (!ctx.routeId) return false;
  const handler = GOVERNANCE_ROUTE_HANDLERS[ctx.routeId];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
