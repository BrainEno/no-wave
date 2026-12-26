/**
 * Platform Governance Closed-Loop REST Routes (Round 12 / ADR 0026).
 *
 * Covers:
 * - Subject & reporter self-service lists (`/me/moderation-decisions`, `/me/reports`)
 * - Public zero-PII transparency report (`/governance/transparency`)
 * - Admin governance console (`/admin/governance/*`): overview, holds & reassessment,
 *   SLA & deadlock escalations, global zero-PII audit explorer, policy rubric versions,
 *   and transparency snapshot publication.
 */

import type { RestRouteContext, RestRouteHandler } from "./context.ts";
import {
  authenticatedActorId,
  decodeUserId,
  readJsonObject,
  sendBadInput,
  sendJson,
  sendJsonBodyError,
  sendServiceError,
  sendUnauthenticated,
  sendUnavailable,
} from "../http.ts";

const GOVERNANCE_ROUTE_HANDLERS: Readonly<Record<string, RestRouteHandler>> = Object.freeze({
  "me.moderation-decisions": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, url, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    try {
      const items = await governance.listMyModerationDecisions({
        actorId,
        env,
        limit: url.searchParams.get("limit") ?? undefined,
        offset: url.searchParams.get("offset") ?? undefined,
      });
      sendJson(response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "me.reports": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, url, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    try {
      const items = await governance.listMyModerationReports({
        actorId,
        env,
        limit: url.searchParams.get("limit") ?? undefined,
        offset: url.searchParams.get("offset") ?? undefined,
      });
      sendJson(response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "governance.transparency": async (ctx: RestRouteContext): Promise<void> => {
    const { response, env, governance } = ctx;
    if (!governance) { sendUnavailable(response); return; }
    try {
      const report = await governance.getPublicTransparencyReport(env);
      sendJson(response, 200, { data: report });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.overview": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    try {
      const overview = await governance.getGovernanceOverview({ actorId, env });
      sendJson(response, 200, { data: overview });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.holds": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, url, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    try {
      const activeOnly = url.searchParams.get("activeOnly") === "true";
      const items = await governance.listGovernanceHolds({
        actorId,
        env,
        activeOnly,
        limit: url.searchParams.get("limit") ?? undefined,
        offset: url.searchParams.get("offset") ?? undefined,
      });
      sendJson(response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.holds.reassess": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const holdId = decodeUserId(routeParams.holdId);
    if (!holdId) { sendBadInput(response, "Invalid hold ID."); return; }
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      sendBadInput(response, "Reassessing a hold requires an Idempotency-Key.");
      return;
    }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const body = bodyResult.value;
    try {
      const record = await governance.reassessHold({
        actorId,
        env,
        holdId,
        outcome: body.outcome,
        rationale: body.rationale,
        nextReviewDays: body.nextReviewDays,
        idempotencyKey,
      });
      sendJson(response, record.idempotentReplay ? 200 : 201, { data: record });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.escalations": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, url, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    try {
      const items = await governance.listEscalations({
        actorId,
        env,
        status: url.searchParams.get("status") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
        offset: url.searchParams.get("offset") ?? undefined,
      });
      sendJson(response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.escalations.sweep": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    try {
      const result = await governance.triggerEscalationSweep({ actorId, env });
      sendJson(response, 200, { data: result });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.escalations.status": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, routeParams, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const escalationId = decodeUserId(routeParams.escalationId);
    if (!escalationId) { sendBadInput(response, "Invalid escalation ID."); return; }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const body = bodyResult.value;
    try {
      const updated = await governance.updateEscalationStatus({
        actorId,
        env,
        escalationId,
        status: body.status,
        note: body.note,
      });
      sendJson(response, 200, { data: updated });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.audit": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, url, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    try {
      const items = await governance.listGlobalAudit({
        actorId,
        env,
        filterActorId: url.searchParams.get("actorId") ?? undefined,
        filterAction: url.searchParams.get("action") ?? undefined,
        filterCaseId: url.searchParams.get("caseId") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
        offset: url.searchParams.get("offset") ?? undefined,
      });
      sendJson(response, 200, { data: items });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.policy": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    try {
      const saved = await governance.publishPolicyVersion({
        actorId,
        env,
        body: bodyResult.value,
      });
      sendJson(response, 201, { data: saved });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },

  "admin.governance.transparency.snapshots": async (ctx: RestRouteContext): Promise<void> => {
    const { request, response, services, env, governance } = ctx;
    if (!services || !governance) { sendUnavailable(response); return; }
    const actorId = await authenticatedActorId(request, services, env);
    if (!actorId) { sendUnauthenticated(response); return; }
    const bodyResult = await readJsonObject(request);
    if (bodyResult.ok === false) { sendJsonBodyError(response, request, bodyResult); return; }
    const body = bodyResult.value;
    try {
      const snapshot = await governance.publishTransparencySnapshot({
        actorId,
        env,
        periodLabel: body.periodLabel,
        periodStart: body.periodStart,
        periodEnd: body.periodEnd,
      });
      sendJson(response, 201, { data: snapshot });
    } catch (error: unknown) {
      sendServiceError(response, error);
    }
  },
});

export async function handleGovernanceRoutes(ctx: RestRouteContext): Promise<boolean> {
  if (!ctx.routeId) return false;
  const handler = GOVERNANCE_ROUTE_HANDLERS[ctx.routeId];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
